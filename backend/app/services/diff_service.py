import fitz
import difflib
import numpy as np
from PIL import Image
import cv2
import io
from typing import Dict, Any, List

class DiffService:
    """Document Comparison: Text diff, page additions/removals, and visual side-by-side."""

    @staticmethod
    def compare_documents(original_path: str, edited_path: str) -> Dict[str, Any]:
        doc_orig = fitz.open(original_path)
        doc_edit = fitz.open(edited_path)

        orig_pages = len(doc_orig)
        edit_pages = len(doc_edit)

        page_diffs = []
        max_pages = max(orig_pages, edit_pages)

        for p_idx in range(max_pages):
            has_orig = p_idx < orig_pages
            has_edit = p_idx < edit_pages

            orig_text = doc_orig[p_idx].get_text("text").splitlines() if has_orig else []
            edit_text = doc_edit[p_idx].get_text("text").splitlines() if has_edit else []

            # Text difference
            matcher = difflib.unified_diff(orig_text, edit_text, lineterm="")
            diff_lines = list(matcher)

            added_lines = [l[1:] for l in diff_lines if l.startswith("+") and not l.startswith("+++")]
            removed_lines = [l[1:] for l in diff_lines if l.startswith("-") and not l.startswith("---")]

            # Visual difference percentage
            visual_change_pct = 0.0
            if has_orig and has_edit:
                pix_o = doc_orig[p_idx].get_pixmap(dpi=72)
                pix_e = doc_edit[p_idx].get_pixmap(dpi=72)

                img_o = np.array(Image.open(io.BytesIO(pix_o.tobytes("png"))).convert("L"))
                img_e = np.array(Image.open(io.BytesIO(pix_e.tobytes("png"))).convert("L"))

                # Ensure matching shapes
                if img_o.shape == img_e.shape:
                    diff_matrix = cv2.absdiff(img_o, img_e)
                    changed_pixels = np.count_nonzero(diff_matrix > 20)
                    total_pixels = img_o.size
                    visual_change_pct = round((changed_pixels / total_pixels) * 100, 2)

            page_diffs.append({
                "page_number": p_idx + 1,
                "has_original": has_orig,
                "has_edited": has_edit,
                "added_lines_count": len(added_lines),
                "removed_lines_count": len(removed_lines),
                "visual_change_percent": visual_change_pct,
                "sample_changes": diff_lines[:10],
            })

        doc_orig.close()
        doc_edit.close()

        return {
            "original_pages": orig_pages,
            "edited_pages": edit_pages,
            "page_diffs": page_diffs,
            "has_changes": any(d["added_lines_count"] > 0 or d["removed_lines_count"] > 0 or d["visual_change_percent"] > 0 for d in page_diffs),
        }
