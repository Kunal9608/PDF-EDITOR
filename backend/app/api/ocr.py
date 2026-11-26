from fastapi import APIRouter, HTTPException, Depends
from sqlalchemy.orm import Session
from backend.app.core.database import get_db
from backend.app.core.models import Document
from backend.app.services.ocr_service import OCRService

router = APIRouter(prefix="/ocr", tags=["OCR"])

@router.post("/{doc_id}/pages/{page_num}")
def run_page_ocr(doc_id: str, page_num: int, lang: str = "en", dpi: int = 300, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    blocks = OCRService.process_scanned_page(doc.current_path, page_num, lang, dpi, doc_id=doc_id)
    return {
        "document_id": doc_id,
        "page_number": page_num,
        "blocks_detected": len(blocks),
        "text_blocks": blocks,
    }
