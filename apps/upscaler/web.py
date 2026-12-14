from __future__ import annotations

import asyncio
import logging
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from ..limitation import read_upload
from .core import MODEL_DIR, TARGET_SHORT_EDGES, UpscaleError, process_bytes

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "page"

LOGGER = logging.getLogger("upscaler.web")

app = FastAPI(
    title="Upscaler",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)


@app.get("/", include_in_schema=False)
async def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/api/health")
async def health() -> dict:
    models = {}
    for scale in (2, 3, 4):
        name = f"realesr-animevideov3-x{scale}"
        models[name] = (MODEL_DIR / f"{name}.param").is_file() and (
            MODEL_DIR / f"{name}.bin"
        ).is_file()
    return {
        "status": "ok",
        "targets": list(TARGET_SHORT_EDGES),
        "models": models,
    }


@app.post("/api/upscale")
async def upscale(
    file: UploadFile | None = File(None),
    target: str = Form("1080p"),
) -> Response:
    if file is None:
        raise HTTPException(400, "输入的不是图片，无法处理")
    data = await read_upload(file)

    try:
        result = await asyncio.to_thread(process_bytes, data, target)
    except UpscaleError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        LOGGER.exception("unexpected processing error")
        raise HTTPException(500, "处理失败，请重试") from exc

    headers = {
        "Cache-Control": "no-store",
        "X-Output-Width": str(result.width),
        "X-Output-Height": str(result.height),
        "X-Source-Width": str(result.source_width),
        "X-Source-Height": str(result.source_height),
        "X-Target": result.target,
        "X-Engine": result.engine,
        "X-Elapsed-Ms": str(result.elapsed_ms),
        "Content-Disposition": 'inline; filename="upscaled.png"',
    }
    LOGGER.info(
        "upscaled %dx%d -> %dx%d via %s in %dms",
        result.source_width,
        result.source_height,
        result.width,
        result.height,
        result.engine,
        result.elapsed_ms,
    )
    return Response(content=result.data, media_type="image/png", headers=headers)


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
