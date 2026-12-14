"""Lightweight image upscaling core.

Real-ESRGAN (animevideov3, ncnn) for the neural pass, Pillow for decode,
resize and encode. No PyTorch / CUDA dependency.
"""

from __future__ import annotations

import io
import logging
import math
import os
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter, ImageOps, UnidentifiedImageError

try:  # Keep the web app usable (Lanczos fallback) if ncnn is unavailable.
    import ncnn
except Exception:  # pragma: no cover - depends on the host install
    ncnn = None

LOGGER = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent
MODEL_DIR = BASE_DIR / "models"

TARGET_SHORT_EDGES = {
    "480p": 480,
    "720p": 720,
    "1080p": 1080,
    "2k": 1440,
}
TARGET_LABELS = {
    "480p": "480p",
    "720p": "720p",
    "1080p": "1080p",
    "2k": "2K",
}

MAX_INPUT_PIXELS = 24_000_000
MAX_OUTPUT_PIXELS = 16_000_000
MAX_MODEL_INPUT_PIXELS = 3_000_000

_NET_CACHE: dict[int, "ncnn.Net"] = {}
_NET_LOCK = threading.Lock()
_INFER_LOCK = threading.Lock()


class UpscaleError(ValueError):
    """A user-facing processing error."""


@dataclass(frozen=True)
class UpscaleResult:
    data: bytes
    width: int
    height: int
    source_width: int
    source_height: int
    target: str
    engine: str
    elapsed_ms: int


def normalize_target(target: str) -> str:
    key = (target or "").strip().lower()
    if key not in TARGET_SHORT_EDGES:
        raise UpscaleError("不支持的目标分辨率")
    return key


def target_size(width: int, height: int, short_edge: int) -> tuple[int, int]:
    """Resize so the short edge is `short_edge`, preserving aspect ratio."""
    if width <= 0 or height <= 0:
        raise UpscaleError("图片尺寸无效")
    if width >= height:
        out_h = short_edge
        out_w = round(width * short_edge / height)
    else:
        out_w = short_edge
        out_h = round(height * short_edge / width)
    out_w = max(2, int(out_w))
    out_h = max(2, int(out_h))
    if out_w * out_h > MAX_OUTPUT_PIXELS:
        raise UpscaleError("目标尺寸过大，请选择更低的分辨率")
    return out_w, out_h


def _model_name(scale: int) -> str:
    return f"realesr-animevideov3-x{scale}"


def _load_net(scale: int):
    if ncnn is None:
        raise RuntimeError("ncnn is not installed")
    with _NET_LOCK:
        net = _NET_CACHE.get(scale)
        if net is not None:
            return net

        name = _model_name(scale)
        param = MODEL_DIR / f"{name}.param"
        weights = MODEL_DIR / f"{name}.bin"
        if not param.is_file() or not weights.is_file():
            raise RuntimeError(f"missing model files: {name}")

        net = ncnn.Net()
        net.opt.use_vulkan_compute = False
        net.opt.num_threads = max(1, min(8, os.cpu_count() or 4))
        if net.load_param(str(param)) != 0 or net.load_model(str(weights)) != 0:
            raise RuntimeError(f"failed to load model: {name}")
        _NET_CACHE[scale] = net
        LOGGER.info("loaded %s (%d threads)", name, net.opt.num_threads)
        return net


def _choose_scale(needed: float) -> int:
    if needed <= 2.02:
        return 2
    if needed <= 3.02:
        return 3
    return 4


