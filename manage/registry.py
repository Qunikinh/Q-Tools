"""Tool registration loaded from one JSON file per tool in manage/data."""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
APPS_DIR = BASE_DIR.parent / "apps"
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
MODULE_RE = re.compile(r"^[a-z][a-z0-9_]*$")


@dataclass(frozen=True)
class ToolSpec:
    slug: str
    module: str
    name: str
    subtitle: str
    description: str
    icon: str
    tags: tuple[str, ...]
    order: int = 0

    @property
    def href(self) -> str:
        return f"/tools/{self.slug}/"

    @property
    def icon_url(self) -> str:
        return f"/tools/{self.slug}/icon.svg"

    @property
    def icon_path(self) -> Path:
        return APPS_DIR / self.module / self.icon

    def public(self, active: bool = False) -> dict:
        data = asdict(self)
        data["tags"] = list(self.tags)
        data["href"] = self.href
        data["icon_url"] = self.icon_url
        data["active"] = active
        return data


def _require_string(data: dict, key: str, *, allow_empty: bool = False) -> str:
    value = data.get(key, "")
    if not isinstance(value, str):
        raise ValueError(f"{key} must be a string")
    value = value.strip()
    if not allow_empty and not value:
        raise ValueError(f"{key} is required")
    return value


def _load_registration(path: Path) -> ToolSpec:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"invalid registration {path.name}: {exc}") from exc
    if not isinstance(data, dict):
        raise RuntimeError(f"invalid registration {path.name}: expected an object")

    try:
        slug = _require_string(data, "slug")
        module = _require_string(data, "module")
        name = _require_string(data, "name")
        subtitle = _require_string(data, "subtitle", allow_empty=True)
        description = _require_string(data, "description", allow_empty=True)
        icon = _require_string(data, "icon")
        raw_tags = data.get("tags", [])
        order = int(data.get("order", 0))
        if not SLUG_RE.fullmatch(slug):
            raise ValueError("slug must use lowercase letters, digits and dashes")
        if not MODULE_RE.fullmatch(module):
            raise ValueError("module must be a Python package name")
        if not icon.endswith(".svg") or Path(icon).name != icon:
            raise ValueError("icon must be a .svg filename in the tool directory")
        if not isinstance(raw_tags, list) or not all(
            isinstance(tag, str) for tag in raw_tags
        ):
            raise ValueError("tags must be a list of strings")
        tags = tuple(tag.strip() for tag in raw_tags if tag.strip())
    except (TypeError, ValueError) as exc:
        raise RuntimeError(f"invalid registration {path.name}: {exc}") from exc

    app_dir = APPS_DIR / module
    if not (app_dir / "__init__.py").is_file() or not (app_dir / "web.py").is_file():
        raise RuntimeError(
            f"invalid registration {path.name}: apps/{module}/ is not a Python package"
        )
    icon_path = app_dir / icon
    if not icon_path.is_file():
        raise RuntimeError(
            f"invalid registration {path.name}: apps/{module}/{icon} is missing"
        )

    return ToolSpec(
        slug=slug,
        module=module,
        name=name,
        subtitle=subtitle,
        description=description,
        icon=icon,
        tags=tags,
        order=order,
    )


def _load_tools() -> tuple[ToolSpec, ...]:
    specs = [_load_registration(path) for path in sorted(DATA_DIR.glob("*.json"))]
    seen_slugs: set[str] = set()
    seen_modules: set[str] = set()
    for spec in specs:
        if spec.slug in seen_slugs:
            raise RuntimeError(f"duplicate tool slug: {spec.slug}")
        if spec.module in seen_modules:
            raise RuntimeError(f"duplicate tool module: {spec.module}")
        seen_slugs.add(spec.slug)
        seen_modules.add(spec.module)
    specs.sort(key=lambda spec: (spec.order, spec.slug))
    return tuple(specs)


TOOLS = _load_tools()
TOOL_BY_SLUG = {tool.slug: tool for tool in TOOLS}
