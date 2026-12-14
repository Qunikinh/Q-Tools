#!/usr/bin/env python3
"""Command line entry point for the upscaler."""

from __future__ import annotations

import argparse
from pathlib import Path

from .core import TARGET_LABELS, process_bytes


def main() -> None:
    parser = argparse.ArgumentParser(description="Lightweight image upscaler")
    parser.add_argument("input", type=Path, help="input image")
    parser.add_argument(
        "-t",
        "--target",
        default="1080p",
        choices=("480p", "720p", "1080p", "2k"),
        help="target short edge (default: 1080p)",
    )
    parser.add_argument("-o", "--output", type=Path, help="output PNG path")
    args = parser.parse_args()

    output = args.output or args.input.with_name(
        f"{args.input.stem}_{TARGET_LABELS[args.target].lower()}.png"
    )
    result = process_bytes(args.input.read_bytes(), args.target)
    output.write_bytes(result.data)
    print(
        f"{result.source_width}x{result.source_height} -> "
        f"{result.width}x{result.height} | {result.engine} | "
        f"{result.elapsed_ms / 1000:.2f}s | {output}"
    )


if __name__ == "__main__":
    main()
