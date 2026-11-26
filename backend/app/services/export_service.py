import os
import shutil
import fitz
import pikepdf
from typing import Dict, Any, Optional
from backend.app.core.config import EXPORT_DIR
from backend.app.core.schemas import ExportRequest

class ExportService:
    """PDF Export, Optimization, Compression, and Integrity Verification."""

    @staticmethod
    def export(pdf_path: str, export_req: ExportRequest, base_filename: str) -> Dict[str, Any]:
        doc = fitz.open(pdf_path)
        total_pages = len(doc)

        out_name = f"export_{os.path.splitext(base_filename)[0]}"

        # 1. Format: Images (PNG/JPG)
        if export_req.format in ["png", "jpg"]:
            image_paths = []
            for idx in range(total_pages):
                page = doc[idx]
                pix = page.get_pixmap(dpi=export_req.dpi)
                img_path = str(EXPORT_DIR / f"{out_name}_page_{idx + 1}.{export_req.format}")
                pix.save(img_path)
                image_paths.append(img_path)
            doc.close()
            return {
                "format": export_req.format,
                "file_path": image_paths[0] if image_paths else "",
                "all_files": image_paths,
                "total_pages": total_pages,
            }

        # 2. Format: PDF
        out_pdf_path = str(EXPORT_DIR / f"{out_name}.pdf")

        # Flatten forms if requested
        if export_req.flatten_forms:
            for page in doc:
                for widget in page.widgets():
                    widget.update()

        # Encryption / Password
        encryption_opts = {}
        if export_req.password:
            encryption_opts = {
                "user_pw": export_req.password,
                "owner_pw": export_req.password + "_admin",
                "permissions": fitz.PDF_PERM_ACCESSIBILITY | fitz.PDF_PERM_PRINT,
            }

        # Save with full optimization & garbage collection
        doc.save(
            out_pdf_path,
            garbage=4 if export_req.optimize else 1,
            deflate=export_req.optimize,
            clean=export_req.optimize,
            **encryption_opts
        )
        doc.close()

        # 3. Low-level QPDF/pikepdf optimization if requested
        if export_req.optimize and not export_req.password:
            try:
                temp_opt = out_pdf_path + ".opt"
                with pikepdf.open(out_pdf_path) as p_pdf:
                    p_pdf.save(temp_opt, linearize=True)
                if os.path.exists(temp_opt):
                    shutil.move(temp_opt, out_pdf_path)
            except Exception as e:
                print(f"[Export] pikepdf linearize notice: {e}")

        # 4. Mandatory Export Quality Verification Checks
        verify_doc = fitz.open(out_pdf_path)
        verified_pages = len(verify_doc)
        can_extract_text = False
        for p in verify_doc:
            if len(p.get_text().strip()) > 0:
                can_extract_text = True
                break
        verify_doc.close()

        out_size = os.path.getsize(out_pdf_path)

        return {
            "format": "pdf",
            "file_path": out_pdf_path,
            "filename": os.path.basename(out_pdf_path),
            "file_size": out_size,
            "verified_pages": verified_pages,
            "text_extractable": can_extract_text,
            "integrity_passed": verified_pages == total_pages,
        }
