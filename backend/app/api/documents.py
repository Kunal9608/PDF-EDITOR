import os
import uuid
import shutil
from typing import List, Optional
from fastapi import APIRouter, UploadFile, File, HTTPException, Depends
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from backend.app.core.config import settings, UPLOAD_DIR, RENDER_DIR
from backend.app.core.database import get_db, Base, engine
from backend.app.core.models import Document, EditTransaction
from backend.app.core.schemas import DocumentAnalysisSchema
from backend.app.services.pdf_analyzer import PDFAnalyzer

Base.metadata.create_all(bind=engine)

router = APIRouter(prefix="/documents", tags=["Documents"])

@router.post("/upload")
async def upload_document(file: UploadFile = File(...), db: Session = Depends(get_db)):
    if not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF files are supported.")

    doc_id = str(uuid.uuid4())
    safe_filename = "".join(c for c in file.filename if c.isalnum() or c in (" ", "-", "_", ".")).strip()
    save_path = str(UPLOAD_DIR / f"{doc_id}_{safe_filename}")

    with open(save_path, "wb") as f:
        shutil.copyfileobj(file.file, f)

    file_size = os.path.getsize(save_path)

    # Initial snapshot copy
    snapshot_path = str(UPLOAD_DIR / f"{doc_id}_step_0.pdf")
    shutil.copyfile(save_path, snapshot_path)

    # Initial Analysis
    analysis = PDFAnalyzer.analyze_document(doc_id, save_path)

    doc_entry = Document(
        id=doc_id,
        filename=safe_filename,
        original_path=save_path,
        current_path=snapshot_path,
        file_size=file_size,
        page_count=analysis.page_count,
        title=analysis.metadata.title,
        author=analysis.metadata.author,
        is_scanned=analysis.is_scanned,
        is_encrypted=analysis.is_encrypted,
    )
    db.add(doc_entry)

    # Step 0 Transaction
    t0 = EditTransaction(
        id=str(uuid.uuid4()),
        document_id=doc_id,
        step=0,
        action_type="UPLOAD",
        description="Original Document Uploaded",
        snapshot_path=snapshot_path,
    )
    db.add(t0)
    db.commit()

    return {
        "document_id": doc_id,
        "filename": safe_filename,
        "page_count": analysis.page_count,
        "file_size": file_size,
        "is_scanned": analysis.is_scanned,
        "analysis": analysis,
    }

@router.post("/sample/load")
def load_sample_document(db: Session = Depends(get_db)):
    """Generates and loads a realistic sample PDF with contract, scanned receipt, and appendix."""
    import io
    import fitz
    from PIL import Image, ImageDraw

    doc_id = str(uuid.uuid4())
    filename = "RAM KUMAR MUBEY.pdf"
    save_path = str(UPLOAD_DIR / f"{doc_id}_{filename}")

    doc = fitz.open()

    # Page 1: Native digital text
    p1 = doc.new_page(width=595, height=842)
    p1.insert_text(fitz.Point(72, 100), "ORBIT PDF Executive Contract", fontsize=20, fontname="hebo")
    p1.insert_text(fitz.Point(72, 140), "Name: Ram Kumar Mubey", fontsize=13, fontname="helv")
    p1.insert_text(fitz.Point(72, 168), "Designation: Senior Principal Architect", fontsize=12, fontname="heit")
    p1.insert_text(fitz.Point(72, 195), "Date of Joining: November 24, 2026", fontsize=12, fontname="helv")
    p1.insert_text(fitz.Point(72, 235), "Compensation: $185,000 USD Annual Base", fontsize=12, fontname="hebo")

    # Add a rectangle shape
    p1.draw_rect(fitz.Rect(72, 270, 500, 310), color=(1, 0.4, 0), width=1.5)
    p1.insert_text(fitz.Point(80, 295), "Confidentiality Clause: Strictly private and confidential document.", fontsize=10, fontname="tiro")

    # Page 2: Scanned receipt image
    p2 = doc.new_page(width=595, height=842)
    img = Image.new("RGB", (650, 300), color="white")
    d = ImageDraw.Draw(img)
    d.text((30, 40), "INVOICE #98214 - SCANNED RECEIPT", fill="black")
    d.text((30, 80), "Consulting Services: $4,500.00", fill="black")
    d.text((30, 120), "Status: PAID IN FULL", fill="black")

    img_bytes = io.BytesIO()
    img.save(img_bytes, format="PNG")
    p2.insert_image(fitz.Rect(72, 100, 480, 250), stream=img_bytes.getvalue())

    # Page 3: Appendix page
    p3 = doc.new_page(width=595, height=842)
    p3.insert_text(fitz.Point(72, 100), "Appendix A: Terms & Conditions", fontsize=16, fontname="hebo")
    p3.insert_text(fitz.Point(72, 130), "General conditions of service and software execution.", fontsize=11, fontname="helv")

    doc.save(save_path)
    doc.close()

    file_size = os.path.getsize(save_path)
    snapshot_path = str(UPLOAD_DIR / f"{doc_id}_step_0.pdf")
    shutil.copyfile(save_path, snapshot_path)

    analysis = PDFAnalyzer.analyze_document(doc_id, save_path)

    doc_entry = Document(
        id=doc_id,
        filename=filename,
        original_path=save_path,
        current_path=snapshot_path,
        file_size=file_size,
        page_count=analysis.page_count,
        title="Executive Contract - Ram Kumar Mubey",
        author="ORBIT Legal",
        is_scanned=analysis.is_scanned,
        is_encrypted=False,
    )
    db.add(doc_entry)

    t0 = EditTransaction(
        id=str(uuid.uuid4()),
        document_id=doc_id,
        step=0,
        action_type="UPLOAD",
        description="Sample Executive Contract Loaded",
        snapshot_path=snapshot_path,
    )
    db.add(t0)
    db.commit()

    return {
        "document_id": doc_id,
        "filename": filename,
        "page_count": analysis.page_count,
        "file_size": file_size,
        "is_scanned": analysis.is_scanned,
        "analysis": analysis,
    }

