import fitz
from typing import List, Dict, Any

class PageManagerService:
    """Page Organizer and Operations: Reorder, Rotate, Delete, Insert, Duplicate."""

    @staticmethod
    def rotate_page(pdf_path: str, output_path: str, page_number: int, degrees: int) -> Dict[str, Any]:
        doc = fitz.open(pdf_path)
        page_idx = page_number - 1
        page = doc[page_idx]
        current_rot = page.rotation
        new_rot = (current_rot + degrees) % 360
        page.set_rotation(new_rot)
        doc.save(output_path, garbage=3, deflate=True)
        doc.close()
        return {"status": "success", "page_number": page_number, "new_rotation": new_rot}

    @staticmethod
    def reorder_pages(pdf_path: str, output_path: str, new_order: List[int]) -> Dict[str, Any]:
        doc = fitz.open(pdf_path)
        # new_order is 1-indexed (e.g., [2, 1, 3]) -> convert to 0-indexed [1, 0, 2]
        indices = [p - 1 for p in new_order if 1 <= p <= len(doc)]
        doc.select(indices)
        doc.save(output_path, garbage=3, deflate=True)
        doc.close()
        return {"status": "success", "new_page_count": len(indices)}

    @staticmethod
    def delete_pages(pdf_path: str, output_path: str, page_numbers: List[int]) -> Dict[str, Any]:
        doc = fitz.open(pdf_path)
        # Delete from highest to lowest index to prevent index shifts
        sorted_indices = sorted([p - 1 for p in page_numbers if 1 <= p <= len(doc)], reverse=True)
        for idx in sorted_indices:
            doc.delete_page(idx)
        doc.save(output_path, garbage=3, deflate=True)
        doc.close()
        return {"status": "success", "deleted_count": len(sorted_indices)}

    @staticmethod
    def insert_blank_page(pdf_path: str, output_path: str, after_page: int, width: float = 595.0, height: float = 842.0) -> Dict[str, Any]:
        doc = fitz.open(pdf_path)
        target_idx = min(len(doc), max(0, after_page))
        doc.new_page(target_idx, width=width, height=height)
        doc.save(output_path, garbage=3, deflate=True)
        doc.close()
        return {"status": "success", "inserted_at": target_idx + 1}

    @staticmethod
    def duplicate_page(pdf_path: str, output_path: str, page_number: int) -> Dict[str, Any]:
        doc = fitz.open(pdf_path)
        src_idx = page_number - 1
        doc.copy_page(src_idx, to=src_idx + 1)
        doc.save(output_path, garbage=3, deflate=True)
        new_count = len(doc)
        doc.close()
        return {"status": "success", "duplicated_page": page_number, "new_page_count": new_count}

    @staticmethod
    def merge_pdf(pdf_path: str, append_pdf_path: str, output_path: str) -> Dict[str, Any]:
        doc = fitz.open(pdf_path)
        other = fitz.open(append_pdf_path)
        added = len(other)
        doc.insert_pdf(other)
        other.close()
        doc.save(output_path, garbage=3, deflate=True)
        total = len(doc)
        doc.close()
        return {"status": "success", "added_pages": added, "new_page_count": total}
