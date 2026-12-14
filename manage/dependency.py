"""Download and verify model files declared in tool registrations."""

from __future__ import annotations

import argparse
import hashlib
import logging
import os
import tempfile
import time
import urllib.request
from pathlib import Path

from .registry import APPS_DIR, TOOLS, ModelSpec, ToolSpec

LOGGER = logging.getLogger("manage.dependency")
CHUNK_SIZE = 1024 * 1024
RETRIES = 2


class DependencyError(RuntimeError):
    """A model dependency could not be made available."""


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(CHUNK_SIZE), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_model(path: Path, model: ModelSpec) -> tuple[bool, str]:
    if not path.is_file():
        return False, "missing"
    actual_size = path.stat().st_size
    if model.size and actual_size != model.size:
        return False, f"size mismatch ({actual_size} != {model.size})"
    if model.sha256:
        actual = _sha256(path)
        if actual != model.sha256:
            return False, f"sha256 mismatch ({actual} != {model.sha256})"
    return True, "ok"


def _download_once(model: ModelSpec, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(
        dir=destination.parent,
        prefix=f".{destination.name}.",
        suffix=".part",
    )
    os.close(fd)
    temp = Path(temp_name)
    try:
        request = urllib.request.Request(
            model.url,
            headers={
                "User-Agent": "Q-Tools/1.0 model dependency",
                "Accept": "*/*",
            },
        )
        LOGGER.info("downloading %s -> %s", model.url, destination)
        downloaded = 0
        next_report = 0
        with (
            urllib.request.urlopen(request, timeout=60) as response,
            temp.open("wb") as output,
        ):
            total_header = response.headers.get("Content-Length", "")
            total = int(total_header) if total_header.isdigit() else 0
            while True:
                chunk = response.read(CHUNK_SIZE)
                if not chunk:
                    break
                output.write(chunk)
                downloaded += len(chunk)
                if downloaded >= next_report:
                    if total:
                        LOGGER.info(
                            "  %s: %d%% (%d/%d MB)",
                            destination.name,
                            min(100, round(downloaded * 100 / total)),
                            downloaded // (1024 * 1024),
                            total // (1024 * 1024),
                        )
                    else:
                        LOGGER.info(
                            "  %s: %d MB",
                            destination.name,
                            downloaded // (1024 * 1024),
                        )
                    next_report = downloaded + 16 * 1024 * 1024
            output.flush()
            os.fsync(output.fileno())

        valid, reason = verify_model(temp, model)
        if not valid:
            raise DependencyError(f"downloaded file rejected: {reason}")
        os.replace(temp, destination)
        try:
            os.chmod(destination, 0o644)
        except OSError:
            pass
        LOGGER.info("model ready: %s", destination)
    finally:
        if temp.exists():
            temp.unlink()


def _download_model(model: ModelSpec, destination: Path) -> None:
    last_error: Exception | None = None
    for attempt in range(1, RETRIES + 1):
        try:
            _download_once(model, destination)
            return
        except Exception as exc:
            last_error = exc
            LOGGER.warning(
                "download failed for %s (attempt %d/%d): %s",
                model.url,
                attempt,
                RETRIES,
                exc,
            )
            if attempt < RETRIES:
                time.sleep(1.5)
    raise DependencyError(
        f"could not download {model.path}: {last_error}"
    ) from last_error


def ensure_dependencies(
    tools: tuple[ToolSpec, ...] = TOOLS,
    *,
    force: bool = False,
) -> None:
    """Check every registered model, downloading missing or invalid files."""
    checked = 0
    for tool in tools:
        for model in tool.models:
            destination = APPS_DIR / tool.module / model.path
            checked += 1
            valid, reason = verify_model(destination, model)
            if valid and not force:
                LOGGER.debug("model ok: %s", destination)
                continue
            if destination.exists() and not valid:
                LOGGER.warning("replacing invalid model %s: %s", destination, reason)
            else:
                LOGGER.info("missing model: %s", destination)
            _download_model(model, destination)
    LOGGER.info("model dependencies ready (%d checked)", checked)


def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    parser = argparse.ArgumentParser(
        description="Check and download Q-Tools model dependencies."
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="download every registered model again, even if valid",
    )
    args = parser.parse_args()
    try:
        ensure_dependencies(force=args.force)
    except DependencyError as exc:
        raise SystemExit(str(exc)) from exc


if __name__ == "__main__":
    main()
