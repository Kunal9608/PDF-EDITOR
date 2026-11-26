import os
import sys
import shutil
import fitz

sys.path.insert(0, os.path.abspath("."))

from backend.app.services.pdf_editor import PDFEditorService
from backend.app.core.schemas import TextEditOperation, BoundingBox
from backend.app.core.config import RENDER_DIR, UPLOAD_DIR
from backend.app.core.database import SessionLocal
from backend.app.core.models import Document, EditTransaction

def main():
    root_pdf = "RAM KUMAR MUBEY.pdf"
    backup_pdf = "RAM KUMAR MUBEY.pdf.bak"

    if not os.path.exists(root_pdf):
        print(f"Error: {root_pdf} not found.")
        return

    # 1. Create backup if not already present
    if not os.path.exists(backup_pdf):
        shutil.copyfile(root_pdf, backup_pdf)
        print(f"Backup created: {backup_pdf}")

    # 2. Iterate over all pages and edit text using PDFEditorService
    doc = fitz.open(root_pdf)
    total_pages = len(doc)
    doc.close()

    current_in = root_pdf
    for page_idx in range(total_pages):
        page_num = page_idx + 1
        d_doc = fitz.open(current_in)
        page = d_doc[page_idx]
        d = page.get_text("dict")
        target = None
        for b in d.get("blocks", []):
            for l in b.get("lines", []):
                for s in l.get("spans", []):
                    if "MUBEY" in s.get("text", ""):
                        target = s
                        break
        d_doc.close()

        if target:
            bbox = BoundingBox(
                x=target["bbox"][0],
                y=target["bbox"][1],
                width=target["bbox"][2] - target["bbox"][0],
                height=target["bbox"][3] - target["bbox"][1],
            )
            op = TextEditOperation(
                page_number=page_num,
                target_bbox=bbox,
                original_text=target["text"],
                new_text="Mr. KUNAL",
                font_name=target.get("font", "Arial,Bold"),
                font_size=target.get("size", 8.43),
                font_color="#000000",
                font_weight="bold",
                font_style="normal",
                alignment="left",
            )
            step_out = f"step_kunal_{page_num}.pdf"
            PDFEditorService.edit_existing_text(current_in, step_out, op)
            if current_in != root_pdf and os.path.exists(current_in):
                os.remove(current_in)
            current_in = step_out
            print(f"Page {page_num}: '{target['text']}' -> 'Mr. KUNAL' (Successfully Wiped & Re-inserted)")

    shutil.move(current_in, root_pdf)
    print(f"\n[OK] Updated {root_pdf} successfully across all pages!")

    # 3. Synchronize database documents
    db = SessionLocal()
    matched_docs = db.query(Document).filter(Document.filename.like("%RAM KUMAR MUBEY%")).all()
    for d_entry in matched_docs:
        print(f"Syncing DB Document {d_entry.id} ({d_entry.current_path})...")
        shutil.copyfile(root_pdf, d_entry.current_path)
    db.close()

    # 4. Clear render cache so fresh previews are generated immediately
    for f in os.listdir(RENDER_DIR):
        if f.endswith(".png"):
            try:
                os.remove(os.path.join(RENDER_DIR, f))
            except Exception:
                pass
    print("Render cache purged. New previews will generate with 'Mr. KUNAL'.")

if __name__ == "__main__":
    main()