@router.get("/")
def list_documents(db: Session = Depends(get_db)):
    docs = db.query(Document).order_by(Document.updated_at.desc()).all()
    return [
        {
            "id": d.id,
            "filename": d.filename,
            "file_size": d.file_size,
            "page_count": d.page_count,
            "title": d.title,
            "is_scanned": d.is_scanned,
            "updated_at": d.updated_at.isoformat() if d.updated_at else None,
            "thumbnail_url": f"/api/documents/{d.id}/pages/1/preview",
        }
        for d in docs
    ]

@router.get("/{doc_id}")
def get_document(doc_id: str, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")
    return {
        "id": doc.id,
        "filename": doc.filename,
        "file_size": doc.file_size,
        "page_count": doc.page_count,
        "title": doc.title,
        "is_scanned": doc.is_scanned,
        "current_path": doc.current_path,
    }

@router.get("/{doc_id}/analyze", response_model=DocumentAnalysisSchema)
def analyze_document_endpoint(doc_id: str, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    analysis = PDFAnalyzer.analyze_document(doc.id, doc.current_path)
    return analysis

@router.get("/{doc_id}/pages/{page_num}/preview")
def get_page_preview(doc_id: str, page_num: int, v: Optional[int] = None, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc or not os.path.exists(doc.current_path):
        raise HTTPException(status_code=404, detail="Document not found on disk.")

    step = 0
    if "_step_" in os.path.basename(doc.current_path):
        try:
            step = int(os.path.basename(doc.current_path).split("_step_")[1].split(".")[0])
        except Exception:
            step = 0
    if v is not None:
        step = v

    preview_file = RENDER_DIR / f"{doc_id}_step_{step}_p_{page_num}_150dpi.png"
    headers = {
        "Cache-Control": "no-cache, no-store, must-revalidate, max-age=0",
        "Pragma": "no-cache",
        "Expires": "0",
    }
    if preview_file.exists():
        return FileResponse(str(preview_file), media_type="image/png", headers=headers)

    # Generate on demand
    import fitz
    d = fitz.open(doc.current_path)
    if not (1 <= page_num <= len(d)):
        d.close()
        raise HTTPException(status_code=404, detail=f"Page {page_num} out of bounds.")
    page = d[page_num - 1]
    pix = page.get_pixmap(dpi=150)
    pix.save(str(preview_file))
    d.close()

    return FileResponse(str(preview_file), media_type="image/png", headers=headers)

@router.delete("/{doc_id}")
def delete_document(doc_id: str, db: Session = Depends(get_db)):
    doc = db.query(Document).filter(Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    # Remove files
    if os.path.exists(doc.original_path):
        try:
            os.remove(doc.original_path)
        except OSError:
            pass

    db.delete(doc)
    db.commit()
    return {"status": "deleted", "document_id": doc_id}
