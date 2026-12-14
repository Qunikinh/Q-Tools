"""Detect text regions and render corrected text over the original image."""

from __future__ import annotations

import io
import json
import logging
import math
import re
import subprocess
import threading
import time
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps, UnidentifiedImageError
from rapidocr_onnxruntime import RapidOCR

from apps.text_eraser.core import inpaint_regions

LOGGER = logging.getLogger(__name__)

MAX_INPUT_PIXELS = 24_000_000
MAX_BOXES = 40
MAX_TEXT_LENGTH = 500
DEFAULT_FONT = "Noto Serif CJK SC"
FONT_FAMILIES = [
    "Noto Serif CJK SC",
    "Noto Sans CJK SC",
    "AR PL UMing CN",
    "AR PL UKai CN",
    "DejaVu Serif",
    "DejaVu Sans",
    "Liberation Serif",
    "Liberation Sans",
]
DEJAVU_SANS = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
CJK_RANGE = re.compile(r"[\u2e80-\u9fff\u3040-\u30ff\uac00-\ud7af]")

_OCR: RapidOCR | None = None
_OCR_LOCK = threading.Lock()
_INFER_LOCK = threading.Lock()
_FONT_CACHE: dict[tuple[str, int, bool], str] = {}
_FONT_LOCK = threading.Lock()


class TextEditorError(ValueError):
    """A user-facing processing error."""


@dataclass(frozen=True)
class AnalyzeResult:
    width: int
    height: int
    boxes: list[dict]
    fonts: list[str]
    engine: str
    elapsed_ms: int


@dataclass(frozen=True)
class RenderResult:
    data: bytes
    width: int
    height: int
    boxes: int
    engine: str
    elapsed_ms: int


def _load_image(data: bytes) -> tuple[Image.Image, bytes | None]:
    try:
        with Image.open(io.BytesIO(data)) as opened:
            opened.seek(0)
            if opened.width * opened.height > MAX_INPUT_PIXELS:
                raise TextEditorError("图片像素过大，请使用较小的图片")
            opened.load()
            icc = opened.info.get("icc_profile")
            return ImageOps.exif_transpose(opened).copy(), icc
    except TextEditorError:
        raise
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise TextEditorError("输入的不是图片，无法处理") from exc


def _encode_png(image: Image.Image, icc: bytes | None) -> bytes:
    buf = io.BytesIO()
    kwargs = {"format": "PNG", "compress_level": 6}
    if icc:
        kwargs["icc_profile"] = icc
    image.save(buf, **kwargs)
    return buf.getvalue()


def _get_ocr() -> RapidOCR:
    global _OCR
    if _OCR is not None:
        return _OCR
    with _OCR_LOCK:
        if _OCR is None:
            _OCR = RapidOCR(text_score=0.3)
    return _OCR


def _resolve_font(family: str, weight: int, italic: bool) -> str:
    key = (family, weight, italic)
    with _FONT_LOCK:
        cached = _FONT_CACHE.get(key)
        if cached:
            return cached
        style = "Bold" if weight >= 600 else "Regular"
        if italic:
            style += " Italic"
        path = ""
        try:
            path = subprocess.check_output(
                ["fc-match", "-f", "%{file}", f"{family}:style={style}"],
                text=True,
                timeout=3,
                stderr=subprocess.DEVNULL,
            ).strip()
        except (OSError, subprocess.SubprocessError):
            path = ""
        if not Path(path).is_file():
            path = DEJAVU_SANS if Path(DEJAVU_SANS).is_file() else ""
        if not path:
            raise TextEditorError("系统中没有可用字体")
        _FONT_CACHE[key] = path
        return path


def _text_mask(crop: np.ndarray) -> np.ndarray:
    gray = cv2.cvtColor(crop, cv2.COLOR_RGB2GRAY)
    _, binary = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    white = int((binary == 255).sum())
    black = binary.size - white
    return binary == 255 if white <= black else binary == 0


