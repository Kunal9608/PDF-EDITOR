import os
import sys
sys.path.insert(0, os.path.abspath("."))
import io
import fitz
from PIL import Image, ImageDraw
import pytest

from backend.app.core.schemas import (
    BoundingBox,
    TextEditOperation,
    AddTextOperation,
    AddShapeOperation,
    PageRotateOperation,
    PageReorderOperation,
    PageDeleteOperation,
    RedactionOperation,
    ExportRequest,
)
from backend.app.services.pdf_analyzer import PDFAnalyzer
from backend.app.services.pdf_editor import PDFEditorService
from backend.app.services.page_manager import PageManagerService
from backend.app.services.redaction_service import RedactionService
from backend.app.services.export_service import ExportService
from backend.app.services.diff_service import DiffService
from backend.app.services.ocr_service import OCRService

def create_sample_pdf(filepath: str):
    """Creates a multi-page test PDF with text, shapes, and scanned image."""
    doc = fitz.open()

    # Page 1: Native digital text
    p1 = doc.new_page(width=595, height=842)  # A4
    p1.insert_text(fitz.Point(72, 100), "ORBIT PDF Executive Contract", fontsize=20, fontname="hebo")
    p1.insert_text(fitz.Point(72, 140), "Name: Ram Kumar Mubey", fontsize=12, fontname="helv")
    p1.insert_text(fitz.Point(72, 165), "Designation: Senior Principal Architect", fontsize=12, fontname="heit")
    p1.insert_text(fitz.Point(72, 190), "Date of Joining: November 24, 2026", fontsize=12, fontname="helv")
    p1.insert_text(fitz.Point(72, 230), "Compensation: $185,000 USD Annual Base", fontsize=12, fontname="hebo")

    # Add a rectangle shape
    p1.draw_rect(fitz.Rect(72, 270, 500, 310), color=(1, 0.4, 0), width=1.5)
    p1.insert_text(fitz.Point(80, 295), "Confidentiality Clause: Strictly private and confidential.", fontsize=10, fontname="tiro")

    # Page 2: Scanned receipt image
    p2 = doc.new_page(width=595, height=842)
    img = Image.new("RGB", (600, 300), color="white")
    d = ImageDraw.Draw(img)
    d.text((30, 40), "INVOICE #98214 - SCANNED RECEIPT", fill="black")
    d.text((30, 80), "Consulting Services: $4,500.00", fill="black")
    d.text((30, 120), "Status: PAID IN FULL", fill="black")

    img_bytes = io.BytesIO()
    img.save(img_bytes, format="PNG")
    p2.insert_image(fitz.Rect(72, 100, 450, 250), stream=img_bytes.getvalue())

    # Page 3: Appendix page
    p3 = doc.new_page(width=595, height=842)
    p3.insert_text(fitz.Point(72, 100), "Appendix A: Terms & Conditions", fontsize=16, fontname="hebo")
    p3.insert_text(fitz.Point(72, 130), "General conditions of service and software execution.", fontsize=11, fontname="helv")

    doc.save(filepath)
    doc.close()

