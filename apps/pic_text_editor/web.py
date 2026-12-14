from __future__ import annotations

import asyncio
import logging
from dataclasses import asdict
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from ..limitation import read_upload
from .core import (
    FONT_FAMILIES,
    TextEditorError,
    analyze_bytes,
    render_bytes,
)

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "page"

LOGGER = logging.getLogger("pic-text-editor.web")

app = FastAPI(
    title="PIC Text Editor",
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
        "engine": "rapidocr",
        "fonts": FONT_FAMILIES,
    }


@app.post("/api/analyze")
async def analyze(file: UploadFile | None = File(None)) -> dict:
    if file is None:
        raise HTTPException(400, "输入的不是图片，无法处理")
    data = await read_upload(file)
    try:
        result = await asyncio.to_thread(analyze_bytes, data)
    except TextEditorError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        LOGGER.exception("text analysis failed")
        raise HTTPException(500, "文字识别失败，请重试") from exc
    return asdict(result)


@app.post("/api/render")
async def render(
    file: UploadFile | None = File(None),
    boxes: str = Form(...),
) -> Response:
    if file is None:
        raise HTTPException(400, "输入的不是图片，无法处理")
    data = await read_upload(file)
    try:
        result = await asyncio.to_thread(render_bytes, data, boxes)
    except TextEditorError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        LOGGER.exception("text repair render failed")
        raise HTTPException(500, "生成新图失败，请重试") from exc

    headers = {
        "Cache-Control": "no-store",
        "X-Output-Width": str(result.width),
        "X-Output-Height": str(result.height),
        "X-Boxes": str(result.boxes),
        "X-Engine": result.engine,
        "X-Elapsed-Ms": str(result.elapsed_ms),
        "Content-Disposition": 'inline; filename="repaired.png"',
    }
    LOGGER.info(
        "repaired %d box(es) on %dx%d via %s in %dms",
        result.boxes,
        result.width,
        result.height,
        result.engine,
        result.elapsed_ms,
    )
    return Response(content=result.data, media_type="image/png", headers=headers)


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
