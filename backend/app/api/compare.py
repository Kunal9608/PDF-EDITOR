from fastapi import APIRouter, HTTPException, Depends
from sqlalchemy.orm import Session
from backend.app.core.database import get_db
from backend.app.core.models import Document
from backend.app.services.diff_service import DiffService

router = APIRouter(prefix="/compare", tags=["Compare"])

@router.get("/{doc_id}/diff")
def compare_original_and_current(doc_id: str, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    diff = DiffService.compare_documents(doc.original_path, doc.current_path)
    return diff
