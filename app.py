from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from manage.dependency import ensure_dependencies
from manage.lazy import LazyTool
from manage.registry import TOOLS, TOOL_BY_SLUG

BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"
WEB_STATIC_DIR = WEB_DIR / "static"

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await asyncio.to_thread(ensure_dependencies)
    yield


app = FastAPI(
    title="Q-Tools",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=lifespan,
)

LAZY_TOOLS: dict[str, LazyTool] = {}


@app.get("/", include_in_schema=False)
async def home() -> FileResponse:
    return FileResponse(WEB_DIR / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/api/tools")
async def list_tools() -> list[dict]:
    return [
        spec.public(active=LAZY_TOOLS[spec.slug].active)
        for spec in TOOLS
    ]


@app.get("/api/health")
async def health() -> dict:
    return {
        "status": "ok",
        "tools": [
            {
                "slug": spec.slug,
                "active": LAZY_TOOLS[spec.slug].active,
            }
            for spec in TOOLS
        ],
    }


@app.get("/tools/{slug}/icon.svg", include_in_schema=False)
async def tool_icon(slug: str) -> FileResponse:
    spec = TOOL_BY_SLUG.get(slug)
    if spec is None or not spec.icon_path.is_file():
        raise HTTPException(404)
    return FileResponse(spec.icon_path, media_type="image/svg+xml")


@app.get("/tools/{slug}")
async def tool_redirect(slug: str) -> RedirectResponse:
    spec = TOOL_BY_SLUG.get(slug)
    if spec is None:
        return RedirectResponse("/", status_code=307)
    return RedirectResponse(spec.href, status_code=307)


for _spec in TOOLS:
    _lazy = LazyTool(_spec)
    LAZY_TOOLS[_spec.slug] = _lazy
    app.mount(f"/tools/{_spec.slug}", _lazy, name=f"tool-{_spec.slug}")

app.mount("/assets", StaticFiles(directory=WEB_STATIC_DIR), name="assets")
