import os
from fastapi import APIRouter, HTTPException, Depends
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
from backend.app.core.database import get_db
from backend.app.core.models import Document
from backend.app.core.schemas import ExportRequest
from backend.app.services.export_service import ExportService

router = APIRouter(prefix="/export", tags=["Export"])

@router.post("/{doc_id}")
def export_document_endpoint(doc_id: str, req: ExportRequest, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    res = ExportService.export(
        pdf_path=doc.current_path,
        export_req=req,
        base_filename=doc.filename,
    )
    return res

@router.get("/{doc_id}/download")
def download_document(doc_id: str, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc or not os.path.exists(doc.current_path):
        raise HTTPException(status_code=404, detail="Document not found on disk.")

    return FileResponse(
        path=doc.current_path,
        filename=f"edited_{doc.filename}",
        media_type="application/pdf",
    )
