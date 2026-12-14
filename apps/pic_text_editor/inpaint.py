"""LaMa inpainting shared by the picture text editor."""

from __future__ import annotations

import logging
import os
import threading
from pathlib import Path

os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")

import cv2
import numpy as np
import onnxruntime as ort

LOGGER = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent
MODEL_PATH = BASE_DIR / "models" / "lama_fp32.onnx"

CONTEXT_MARGIN = 96
MASK_DILATE = 5
FEATHER = 3
MODEL_SIZE = 512
MODEL_NAME = MODEL_PATH.stem

_SESSION: ort.InferenceSession | None = None
_SESSION_LOCK = threading.Lock()
_INFER_LOCK = threading.Lock()
_MASK_KERNEL = np.ones((MASK_DILATE, MASK_DILATE), np.uint8)


def _thread_count() -> int:
    raw = os.environ.get("PIC_TEXT_EDITOR_THREADS")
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
    mask[
        max(0, y1 - sy1) : min(side, y2 - sy1),
        max(0, x1 - sx1) : min(side, x2 - sx1),
    ] = 1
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
    blended = (
        result.astype(np.float32) * alpha
        + crop.astype(np.float32) * (1.0 - alpha)
    )
    blended = np.clip(blended, 0, 255).astype(np.uint8)
    image[iy1:iy2, ix1:ix2] = blended[
        top : top + (iy2 - iy1),
        left : left + (ix2 - ix1),
    ]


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


def _opencv_fallback(
    image: np.ndarray, boxes: list[tuple[int, int, int, int]]
) -> np.ndarray:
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
