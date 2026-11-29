import base64
import os
import re
import tempfile
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel

from backend.app.core.config import settings

from backend.app.services.office_service import (
    detect_file_format,
    export_presentation,
    export_spreadsheet,
    export_word_document,
    parse_presentation,
    parse_spreadsheet,
    parse_word_document,
)
from backend.app.services.pdf_analyzer import PDFAnalyzer

router = APIRouter(prefix="/office", tags=["Unified Office Engine"])


class WordExportRequest(BaseModel):
    filename: str = "document"
    html: str = ""
    format: str = "docx"
    pageSize: str = "A4"
    orientation: str = "portrait"


class SheetExportRequest(BaseModel):
    filename: str = "workbook"
    sheets: List[Dict[str, Any]] = []
    format: str = "xlsx"
    activeIndex: int = 0


class SlidesExportRequest(BaseModel):
    filename: str = "presentation"
    slides: List[Dict[str, Any]] = []
    width: float = 960.0
    height: float = 540.0
    format: str = "pptx"


def _safe_download_name(filename: str, fallback: str, ext: str) -> str:
    base = os.path.splitext(os.path.basename(filename or fallback))[0] or fallback
    safe = re.sub(r"[^A-Za-z0-9._ -]", "_", base).strip() or fallback
    return f"{safe}{ext}"


@router.post("/open")
async def open_any_document(file: UploadFile = File(...)):
    """Auto-detects any uploaded file format and returns the structured editor payload."""
    raw = await file.read()
    max_bytes = settings.MAX_UPLOAD_SIZE_MB * 1024 * 1024
    if len(raw) > max_bytes:
        raise HTTPException(status_code=413, detail=f"File exceeds maximum allowed size ({settings.MAX_UPLOAD_SIZE_MB} MB).")
    filename = os.path.basename(file.filename or "untitled")
    info = detect_file_format(filename, raw)
    cat = info["category"]

    if cat == "pdf":
        with tempfile.TemporaryDirectory() as tmp:
            in_path = os.path.join(tmp, "input.pdf")
            with open(in_path, "wb") as f:
                f.write(raw)
            analysis = PDFAnalyzer.analyze_document("local", in_path, inline_previews=True)
            return {
                "category": "pdf",
                "filename": filename,
                "ext": ".pdf",
                "pdf_base64": base64.b64encode(raw).decode("ascii"),
                "analysis": analysis.model_dump(),
            }

    if cat == "image":
        return {
            "category": "image",
            "filename": filename,
            "ext": info["ext"],
        }

    if cat == "word":
        return parse_word_document(filename, raw)

    if cat == "sheet":
        return parse_spreadsheet(filename, raw)

    if cat == "slides":
        return parse_presentation(filename, raw)

    if cat == "code":
        text = raw.decode("utf-8", errors="replace")
        return {
            "category": "code",
            "filename": filename,
            "ext": info["ext"],
            "text": text,
        }

    raise HTTPException(status_code=415, detail=f"Unsupported or binary file format: {filename}")


@router.post("/word/export")
def export_word(req: WordExportRequest):
    data, mime, ext = export_word_document(
        html_content=req.html,
        fmt=req.format,
        page_size=req.pageSize,
        orientation=req.orientation,
    )
    dl_name = _safe_download_name(req.filename, "document", ext)
    return Response(
        content=data,
        media_type=mime,
        headers={"Content-Disposition": f'attachment; filename="{dl_name}"'},
    )


@router.post("/sheet/export")
def export_sheet(req: SheetExportRequest):
    data, mime, ext = export_spreadsheet(
        sheets=req.sheets,
        fmt=req.format,
        active_index=req.activeIndex,
    )
    dl_name = _safe_download_name(req.filename, "workbook", ext)
    return Response(
        content=data,
        media_type=mime,
        headers={"Content-Disposition": f'attachment; filename="{dl_name}"'},
    )


@router.post("/slides/export")
def export_slides(req: SlidesExportRequest):
    data, mime, ext = export_presentation(
        slides=req.slides,
        width=req.width,
        height=req.height,
        fmt=req.format,
    )
    dl_name = _safe_download_name(req.filename, "presentation", ext)
    return Response(
        content=data,
        media_type=mime,
        headers={"Content-Disposition": f'attachment; filename="{dl_name}"'},
    )
