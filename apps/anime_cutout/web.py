from __future__ import annotations

import asyncio
import logging
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from ..limitation import read_upload
from .core import CutoutError, cutout_bytes, refine_bytes

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "page"

LOGGER = logging.getLogger("anime-cutout.web")

app = FastAPI(
    title="Anime Cutout",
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
        "engine": "ben2",
        "transparent": True,
    }


@app.post("/api/cutout")
async def cutout(file: UploadFile | None = File(None)) -> Response:
    if file is None:
        raise HTTPException(400, "输入的不是图片，无法处理")
    data = await read_upload(file)
    try:
        result = await asyncio.to_thread(cutout_bytes, data)
    except CutoutError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        LOGGER.exception("anime cutout failed")
        raise HTTPException(500, "抠图失败，请重试") from exc

    headers = {
        "Cache-Control": "no-store",
        "X-Output-Width": str(result.width),
        "X-Output-Height": str(result.height),
        "X-Engine": result.engine,
        "X-Elapsed-Ms": str(result.elapsed_ms),
        "Content-Disposition": 'inline; filename="cutout.png"',
    }
    LOGGER.info(
        "cutout %dx%d via %s in %dms",
        result.width,
        result.height,
        result.engine,
        result.elapsed_ms,
    )
    return Response(content=result.data, media_type="image/png", headers=headers)


@app.post("/api/refine")
async def refine(file: UploadFile | None = File(None)) -> Response:
    if file is None:
        raise HTTPException(400, "输入的不是图片，无法处理")
    data = await read_upload(file)
    try:
        result = await asyncio.to_thread(refine_bytes, data)
    except CutoutError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        LOGGER.exception("anime cutout refine failed")
        raise HTTPException(500, "优化边缘失败，请重试") from exc

    headers = {
        "Cache-Control": "no-store",
        "X-Output-Width": str(result.width),
        "X-Output-Height": str(result.height),
        "X-Engine": result.engine,
        "X-Elapsed-Ms": str(result.elapsed_ms),
        "Content-Disposition": 'inline; filename="refined.png"',
    }
    LOGGER.info(
        "refined %dx%d via %s in %dms",
        result.width,
        result.height,
        result.engine,
        result.elapsed_ms,
    )
    return Response(content=result.data, media_type="image/png", headers=headers)


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
