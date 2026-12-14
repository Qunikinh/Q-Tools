#!/usr/bin/env python3
"""Command line entry point for the text eraser."""

from __future__ import annotations

import argparse
from pathlib import Path

from .core import erase_bytes


def main() -> None:
    parser = argparse.ArgumentParser(description="Erase selected text with LaMa")
    parser.add_argument("input", type=Path, help="input image")
    parser.add_argument(
        "--boxes",
        required=True,
        help='JSON list of [x1, y1, x2, y2], normalized 0..1 or pixels',
    )
    parser.add_argument("-o", "--output", type=Path, help="output PNG path")
    args = parser.parse_args()

    output = args.output or args.input.with_name(f"{args.input.stem}_cleaned.png")
    result = erase_bytes(args.input.read_bytes(), args.boxes)
    output.write_bytes(result.data)
    print(
        f"{result.width}x{result.height} | {result.boxes} box(es) | "
        f"{result.engine} | {result.elapsed_ms / 1000:.2f}s | {output}"
    )


if __name__ == "__main__":
    main()