def _estimate_weight(mask: np.ndarray, vertical: bool) -> int:
    if not mask.any():
        return 400
    distance = cv2.distanceTransform(mask.astype(np.uint8), cv2.DIST_L2, 3)
    stroke = 2.0 * float(distance[mask].mean())
    height, width = mask.shape[:2]
    reference = width if vertical else height
    return 700 if stroke / max(8, reference) >= 0.12 else 400




def _estimate_color(crop: np.ndarray, mask: np.ndarray) -> str:
    if not mask.any():
        return "#000000"
    gray = cv2.cvtColor(crop, cv2.COLOR_RGB2GRAY)
    text_is_light = gray[mask].mean() > gray[~mask].mean()
    percentile = 90 if text_is_light else 10
    rgb = np.percentile(crop[mask], percentile, axis=0)
    return "#{:02x}{:02x}{:02x}".format(*(int(v) for v in rgb))


def _estimate_size(w: int, h: int, vertical: bool) -> int:
    value = round(w * 0.82) if vertical else round(h * 0.82)
    return max(8, min(300, value))


def _has_cjk(text: str) -> bool:
    return bool(CJK_RANGE.search(text))


def analyze_bytes(data: bytes) -> AnalyzeResult:
    started = time.perf_counter()
    source, _ = _load_image(data)
    width, height = source.size
    image = np.asarray(source.convert("RGB"), dtype=np.uint8)

    ocr = _get_ocr()
    with _INFER_LOCK:
        result, _ = ocr(image)
    result = result or []

    boxes: list[dict] = []
    for item in result:
        if len(item) < 3:
            continue
        points, text, score = item[0], str(item[1]).strip(), float(item[2])
        if not text or score < 0.25:
            continue
        xs = [float(point[0]) for point in points]
        ys = [float(point[1]) for point in points]
        x1, x2 = max(0, round(min(xs))), min(width, round(max(xs)))
        y1, y2 = max(0, round(min(ys))), min(height, round(max(ys)))
        if x2 - x1 < 4 or y2 - y1 < 4:
            continue

        crop = image[y1:y2, x1:x2]
        mask = _text_mask(crop)
        vertical = (y2 - y1) > (x2 - x1) * 1.5
        family = DEFAULT_FONT if _has_cjk(text) else "DejaVu Serif"
        weight = _estimate_weight(mask, vertical)
        boxes.append(
            {
                "x": round(x1 / width, 6),
                "y": round(y1 / height, 6),
                "w": round((x2 - x1) / width, 6),
                "h": round((y2 - y1) / height, 6),
                "text": text[:MAX_TEXT_LENGTH],
                "font": family,
                "size": _estimate_size(x2 - x1, y2 - y1, vertical),
                "weight": weight,
                "italic": False,
                "vertical": vertical,
                "color": _estimate_color(crop, mask),
                "confidence": round(score, 3),
            }
        )
        if len(boxes) >= MAX_BOXES:
            break

    boxes.sort(key=lambda box: (box["y"], box["x"]))
    elapsed_ms = round((time.perf_counter() - started) * 1000)
    return AnalyzeResult(
        width=width,
        height=height,
        boxes=boxes,
        fonts=FONT_FAMILIES,
        engine="rapidocr",
        elapsed_ms=elapsed_ms,
    )


