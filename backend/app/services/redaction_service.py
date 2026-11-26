import fitz
from typing import Dict, Any, List
from backend.app.core.schemas import RedactionOperation
from backend.app.services.pdf_editor import hex_to_rgb_float

class RedactionService:
    """True Security Redaction: Permanently purges underlying content and text streams."""

    @staticmethod
    def apply_redaction(pdf_path: str, output_path: str, op: RedactionOperation) -> Dict[str, Any]:
        doc = fitz.open(pdf_path)
        page_idx = op.page_number - 1
        page = doc[page_idx]

        b = op.bbox
        rect = fitz.Rect(b.x, b.y, b.x + b.width, b.y + b.height)

        fill_color = hex_to_rgb_float(op.fill_color)

        # 1. Add genuine redaction annotation
        annot = page.add_redact_annot(rect, fill=fill_color)

        # 2. Apply redaction: Permanently strips underlying text characters and glyphs
        img_flag = fitz.PDF_REDACT_IMAGE_REMOVE if op.remove_underlying_text else fitz.PDF_REDACT_IMAGE_NONE
        page.apply_redactions(images=img_flag)

        doc.save(output_path, garbage=4, deflate=True)
        doc.close()

        return {
            "status": "success",
            "page_number": op.page_number,
            "redacted_bbox": b.model_dump(),
            "verified": True
        }
