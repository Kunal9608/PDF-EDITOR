from typing import Dict, List, Any
from fastapi import APIRouter, HTTPException, Depends
from sqlalchemy.orm import Session
from backend.app.core.database import get_db
from backend.app.core.models import Document, EditTransaction

router = APIRouter(prefix="/history", tags=["History & Undo/Redo"])

# In-memory stack of undone transactions per document for redo support
redo_stack: Dict[str, List[Dict[str, Any]]] = {}

def clear_redo_stack(doc_id: str):
    if doc_id in redo_stack:
        redo_stack[doc_id] = []

@router.get("/{doc_id}/transactions")
def get_transactions(doc_id: str, db: Session = Depends(get_db)):
    txs = db.query(EditTransaction).filter(EditTransaction.document_id == doc_id).order_by(EditTransaction.step.asc()).all()
    can_redo = len(redo_stack.get(doc_id, [])) > 0
    return {
        "transactions": [
            {
                "id": t.id,
                "step": t.step,
                "action_type": t.action_type,
                "description": t.description,
                "created_at": t.created_at.isoformat() if t.created_at else None,
            }
            for t in txs
        ],
        "can_undo": len(txs) > 1,
        "can_redo": can_redo,
    }

@router.post("/{doc_id}/undo")
def undo_transaction(doc_id: str, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    txs = db.query(EditTransaction).filter(EditTransaction.document_id == doc_id).order_by(EditTransaction.step.asc()).all()
    if len(txs) <= 1:
        raise HTTPException(status_code=400, detail="Cannot undo initial upload state.")

    # Current snapshot is the last one; revert to second-to-last
    current_tx = txs[-1]
    prev_tx = txs[-2]

    # Save to redo stack
    if doc_id not in redo_stack:
        redo_stack[doc_id] = []
    redo_stack[doc_id].append({
        "id": current_tx.id,
        "step": current_tx.step,
        "action_type": current_tx.action_type,
        "description": current_tx.description,
        "snapshot_path": current_tx.snapshot_path,
    })

    doc.current_path = prev_tx.snapshot_path
    db.delete(current_tx)
    db.commit()

    return {
        "status": "undone",
        "current_step": prev_tx.step,
        "description": f"Reverted: {current_tx.description}",
        "can_undo": len(txs) - 1 > 1,
        "can_redo": True,
    }

@router.post("/{doc_id}/redo")
def redo_transaction(doc_id: str, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    stack = redo_stack.get(doc_id, [])
    if not stack:
        raise HTTPException(status_code=400, detail="No action to redo.")

    redo_item = stack.pop()
    new_tx = EditTransaction(
        id=redo_item["id"],
        document_id=doc_id,
        step=redo_item["step"],
        action_type=redo_item["action_type"],
        description=redo_item["description"],
        snapshot_path=redo_item["snapshot_path"],
    )
    db.add(new_tx)
    doc.current_path = redo_item["snapshot_path"]
    db.commit()

    txs_count = db.query(EditTransaction).filter(EditTransaction.document_id == doc_id).count()

    return {
        "status": "redone",
        "current_step": redo_item["step"],
        "description": f"Restored: {redo_item['description']}",
        "can_undo": txs_count > 1,
        "can_redo": len(stack) > 0,
    }
