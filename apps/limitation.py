"""Shared file-size and upload validation for tool sub-applications."""

from __future__ import annotations

from fastapi import HTTPException, UploadFile

MAX_UPLOAD_BYTES = 30 * 1024 * 1024


async def read_upload(file: UploadFile) -> bytes:
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    await file.close()
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "文件超过 30 MB 限制")
    if not data:
        raise HTTPException(400, "文件为空")
    return data