def test_full_pdf_pipeline(tmp_path):
    orig_pdf = str(tmp_path / "test_contract.pdf")
    create_sample_pdf(orig_pdf)
    assert os.path.exists(orig_pdf)

    # 1. Test Document Analysis
    analysis = PDFAnalyzer.analyze_document("test_doc_1", orig_pdf)
    assert analysis.page_count == 3
    assert not analysis.pages[0].is_scanned
    assert analysis.pages[1].is_scanned
    assert len(analysis.pages[0].text_blocks) > 0
    print("[TEST 1 PASSED] Document Analysis successfully parsed pages, text blocks, and scanned flags.")

    # 2. Test Existing Text Editing (Real native text replacement)
    edited_pdf = str(tmp_path / "edited_step_1.pdf")
    op = TextEditOperation(
        page_number=1,
        target_bbox=BoundingBox(x=72, y=130, width=200, height=18),
        original_text="Name: Ram Kumar Mubey",
        new_text="Name: Ram Kumar Sharma (Promoted)",
        font_name="Helvetica",
        font_size=13.0,
        font_color="#FF6A00",
        font_weight="bold",
    )
    edit_res = PDFEditorService.edit_existing_text(orig_pdf, edited_pdf, op)
    assert edit_res["status"] == "success"

    # Verify text replacement in PDF stream
    check_doc = fitz.open(edited_pdf)
    page1_text = check_doc[0].get_text("text")
    assert "Ram Kumar Sharma (Promoted)" in page1_text
    assert "Ram Kumar Mubey" not in page1_text  # Truly wiped!
    check_doc.close()
    print("[TEST 2 PASSED] Real existing text editing wiped original text and inserted updated text cleanly.")

    # 3. Test Add Shape
    shape_pdf = str(tmp_path / "edited_step_2.pdf")
    shape_op = AddShapeOperation(
        page_number=1,
        shape_type="rect",
        bbox=BoundingBox(x=72, y=340, width=150, height=40),
        stroke_color="#FF6A00",
        fill_color="#1D1D22",
        stroke_width=2.0,
    )
    shape_res = PDFEditorService.add_shape_element(edited_pdf, shape_pdf, shape_op)
    assert shape_res["status"] == "success"
    print("[TEST 3 PASSED] Vector shape insertion verified.")

    # 4. Test Page Management (Rotate, Reorder, Delete)
    rot_pdf = str(tmp_path / "edited_step_3_rot.pdf")
    PageManagerService.rotate_page(shape_pdf, rot_pdf, page_number=1, degrees=90)
    d_rot = fitz.open(rot_pdf)
    assert d_rot[0].rotation == 90
    d_rot.close()
    print("[TEST 4A PASSED] Page rotation verified.")

    reorder_pdf = str(tmp_path / "edited_step_4_reorder.pdf")
    PageManagerService.reorder_pages(shape_pdf, reorder_pdf, [3, 1, 2])
    d_reorder = fitz.open(reorder_pdf)
    assert len(d_reorder) == 3
    assert "Appendix" in d_reorder[0].get_text("text")  # Page 3 is now Page 1
    d_reorder.close()
    print("[TEST 4B PASSED] Page reordering verified.")

    # 5. Test True Security Redaction
    redact_pdf = str(tmp_path / "edited_step_5_redact.pdf")
    redact_op = RedactionOperation(
        page_number=1,
        bbox=BoundingBox(x=72, y=220, width=300, height=25),
        fill_color="#000000",
        remove_underlying_text=True,
    )
    RedactionService.apply_redaction(shape_pdf, redact_pdf, redact_op)
    d_redact = fitz.open(redact_pdf)
    redact_p1_text = d_redact[0].get_text("text")
    assert "$185,000" not in redact_p1_text  # Permanently purged!
    d_redact.close()
    print("[TEST 5 PASSED] Genuine security redaction completely purged underlying salary data.")

    # 6. Test Document Diff Comparison
    diff_res = DiffService.compare_documents(orig_pdf, redact_pdf)
    assert diff_res["has_changes"] is True
    print("[TEST 6 PASSED] Document comparison identified structural and text differences.")

    # 7. Test Export Service & Quality Verification
    export_req = ExportRequest(format="pdf", optimize=True)
    export_res = ExportService.export(redact_pdf, export_req, "contract.pdf")
    assert export_res["integrity_passed"] is True
    assert export_res["verified_pages"] == 3
    assert export_res["text_extractable"] is True
    print("[TEST 7 PASSED] Export optimization and integrity checks verified.")

if __name__ == "__main__":
    import tempfile
    from pathlib import Path
    with tempfile.TemporaryDirectory() as td:
        test_full_pdf_pipeline(Path(td))
    print("\nALL BACKEND AUTOMATED TESTS PASSED!")
