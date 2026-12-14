"""Lightweight text eraser.

LaMa (fixed 512x512 ONNX) inpaints each user-selected region, working on a
local crop so full-resolution images stay cheap on CPU. OpenCV is the fallback.
"""

from __future__ import annotations

import io
import json
import logging
import math
import os
import threading
import time
from dataclasses import dataclass
from pathlib import Path

os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps, UnidentifiedImageError

LOGGER = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent
MODEL_PATH = BASE_DIR / "models" / "lama_fp32.onnx"

MAX_INPUT_PIXELS = 24_000_000
MAX_BOXES = 16
CONTEXT_MARGIN = 96
MASK_DILATE = 5
FEATHER = 3
MODEL_SIZE = 512
MODEL_NAME = MODEL_PATH.stem

_SESSION: ort.InferenceSession | None = None
_SESSION_LOCK = threading.Lock()
_INFER_LOCK = threading.Lock()
_MASK_KERNEL = np.ones((MASK_DILATE, MASK_DILATE), np.uint8)


class EraseError(ValueError):
    """A user-facing processing error."""


@dataclass(frozen=True)
class EraseResult:
    data: bytes
    width: int
    height: int
    boxes: int
    engine: str
    elapsed_ms: int


def _thread_count() -> int:
    raw = os.environ.get("TEXT_ERASER_THREADS")
    if raw:
        try:
            return max(1, int(raw))
        except ValueError:
            pass
    return max(1, min(8, os.cpu_count() or 4))


def _load_session() -> ort.InferenceSession:
    global _SESSION
    if _SESSION is not None:
        return _SESSION
    with _SESSION_LOCK:
        if _SESSION is not None:
            return _SESSION
        if not MODEL_PATH.is_file():
            raise RuntimeError(f"missing model: {MODEL_PATH}")
        options = ort.SessionOptions()
        options.intra_op_num_threads = _thread_count()
        options.inter_op_num_threads = 1
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        _SESSION = ort.InferenceSession(
            str(MODEL_PATH),
            sess_options=options,
            providers=["CPUExecutionProvider"],
        )
        LOGGER.info(
            "loaded %s (%d threads)", MODEL_PATH.name, options.intra_op_num_threads
        )
        return _SESSION


def _decode(data: bytes) -> tuple[Image.Image, bytes | None]:
    try:
        with Image.open(io.BytesIO(data)) as opened:
            opened.seek(0)
            if opened.width * opened.height > MAX_INPUT_PIXELS:
                raise EraseError("图片像素过大，请使用较小的图片")
            opened.load()
            icc = opened.info.get("icc_profile")
            oriented = ImageOps.exif_transpose(opened)
            return oriented.copy(), icc
    except EraseError:
        raise
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise EraseError("输入的不是图片，无法处理") from exc


def _parse_boxes(raw: str | list, width: int, height: int) -> list[tuple[int, int, int, int]]:
    try:
        data = json.loads(raw) if isinstance(raw, str) else raw
    except (json.JSONDecodeError, TypeError) as exc:
        raise EraseError("选区数据格式错误") from exc
    if not isinstance(data, list) or not data:
        raise EraseError("请先框选要清除的文字")
    if len(data) > MAX_BOXES:
        raise EraseError(f"选区最多 {MAX_BOXES} 个")

    boxes: list[tuple[int, int, int, int]] = []
    for item in data:
        if not isinstance(item, (list, tuple)) or len(item) != 4:
            raise EraseError("选区数据格式错误")
        try:
            a, b, c, d = (float(v) for v in item)
        except (TypeError, ValueError) as exc:
            raise EraseError("选区数据格式错误") from exc
        if not all(math.isfinite(v) for v in (a, b, c, d)):
            raise EraseError("选区数据格式错误")

        # The web client sends normalized coordinates. Pixel coordinates are
        # also accepted for scripting convenience.
        if max(a, b, c, d) <= 1.5:
            x1, x2 = sorted((a * width, c * width))
            y1, y2 = sorted((b * height, d * height))
        else:
            x1, x2 = sorted((a, c))
            y1, y2 = sorted((b, d))

        x1 = max(0, min(width, int(round(x1))))
        x2 = max(0, min(width, int(round(x2))))
        y1 = max(0, min(height, int(round(y1))))
        y2 = max(0, min(height, int(round(y2))))
        if x2 - x1 < 3 or y2 - y1 < 3:
            continue
        boxes.append((x1, y1, x2, y2))

    if not boxes:
        raise EraseError("选区太小，请重新框选")
    return _merge_boxes(boxes)


def _merge_boxes(
    boxes: list[tuple[int, int, int, int]], gap: int = 4
) -> list[tuple[int, int, int, int]]:
    """Merge overlapping or nearly touching boxes."""
    merged = list(boxes)
    changed = True
    while changed:
        changed = False
        for i in range(len(merged)):
            for j in range(i + 1, len(merged)):
                ax1, ay1, ax2, ay2 = merged[i]
                bx1, by1, bx2, by2 = merged[j]
                if (
                    ax1 <= bx2 + gap
                    and ax2 >= bx1 - gap
                    and ay1 <= by2 + gap
                    and ay2 >= by1 - gap
                ):
                    merged[i] = (
                        min(ax1, bx1),
                        min(ay1, by1),
                        max(ax2, bx2),
                        max(ay2, by2),
                    )
                    del merged[j]
                    changed = True
                    break
            if changed:
                break
    return merged


