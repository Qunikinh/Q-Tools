#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_NAME="${CONDA_ENV_NAME:-Q-Tools}"
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8000}"

CONDA_BIN="${CONDA_EXE:-}"
if [[ -z "${CONDA_BIN}" ]]; then
  CONDA_BIN="$(command -v conda || true)"
fi
if [[ -z "${CONDA_BIN}" && -x "/home/qunikin/miniconda3/bin/conda" ]]; then
  CONDA_BIN="/home/qunikin/miniconda3/bin/conda"
fi
if [[ -z "${CONDA_BIN}" ]]; then
  echo "conda not found. Initialize conda or set CONDA_EXE." >&2
  exit 1
fi

cd "${ROOT}"
export PYTHONUNBUFFERED=1
exec "${CONDA_BIN}" run --no-capture-output -n "${ENV_NAME}" --cwd "${ROOT}" \
  python -m uvicorn app:app --host "${HOST}" --port "${PORT}" --workers 1
