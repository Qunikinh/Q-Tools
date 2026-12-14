"""Lazy ASGI mount for a tool sub-application."""

from __future__ import annotations

import asyncio
import importlib
import logging
import time

from .registry import ToolSpec

LOGGER = logging.getLogger(__name__)


class LazyTool:
    """Import and mount a tool only when its first request arrives."""

    def __init__(self, spec: ToolSpec) -> None:
        self.spec = spec
        self._app = None
        self._lock = asyncio.Lock()

    @property
    def active(self) -> bool:
        return self._app is not None

    async def _ensure_app(self):
        if self._app is not None:
            return self._app
        async with self._lock:
            if self._app is None:
                started = time.perf_counter()
                module = await asyncio.to_thread(
                    importlib.import_module, f"apps.{self.spec.module}.web"
                )
                self._app = module.app
                LOGGER.info(
                    "activated tool %s in %.0f ms",
                    self.spec.slug,
                    (time.perf_counter() - started) * 1000,
                )
            return self._app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] not in ("http", "websocket"):
            return
        app = await self._ensure_app()
        await app(scope, receive, send)