def _context_crop(image: np.ndarray, box: tuple[int, int, int, int]):
    height, width = image.shape[:2]
    x1, y1, x2, y2 = box
    box_w, box_h = x2 - x1, y2 - y1
    side = max(128, max(box_w, box_h) + 2 * CONTEXT_MARGIN)
    cx, cy = (x1 + x2) // 2, (y1 + y2) // 2
    sx1, sy1 = cx - side // 2, cy - side // 2

    ix1, iy1 = max(0, sx1), max(0, sy1)
    ix2, iy2 = min(width, sx1 + side), min(height, sy1 + side)
    crop = image[iy1:iy2, ix1:ix2]
    top, left = iy1 - sy1, ix1 - sx1
    bottom, right = side - (top + crop.shape[0]), side - (left + crop.shape[1])
    if top or bottom or left or right:
        mode = cv2.BORDER_REFLECT_101
        if max(top, bottom) >= crop.shape[0] or max(left, right) >= crop.shape[1]:
            mode = cv2.BORDER_REPLICATE
        crop = cv2.copyMakeBorder(crop, top, bottom, left, right, mode)

    mask = np.zeros((side, side), dtype=np.uint8)
    mask[max(0, y1 - sy1) : min(side, y2 - sy1), max(0, x1 - sx1) : min(side, x2 - sx1)] = 1
    mask = cv2.dilate(mask, _MASK_KERNEL)
    return crop, mask, (sx1, sy1), (ix1, iy1, ix2, iy2)


def _paste_crop(
    image: np.ndarray,
    crop: np.ndarray,
    result: np.ndarray,
    mask: np.ndarray,
    origin: tuple[int, int],
    valid: tuple[int, int, int, int],
) -> None:
    sx1, sy1 = origin
    ix1, iy1, ix2, iy2 = valid
    top, left = iy1 - sy1, ix1 - sx1

    alpha = cv2.GaussianBlur(
        mask.astype(np.float32), (FEATHER * 2 + 1, FEATHER * 2 + 1), 0
    )
    alpha = np.clip(alpha, 0.0, 1.0)[..., None]
    blended = result.astype(np.float32) * alpha + crop.astype(np.float32) * (1.0 - alpha)
    blended = np.clip(blended, 0, 255).astype(np.uint8)
    image[iy1:iy2, ix1:ix2] = blended[top : top + (iy2 - iy1), left : left + (ix2 - ix1)]


def _inpaint_box(image: np.ndarray, box: tuple[int, int, int, int]) -> np.ndarray:
    crop, mask, origin, valid = _context_crop(image, box)
    side = mask.shape[0]
    interpolation = cv2.INTER_AREA if side > MODEL_SIZE else cv2.INTER_CUBIC
    crop_512 = cv2.resize(crop, (MODEL_SIZE, MODEL_SIZE), interpolation=interpolation)
    mask_512 = cv2.resize(mask, (MODEL_SIZE, MODEL_SIZE), interpolation=cv2.INTER_NEAREST)

    session = _load_session()
    image_input = crop_512.astype(np.float32) / 255.0
    image_input = np.ascontiguousarray(image_input.transpose(2, 0, 1)[None])
    mask_input = np.ascontiguousarray(mask_512[None, None].astype(np.float32))

    with _INFER_LOCK:
        output = session.run(None, {"image": image_input, "mask": mask_input})[0]

    output = output[0].transpose(1, 2, 0).astype(np.float32)
    if output.size and output.max() <= 1.5:
        output *= 255.0
    output = np.clip(output, 0, 255).astype(np.uint8)
    output = cv2.resize(output, (side, side), interpolation=cv2.INTER_LANCZOS4)

    _paste_crop(image, crop, output, mask, origin, valid)
    return image


def _opencv_fallback(image: np.ndarray, boxes: list[tuple[int, int, int, int]]) -> np.ndarray:
    height, width = image.shape[:2]
    mask = np.zeros((height, width), dtype=np.uint8)
    for x1, y1, x2, y2 in boxes:
        mask[y1:y2, x1:x2] = 255
    mask = cv2.dilate(mask, _MASK_KERNEL)
    return cv2.inpaint(image, mask, 3, cv2.INPAINT_TELEA)


def inpaint_regions(
    image: np.ndarray, boxes: list[tuple[int, int, int, int]]
) -> tuple[np.ndarray, str]:
    """Remove the given boxes with LaMa, falling back to OpenCV."""
    original = image.copy()
    try:
        for box in boxes:
            image = _inpaint_box(image, box)
        return image, MODEL_NAME
    except Exception:
        LOGGER.exception("LaMa inpainting failed; falling back to OpenCV")
        return _opencv_fallback(original, boxes), "opencv"


def _encode_png(image: Image.Image, icc: bytes | None) -> bytes:
    buf = io.BytesIO()
    kwargs = {"format": "PNG", "compress_level": 6}
    if icc:
        kwargs["icc_profile"] = icc
    image.save(buf, **kwargs)
    return buf.getvalue()


def erase_bytes(data: bytes, boxes: str | list) -> EraseResult:
    started = time.perf_counter()
    if not data:
        raise EraseError("文件为空")
    source, icc = _decode(data)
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

    image, engine = inpaint_regions(np.asarray(rgb, dtype=np.uint8).copy(), parsed)

    out = Image.fromarray(image, "RGB")
    if alpha is not None:
        out = out.convert("RGBA")
        out.putalpha(alpha)

    encoded = _encode_png(out, icc)
    elapsed_ms = round((time.perf_counter() - started) * 1000)
    return EraseResult(
        data=encoded,
        width=width,
        height=height,
        boxes=len(parsed),
        engine=engine,
        elapsed_ms=elapsed_ms,
    )
