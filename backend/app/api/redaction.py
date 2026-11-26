from fastapi import APIRouter, HTTPException, Depends
from sqlalchemy.orm import Session

from backend.app.core.database import get_db
from backend.app.core.models import Document
from backend.app.core.schemas import RedactionOperation
from backend.app.services.redaction_service import RedactionService
from backend.app.api.editor import record_transaction

router = APIRouter(prefix="/redaction", tags=["Redaction"])

@router.post("/{doc_id}/apply")
def apply_redaction(doc_id: str, op: RedactionOperation, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    next_snapshot = record_transaction(
        doc,
        action_type="REDACT_CONTENT",
        description=f"Permanently redacted area on Page {op.page_number}",
        db=db,
    )

    res = RedactionService.apply_redaction(doc.current_path, next_snapshot, op)
    doc.current_path = next_snapshot
    db.commit()
    return res
