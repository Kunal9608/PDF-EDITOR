import uuid
import shutil
import tempfile
from fastapi import APIRouter, HTTPException, Depends, UploadFile, File
from sqlalchemy.orm import Session

from backend.app.core.config import UPLOAD_DIR
from backend.app.core.database import get_db
from backend.app.core.models import Document, EditTransaction
from backend.app.core.schemas import PageRotateOperation, PageReorderOperation, PageDeleteOperation
from backend.app.services.page_manager import PageManagerService
from backend.app.api.editor import record_transaction

router = APIRouter(prefix="/pages", tags=["Page Management"])

@router.post("/{doc_id}/rotate")
def rotate_page(doc_id: str, op: PageRotateOperation, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="ROTATE_PAGE",
        description=f"Rotated Page {op.page_number} by {op.degrees}°",
        db=db,
    )

    res = PageManagerService.rotate_page(doc.current_path, next_snapshot, op.page_number, op.degrees)
    doc.current_path = next_snapshot
    db.commit()
    return res

@router.post("/{doc_id}/reorder")
def reorder_pages(doc_id: str, op: PageReorderOperation, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="REORDER_PAGES",
        description=f"Reordered pages: {op.new_order}",
        db=db,
    )

    res = PageManagerService.reorder_pages(doc.current_path, next_snapshot, op.new_order)
    doc.current_path = next_snapshot
    db.commit()
    return res

@router.post("/{doc_id}/delete")
def delete_pages(doc_id: str, op: PageDeleteOperation, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="DELETE_PAGES",
        description=f"Deleted pages: {op.page_numbers}",
        db=db,
    )

    res = PageManagerService.delete_pages(doc.current_path, next_snapshot, op.page_numbers)
    doc.current_path = next_snapshot
    doc.page_count -= res["deleted_count"]
    db.commit()
    return res

@router.post("/{doc_id}/insert-blank")
def insert_blank_page(doc_id: str, after_page: int = 1, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="INSERT_PAGE",
        description=f"Inserted blank page after Page {after_page}",
        db=db,
    )

    res = PageManagerService.insert_blank_page(doc.current_path, next_snapshot, after_page)
    doc.current_path = next_snapshot
    doc.page_count += 1
    db.commit()
    return res

@router.post("/{doc_id}/duplicate")
def duplicate_page(doc_id: str, page_number: int = 1, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="DUPLICATE_PAGE",
        description=f"Duplicated Page {page_number}",
        db=db,
    )

    res = PageManagerService.duplicate_page(doc.current_path, next_snapshot, page_number)
    doc.current_path = next_snapshot
    doc.page_count = res.get("new_page_count", doc.page_count + 1)
    db.commit()
    return res

@router.post("/{doc_id}/merge")
async def merge_pdf(doc_id: str, file: UploadFile = File(...), db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF files can be merged.")

    with tempfile.NamedTemporaryFile(delete=False, suffix=".pdf") as tmp:
        shutil.copyfileobj(file.file, tmp)
        tmp_path = tmp.name

    try:
        next_snapshot = record_transaction(
            doc,
            action_type="MERGE_PDF",
            description=f"Merged PDF '{file.filename}'",
            db=db,
        )
        res = PageManagerService.merge_pdf(doc.current_path, tmp_path, next_snapshot)
        doc.current_path = next_snapshot
        doc.page_count = res["new_page_count"]
        db.commit()
        return res
    finally:
        try:
            import os
            os.unlink(tmp_path)
        except OSError:
            pass