def _neural_pass(rgb: Image.Image, model_scale: int) -> Image.Image:
    net = _load_net(model_scale)
    arr = np.asarray(rgb, dtype=np.uint8)
    if arr.ndim != 3 or arr.shape[2] != 3:
        raise RuntimeError("unexpected image shape")

    # Keep the inference allocation bounded for unusual panorama inputs.
    pixels = rgb.width * rgb.height
    if pixels > MAX_MODEL_INPUT_PIXELS:
        ratio = math.sqrt(MAX_MODEL_INPUT_PIXELS / pixels)
        new_size = (max(2, round(rgb.width * ratio)), max(2, round(rgb.height * ratio)))
        LOGGER.warning(
            "input has %d pixels; downscaling to %s for inference",
            pixels,
            new_size,
        )
        rgb = rgb.resize(new_size, Image.Resampling.LANCZOS)
        arr = np.asarray(rgb, dtype=np.uint8)

    mat = ncnn.Mat.from_pixels(
        np.ascontiguousarray(arr),
        ncnn.Mat.PixelType.PIXEL_RGB,
        rgb.width,
        rgb.height,
    )
    # The ncnn model works on normalized RGB, matching the official
    # realesrgan-ncnn-vulkan preprocessing.
    mat.substract_mean_normalize([0.0, 0.0, 0.0], [1.0 / 255.0] * 3)

    with _INFER_LOCK:
        extractor = net.create_extractor()
        extractor.input("data", mat)
        ret, out = extractor.extract("output")
    if ret != 0:
        raise RuntimeError(f"ncnn inference failed ({ret})")

    out_arr = np.array(out)
    if out_arr.ndim != 3 or out_arr.shape[0] != 3:
        raise RuntimeError("unexpected model output")
    out_arr = np.transpose(out_arr, (1, 2, 0))
    out_arr = np.clip(out_arr * 255.0, 0.0, 255.0)
    out_arr = np.rint(out_arr).astype(np.uint8)
    return Image.fromarray(out_arr, "RGB")


def _decode(data: bytes) -> tuple[Image.Image, bytes | None]:
    try:
        with Image.open(io.BytesIO(data)) as opened:
            opened.seek(0)
            if opened.width * opened.height > MAX_INPUT_PIXELS:
                raise UpscaleError("图片像素过大，请使用较小的图片")
            opened.load()
            icc = opened.info.get("icc_profile")
            oriented = ImageOps.exif_transpose(opened)
            return oriented.copy(), icc
    except UpscaleError:
        raise
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise UpscaleError("输入的不是图片，无法处理") from exc


def _encode_png(image: Image.Image, icc: bytes | None) -> bytes:
    buf = io.BytesIO()
    kwargs = {"format": "PNG", "compress_level": 6}
    if icc:
        kwargs["icc_profile"] = icc
    image.save(buf, **kwargs)
    return buf.getvalue()


def process_bytes(data: bytes, target: str = "1080p") -> UpscaleResult:
    started = time.perf_counter()
    target = normalize_target(target)
    if not data:
        raise UpscaleError("文件为空")

    source, icc = _decode(data)
    src_w, src_h = source.size

    short_edge = TARGET_SHORT_EDGES[target]
    out_w, out_h = target_size(src_w, src_h, short_edge)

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

    src_short = min(src_w, src_h)
    engine = "lanczos"

    if short_edge > src_short:
        needed = short_edge / src_short
        scale = _choose_scale(needed)
        try:
            ai = _neural_pass(rgb, scale)
            ai = ai.resize((out_w, out_h), Image.Resampling.LANCZOS)
            ai = ai.filter(ImageFilter.UnsharpMask(radius=1.1, percent=55, threshold=2))
            rgb = ai
            engine = _model_name(scale)
        except Exception:
            LOGGER.exception("neural upscale failed; falling back to Lanczos")
            rgb = rgb.resize((out_w, out_h), Image.Resampling.LANCZOS)
            engine = "lanczos-fallback"
    else:
        if (out_w, out_h) != (src_w, src_h):
            rgb = rgb.resize((out_w, out_h), Image.Resampling.LANCZOS)

    if alpha is not None:
        alpha = alpha.resize((out_w, out_h), Image.Resampling.LANCZOS)
        rgb = rgb.convert("RGBA")
        rgb.putalpha(alpha)

    encoded = _encode_png(rgb, icc)
    elapsed_ms = round((time.perf_counter() - started) * 1000)
    return UpscaleResult(
        data=encoded,
        width=out_w,
        height=out_h,
        source_width=src_w,
        source_height=src_h,
        target=target,
        engine=engine,
        elapsed_ms=elapsed_ms,
    )
