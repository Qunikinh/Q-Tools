"""Anime character cutout with BEN2 background removal."""

from __future__ import annotations

import io
import logging
import os
import threading
import time
from dataclasses import dataclass
from pathlib import Path

os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageChops, ImageOps, UnidentifiedImageError

LOGGER = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent
MODEL_PATH = BASE_DIR / "models" / "ben2-fp16.onnx"
MODEL_SIZE = 1024
MAX_INPUT_PIXELS = 24_000_000
EDGE_BAND_RADIUS = 5
NEUTRAL_BG = (128, 128, 128, 255)
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)

_SESSION: ort.InferenceSession | None = None
_SESSION_LOCK = threading.Lock()
_INFER_LOCK = threading.Lock()


class CutoutError(ValueError):
    """A user-facing processing error."""


@dataclass(frozen=True)
class CutoutResult:
    data: bytes
    width: int
    height: int
    engine: str
    elapsed_ms: int


@dataclass(frozen=True)
class RefineResult:
    data: bytes
    width: int
    height: int
    engine: str
    elapsed_ms: int


def _thread_count() -> int:
    raw = os.environ.get("ANIME_CUTOUT_THREADS")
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
                raise CutoutError("图片像素过大，请使用较小的图片")
            opened.load()
            icc = opened.info.get("icc_profile")
            oriented = ImageOps.exif_transpose(opened)
            return oriented.copy(), icc
    except CutoutError:
        raise
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise CutoutError("输入的不是图片，无法处理") from exc


def _encode_png(image: Image.Image, icc: bytes | None) -> bytes:
    buf = io.BytesIO()
    kwargs = {"format": "PNG", "compress_level": 6}
    if icc:
        kwargs["icc_profile"] = icc
    image.save(buf, **kwargs)
    return buf.getvalue()


def _predict_mask(rgb: Image.Image) -> Image.Image:
    resized = rgb.resize((MODEL_SIZE, MODEL_SIZE), Image.Resampling.LANCZOS)
    pixels = np.asarray(resized, dtype=np.float32) / 255.0
    pixels = (pixels - MEAN) / STD
    tensor = np.ascontiguousarray(pixels.transpose(2, 0, 1)[None])

    session = _load_session()
    with _INFER_LOCK:
        output = session.run(None, {session.get_inputs()[0].name: tensor})[0]

    mask = np.clip(output[0, 0], 0.0, 1.0)
    mask_image = Image.fromarray((mask * 255.0).astype(np.uint8), "L")
    return mask_image.resize(rgb.size, Image.Resampling.LANCZOS)


def cutout_bytes(data: bytes) -> CutoutResult:
    started = time.perf_counter()
    if not data:
        raise CutoutError("文件为空")

    source, icc = _decode(data)
    width, height = source.size
    has_alpha = source.mode in ("RGBA", "LA") or (
        source.mode == "P" and "transparency" in source.info
    )
    source_alpha = None
    if has_alpha:
        rgba = source.convert("RGBA")
        source_alpha = rgba.getchannel("A")
        rgb = rgba.convert("RGB")
    else:
        rgb = source.convert("RGB")

    mask = _predict_mask(rgb)
    if source_alpha is not None:
        mask = ImageChops.multiply(mask, source_alpha)

    output = rgb.convert("RGBA")
    output.putalpha(mask)
    encoded = _encode_png(output, icc)
    elapsed_ms = round((time.perf_counter() - started) * 1000)
    return CutoutResult(
        data=encoded,
        width=width,
        height=height,
        engine=MODEL_PATH.stem,
        elapsed_ms=elapsed_ms,
    )


def refine_bytes(data: bytes) -> RefineResult:
    """Refine brush-edited edges with the model inside a narrow boundary band."""
    started = time.perf_counter()
    if not data:
        raise CutoutError("文件为空")

    source, icc = _decode(data)
    width, height = source.size
    rgba = source.convert("RGBA")
    composited = Image.alpha_composite(
        Image.new("RGBA", source.size, NEUTRAL_BG), rgba
    ).convert("RGB")
    model_mask = np.asarray(_predict_mask(composited), dtype=np.uint8)
    current = np.asarray(rgba.getchannel("A"), dtype=np.uint8)

    foreground = (current > 127).astype(np.uint8) * 255
    kernel = cv2.getStructuringElement(
        cv2.MORPH_ELLIPSE,
        (EDGE_BAND_RADIUS * 2 + 1, EDGE_BAND_RADIUS * 2 + 1),
    )
    eroded = cv2.erode(foreground, kernel, iterations=1)
    dilated = cv2.dilate(foreground, kernel, iterations=1)
    band = cv2.subtract(dilated, eroded)

    refined = current.copy()
    refined[band > 0] = model_mask[band > 0]
    output = rgba.copy()
    output.putalpha(Image.fromarray(refined, "L"))
    encoded = _encode_png(output, icc)
    elapsed_ms = round((time.perf_counter() - started) * 1000)
    return RefineResult(
        data=encoded,
        width=width,
        height=height,
        engine=f"{MODEL_PATH.stem}-edge",
        elapsed_ms=elapsed_ms,
    )
