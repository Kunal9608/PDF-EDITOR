import os
import uuid
import shutil
from fastapi import APIRouter, HTTPException, Depends
from sqlalchemy.orm import Session

from backend.app.core.config import UPLOAD_DIR
from backend.app.core.database import get_db
from backend.app.core.models import Document, EditTransaction
from backend.app.core.schemas import (
    TextEditOperation,
    AddTextOperation,
    AddShapeOperation,
    AddImageOperation,
    AddAnnotationOperation,
    AddInkOperation,
    AddWatermarkOperation,
    DeleteElementOperation,
)
from backend.app.services.pdf_editor import PDFEditorService

router = APIRouter(prefix="/editor", tags=["Editor"])

def record_transaction(doc: Document, action_type: str, description: str, db: Session) -> str:
    """Helper to save a new immutable snapshot of the document state for undo/redo."""
    from backend.app.api.history import clear_redo_stack
    clear_redo_stack(doc.id)

    # Count existing transactions
    count = db.query(EditTransaction).filter(EditTransaction.document_id == doc.id).count()
    next_step = count
    new_snapshot_path = str(UPLOAD_DIR / f"{doc.id}_step_{next_step}.pdf")

    t = EditTransaction(
        id=str(uuid.uuid4()),
        document_id=doc.id,
        step=next_step,
        action_type=action_type,
        description=description,
        snapshot_path=new_snapshot_path,
    )
    db.add(t)
    return new_snapshot_path

@router.post("/{doc_id}/edit-text")
def edit_existing_text(doc_id: str, op: TextEditOperation, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="EDIT_TEXT",
        description=f"Edited text on Page {op.page_number}: '{op.original_text[:20]}...' -> '{op.new_text[:20]}...'",
        db=db,
    )

    try:
        res = PDFEditorService.edit_existing_text(
            pdf_path=doc.current_path,
            output_path=next_snapshot,
            op=op,
        )
        from backend.app.services.ocr_service import OCRService
        OCRService.update_ocr_cache_span(
            doc_id=doc_id,
            page_number=op.page_number,
            target_bbox=op.target_bbox,
            new_text=op.new_text,
            font_color=res.get("color_used") or op.font_color,
            font_size=res.get("font_size") or op.font_size,
            font_weight=op.font_weight,
            font_style=op.font_style,
            blur=op.blur,
        )
        doc.current_path = next_snapshot
        db.commit()
        return res
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Text editing failed: {str(e)}")

@router.post("/{doc_id}/add-text")
def add_new_text(doc_id: str, op: AddTextOperation, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="ADD_TEXT",
        description=f"Added text box on Page {op.page_number}: '{op.text[:20]}...'",
        db=db,
    )

    try:
        res = PDFEditorService.add_text_element(
            pdf_path=doc.current_path,
            output_path=next_snapshot,
            op=op,
        )
        doc.current_path = next_snapshot
        db.commit()
        return res
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Add text failed: {str(e)}")

@router.post("/{doc_id}/add-shape")
def add_shape(doc_id: str, op: AddShapeOperation, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="ADD_SHAPE",
        description=f"Added {op.shape_type} on Page {op.page_number}",
        db=db,
    )

    try:
        res = PDFEditorService.add_shape_element(
            pdf_path=doc.current_path,
            output_path=next_snapshot,
            op=op,
        )
        doc.current_path = next_snapshot
        db.commit()
        return res
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Add shape failed: {str(e)}")

@router.post("/{doc_id}/add-image")
def add_image(doc_id: str, op: AddImageOperation, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="ADD_IMAGE",
        description=f"Added image on Page {op.page_number}",
        db=db,
    )

    try:
        res = PDFEditorService.add_image_element(
            pdf_path=doc.current_path,
            output_path=next_snapshot,
            op=op,
        )
        doc.current_path = next_snapshot
        db.commit()
        return res
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Add image failed: {str(e)}")

@router.post("/{doc_id}/annotate")
def add_annotation(doc_id: str, op: AddAnnotationOperation, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="ANNOTATE",
        description=f"Added {op.annot_type} on Page {op.page_number}",
        db=db,
    )
    try:
        res = PDFEditorService.add_annotation_element(doc.current_path, next_snapshot, op)
        doc.current_path = next_snapshot
        db.commit()
        return res
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Annotation failed: {str(e)}")

@router.post("/{doc_id}/draw-ink")
def draw_ink(doc_id: str, op: AddInkOperation, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="DRAW_INK",
        description=f"Added freehand drawing on Page {op.page_number}",
        db=db,
    )
    try:
        res = PDFEditorService.add_ink_element(doc.current_path, next_snapshot, op)
        doc.current_path = next_snapshot
        db.commit()
        return res
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Drawing failed: {str(e)}")

@router.post("/{doc_id}/watermark")
def add_watermark(doc_id: str, op: AddWatermarkOperation, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="WATERMARK",
        description=f"Added watermark '{op.text}'",
        db=db,
    )
    try:
        res = PDFEditorService.add_watermark_all_pages(doc.current_path, next_snapshot, op)
        doc.current_path = next_snapshot
        db.commit()
        return res
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Watermark failed: {str(e)}")

@router.post("/{doc_id}/delete-element")
def delete_element(doc_id: str, op: DeleteElementOperation, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="DELETE_ELEMENT",
        description=f"Deleted element on Page {op.page_number}",
        db=db,
    )
    try:
        res = PDFEditorService.delete_element(doc.current_path, next_snapshot, op)
        from backend.app.services.ocr_service import OCRService
        OCRService.update_ocr_cache_span(
            doc_id=doc_id,
            page_number=op.page_number,
            target_bbox=op.bbox,
            remove=True,
        )
        doc.current_path = next_snapshot
        db.commit()
        return res
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Delete element failed: {str(e)}")