def _parse_boxes(raw: str | list, width: int, height: int) -> list[dict]:
    try:
        data = json.loads(raw) if isinstance(raw, str) else raw
    except (json.JSONDecodeError, TypeError) as exc:
        raise TextEditorError("文本框数据格式错误") from exc
    if not isinstance(data, list) or not data:
        raise TextEditorError("没有可编辑的文字框")
    if len(data) > MAX_BOXES:
        raise TextEditorError(f"文本框最多 {MAX_BOXES} 个")

    boxes: list[dict] = []
    for item in data:
        if not isinstance(item, dict):
            raise TextEditorError("文本框数据格式错误")
        try:
            x = float(item["x"])
            y = float(item["y"])
            w = float(item["w"])
            h = float(item["h"])
        except (KeyError, TypeError, ValueError) as exc:
            raise TextEditorError("文本框数据格式错误") from exc
        if not all(math.isfinite(v) for v in (x, y, w, h)):
            raise TextEditorError("文本框数据格式错误")
        x1 = max(0, min(width, round(x * width)))
        y1 = max(0, min(height, round(y * height)))
        x2 = max(0, min(width, round((x + w) * width)))
        y2 = max(0, min(height, round((y + h) * height)))
        if x2 - x1 < 2 or y2 - y1 < 2:
            continue

        text = str(item.get("text", ""))[:MAX_TEXT_LENGTH]
        family = str(item.get("font", DEFAULT_FONT))
        if family not in FONT_FAMILIES:
            family = DEFAULT_FONT
        try:
            size = max(8, min(400, int(item.get("size", 32))))
            weight = 700 if int(item.get("weight", 400)) >= 600 else 400
        except (TypeError, ValueError):
            size, weight = 32, 400
        color = str(item.get("color", "#000000"))
        if not HEX_COLOR.fullmatch(color):
            color = "#000000"
        boxes.append(
            {
                "x1": x1,
                "y1": y1,
                "x2": x2,
                "y2": y2,
                "text": text,
                "font": family,
                "size": size,
                "weight": weight,
                "italic": bool(item.get("italic", False)),
                "vertical": bool(item.get("vertical", False)),
                "color": color,
            }
        )
    if not boxes:
        raise TextEditorError("没有可编辑的文字框")
    return boxes


def _draw_text(draw: ImageDraw.ImageDraw, box: dict) -> None:
    text = box["text"].strip()
    if not text:
        return
    font = ImageFont.truetype(
        _resolve_font(box["font"], box["weight"], box["italic"]), box["size"]
    )
    x1, y1, x2, y2 = box["x1"], box["y1"], box["x2"], box["y2"]
    cx = (x1 + x2) / 2
    color = box["color"]

    if box["vertical"]:
        chars = [char for char in text if not char.isspace()]
        if not chars:
            return
        line_height = box["size"] * 1.08
        total = line_height * len(chars)
        start = y1 + max(0, (y2 - y1 - total) / 2)
        for index, char in enumerate(chars):
            draw.text(
                (cx, start + (index + 0.5) * line_height),
                char,
                font=font,
                fill=color,
                anchor="mm",
            )
        return

    lines = text.splitlines() or [text]
    line_height = box["size"] * 1.18
    total = line_height * len(lines)
    start = y1 + max(0, (y2 - y1 - total) / 2)
    for index, line in enumerate(lines):
        draw.text(
            (cx, start + (index + 0.5) * line_height),
            line,
            font=font,
            fill=color,
            anchor="mm",
        )


def render_bytes(data: bytes, boxes: str | list) -> RenderResult:
    started = time.perf_counter()
    source, icc = _load_image(data)
    width, height = source.size
    parsed = _parse_boxes(boxes, width, height)

    has_alpha = source.mode in ("RGBA", "LA") or (
        source.mode == "P" and "transparency" in source.info
    )
    alpha = None
    if has_alpha:
        rgba = source.convert("RGBA")
        alpha = rgba.getchannel("A")
        rgb = rgba.convert("RGB")
    else:
        rgb = source.convert("RGB")

    pixels = np.asarray(rgb, dtype=np.uint8).copy()
    pad = 5
    regions = [
        (
            max(0, box["x1"] - pad),
            max(0, box["y1"] - pad),
            min(width, box["x2"] + pad),
            min(height, box["y2"] + pad),
        )
        for box in parsed
    ]
    cleaned, engine = inpaint_regions(pixels, regions)

    output = Image.fromarray(cleaned, "RGB")
    draw = ImageDraw.Draw(output)
    for box in parsed:
        _draw_text(draw, box)

    if alpha is not None:
        output = output.convert("RGBA")
        output.putalpha(alpha)

    encoded = _encode_png(output, icc)
    elapsed_ms = round((time.perf_counter() - started) * 1000)
    return RenderResult(
        data=encoded,
        width=width,
        height=height,
        boxes=len(parsed),
        engine=engine,
        elapsed_ms=elapsed_ms,
    )
