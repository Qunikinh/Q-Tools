from __future__ import annotations

import asyncio
import logging
from pathlib import Path

import onnxruntime as ort
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from ..limitation import read_upload
from .core import MODEL_PATH, EraseError, erase_bytes

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "page"

LOGGER = logging.getLogger("text-eraser.web")

app = FastAPI(
    title="Text Eraser",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)


@app.get("/", include_in_schema=False)
async def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/api/health")
async def health() -> dict:
    return {
        "status": "ok",
        "model": MODEL_PATH.is_file(),
        "model_name": MODEL_PATH.name,
        "onnxruntime": ort.__version__,
    }


@app.post("/api/erase")
async def erase(
    file: UploadFile | None = File(None),
    boxes: str = Form(...),
) -> Response:
    if file is None:
        raise HTTPException(400, "输入的不是图片，无法处理")
    data = await read_upload(file)

    try:
        result = await asyncio.to_thread(erase_bytes, data, boxes)
    except EraseError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        LOGGER.exception("unexpected processing error")
        raise HTTPException(500, "处理失败，请重试") from exc

    headers = {
        "Cache-Control": "no-store",
        "X-Output-Width": str(result.width),
        "X-Output-Height": str(result.height),
        "X-Boxes": str(result.boxes),
        "X-Engine": result.engine,
        "X-Elapsed-Ms": str(result.elapsed_ms),
        "Content-Disposition": 'inline; filename="cleaned.png"',
    }
    LOGGER.info(
        "erased %d box(es) on %dx%d via %s in %dms",
        result.boxes,
        result.width,
        result.height,
        result.engine,
        result.elapsed_ms,
    )
    return Response(content=result.data, media_type="image/png", headers=headers)


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
