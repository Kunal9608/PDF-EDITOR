import os
import io
import json
import base64
import zipfile
import tempfile
from typing import Optional, List
from fastapi import APIRouter, UploadFile, File, Form, HTTPException
from fastapi.responses import Response
import fitz
import cv2
import numpy as np
import qrcode
import pikepdf
from PIL import Image, ImageDraw, ImageFont, ImageOps

from backend.app.core.schemas import (
    TextEditOperation,
    AddTextOperation,
    AddShapeOperation,
    AddImageOperation,
    RemoveImageOperation,
    AddAnnotationOperation,
    RemoveAnnotationOperation,
    AddInkOperation,
    AddWatermarkOperation,
    DeleteElementOperation,
    RedactionOperation,
)
from backend.app.services.pdf_analyzer import PDFAnalyzer
from backend.app.services.pdf_editor import PDFEditorService, hex_to_rgb_float
from backend.app.services.page_manager import PageManagerService
from backend.app.services.redaction_service import RedactionService
from backend.app.services.ocr_service import OCRService
from backend.app.services.diff_service import DiffService

router = APIRouter(prefix="/stateless", tags=["Stateless Privacy Engine"])


def _render_page_data_url(pdf_path: str, page_number: int, dpi: int = 150) -> str:
    doc = fitz.open(pdf_path)
    page = doc[page_number - 1]
    pix = page.get_pixmap(dpi=dpi)
    b64 = base64.b64encode(pix.tobytes("jpeg")).decode("ascii")
    doc.close()
    return f"data:image/jpeg;base64,{b64}"


def _read_b64(path: str) -> str:
    with open(path, "rb") as f:
        return base64.b64encode(f.read()).decode("ascii")


@router.get("/sample")
def get_sample_pdf():
    """Generates a 3-page sample PDF in memory without persisting anything to server disk."""
    with tempfile.TemporaryDirectory() as tmp:
        pdf_path = os.path.join(tmp, "RAM_KUMAR_MUBEY.pdf")
        doc = fitz.open()

        p1 = doc.new_page(width=595, height=842)
        p1.insert_text(fitz.Point(72, 100), "ORBIT PDF Executive Contract", fontsize=20, fontname="hebo")
        p1.insert_text(fitz.Point(72, 140), "Name: Ram Kumar Mubey", fontsize=13, fontname="helv")
        p1.insert_text(fitz.Point(72, 168), "Designation: Senior Principal Architect", fontsize=12, fontname="heit")
        p1.insert_text(fitz.Point(72, 195), "Date of Joining: November 24, 2026", fontsize=12, fontname="helv")
        p1.insert_text(fitz.Point(72, 235), "Compensation: $185,000 USD Annual Base", fontsize=12, fontname="hebo")
        p1.draw_rect(fitz.Rect(72, 270, 500, 310), color=(1, 0.4, 0), width=1.5)
        p1.insert_text(fitz.Point(80, 295), "Confidentiality Clause: Strictly private and confidential document.", fontsize=10, fontname="tiro")

        p2 = doc.new_page(width=595, height=842)
        img = Image.new("RGB", (650, 300), color="white")
        d = ImageDraw.Draw(img)
        d.text((30, 40), "INVOICE #98214 - SCANNED RECEIPT", fill="black")
        d.text((30, 80), "Consulting Services: $4,500.00", fill="black")
        d.text((30, 120), "Status: PAID IN FULL", fill="black")
        img_bytes = io.BytesIO()
        img.save(img_bytes, format="PNG")
        p2.insert_image(fitz.Rect(72, 100, 480, 250), stream=img_bytes.getvalue())

        p3 = doc.new_page(width=595, height=842)
        p3.insert_text(fitz.Point(72, 100), "Appendix A: Terms & Conditions", fontsize=16, fontname="hebo")
        p3.insert_text(fitz.Point(72, 130), "General conditions of service and software execution.", fontsize=11, fontname="helv")

        doc.save(pdf_path)
        doc.close()

        analysis = PDFAnalyzer.analyze_document("local", pdf_path, inline_previews=True)
        return {
            "filename": "RAM KUMAR MUBEY.pdf",
            "pdf_base64": _read_b64(pdf_path),
            "analysis": analysis.model_dump(),
        }


@router.post("/image-to-pdf")
async def stateless_image_to_pdf(files: List[UploadFile] = File(...)):
    """Converts one or more uploaded images (JPG, JPEG, PNG, WEBP, BMP) into a PDF without auto-running OCR."""
    if not files:
        raise HTTPException(status_code=400, detail="No image files provided.")
    with tempfile.TemporaryDirectory() as tmp:
        doc = fitz.open()
        first_name = files[0].filename or "image.png"
        base_name = os.path.splitext(first_name)[0] or "converted_image"
        pdf_filename = f"{base_name}.pdf"
        out_path = os.path.join(tmp, pdf_filename)

        for up in files:
            raw = await up.read()
            try:
                pil = Image.open(io.BytesIO(raw))
                pil = ImageOps.exif_transpose(pil)
                if pil.mode in ("RGBA", "LA", "P"):
                    bg = Image.new("RGB", pil.size, (255, 255, 255))
                    rgba = pil.convert("RGBA")
                    bg.paste(rgba, mask=rgba.split()[3])
                    pil = bg
                else:
                    pil = pil.convert("RGB")
            except Exception as e:
                doc.close()
                raise HTTPException(status_code=400, detail=f"Invalid image file: {e}")

            iw, ih = pil.size
            if iw >= ih:
                pw = 595.0
                ph = round(595.0 * (ih / max(1, iw)), 2)
            else:
                pw = 595.0
                ph = round(595.0 * (ih / max(1, iw)), 2)

            buf = io.BytesIO()
            pil.save(buf, format="JPEG", quality=94)
            page = doc.new_page(width=pw, height=ph)
            page.insert_image(fitz.Rect(0, 0, pw, ph), stream=buf.getvalue())

        doc.save(out_path, garbage=3, deflate=True)
        doc.close()
        analysis = PDFAnalyzer.analyze_document("local", out_path, inline_previews=True)
        return {
            "filename": pdf_filename,
            "pdf_base64": _read_b64(out_path),
            "analysis": analysis.model_dump(),
        }


@router.post("/analyze")
async def stateless_analyze(file: UploadFile = File(...)):
    """Statelessly analyzes a PDF uploaded from browser IndexedDB without storing on server."""
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "input.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        analysis = PDFAnalyzer.analyze_document("local", in_path, inline_previews=True)
        data = analysis.model_dump()
        data["filename"] = file.filename or "document.pdf"
        return data


@router.post("/ocr")
async def stateless_ocr(file: UploadFile = File(...), page_number: int = Form(1), lang: str = Form("en")):
    """Runs NVIDIA nemotron-3.5-parse OCR (with local fallback) statelessly."""
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "input.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        blocks = OCRService.process_scanned_page(in_path, page_number, lang=lang, dpi=300, doc_id=None)
        return {
            "page_number": page_number,
            "blocks_detected": len(blocks),
            "text_blocks": [b.model_dump() for b in blocks],
        }


@router.post("/ocr-all")
async def stateless_ocr_all(file: UploadFile = File(...), lang: str = Form("en")):
    """Batch runs NVIDIA Neural OCR on all pages lacking native text."""
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "input.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        doc = fitz.open(in_path)
        total = len(doc)
        scanned_pages = [i + 1 for i in range(total) if len(doc[i].get_text("text").strip()) < 30]
        doc.close()

        results = {}
        for pno in scanned_pages:
            blocks = OCRService.process_scanned_page(in_path, pno, lang=lang, dpi=220, doc_id=None)
            results[str(pno)] = [b.model_dump() for b in blocks]
        return {"scanned_pages": scanned_pages, "pages": results}


@router.post("/edit-text")
async def stateless_edit_text(file: UploadFile = File(...), payload: str = Form(...)):
    op = TextEditOperation(**json.loads(payload))
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        res = PDFEditorService.edit_existing_text(in_path, out_path, op)
        return {
            **res,
            "pdf_base64": _read_b64(out_path),
            "preview_data_url": _render_page_data_url(out_path, op.page_number),
        }


@router.post("/add-text")
async def stateless_add_text(file: UploadFile = File(...), payload: str = Form(...)):
    op = AddTextOperation(**json.loads(payload))
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        res = PDFEditorService.add_text_element(in_path, out_path, op)
        return {
            **res,
            "pdf_base64": _read_b64(out_path),
            "preview_data_url": _render_page_data_url(out_path, op.page_number),
        }


@router.post("/add-shape")
async def stateless_add_shape(file: UploadFile = File(...), payload: str = Form(...)):
    op = AddShapeOperation(**json.loads(payload))
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        res = PDFEditorService.add_shape_element(in_path, out_path, op)
        return {
            **res,
            "pdf_base64": _read_b64(out_path),
            "preview_data_url": _render_page_data_url(out_path, op.page_number),
        }


@router.post("/add-image")
async def stateless_add_image(file: UploadFile = File(...), payload: str = Form(...)):
    op = AddImageOperation(**json.loads(payload))
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        res = PDFEditorService.add_image_element(in_path, out_path, op)
        return {
            **res,
            "pdf_base64": _read_b64(out_path),
            "preview_data_url": _render_page_data_url(out_path, op.page_number),
        }


@router.post("/remove-image")
async def stateless_remove_image(file: UploadFile = File(...), payload: str = Form(...)):
    op = RemoveImageOperation(**json.loads(payload))
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        res = PDFEditorService.remove_image_element(in_path, out_path, op)
        return {
            **res,
            "pdf_base64": _read_b64(out_path),
            "preview_data_url": _render_page_data_url(out_path, op.page_number),
        }


@router.post("/annotate")
async def stateless_annotate(file: UploadFile = File(...), payload: str = Form(...)):
    op = AddAnnotationOperation(**json.loads(payload))
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        res = PDFEditorService.add_annotation_element(in_path, out_path, op)
        return {
            **res,
            "pdf_base64": _read_b64(out_path),
            "preview_data_url": _render_page_data_url(out_path, op.page_number),
        }


@router.post("/remove-annotation")
async def stateless_remove_annotation(file: UploadFile = File(...), payload: str = Form(...)):
    op = RemoveAnnotationOperation(**json.loads(payload))
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        res = PDFEditorService.remove_annotation_element(in_path, out_path, op)
        return {
            **res,
            "pdf_base64": _read_b64(out_path),
            "preview_data_url": _render_page_data_url(out_path, op.page_number),
        }


@router.post("/draw-ink")
async def stateless_draw_ink(file: UploadFile = File(...), payload: str = Form(...)):
    op = AddInkOperation(**json.loads(payload))
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        res = PDFEditorService.add_ink_element(in_path, out_path, op)
        return {
            **res,
            "pdf_base64": _read_b64(out_path),
            "preview_data_url": _render_page_data_url(out_path, op.page_number),
        }


@router.post("/delete-element")
async def stateless_delete_element(file: UploadFile = File(...), payload: str = Form(...)):
    op = DeleteElementOperation(**json.loads(payload))
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        res = PDFEditorService.delete_element(in_path, out_path, op)
        return {
            **res,
            "pdf_base64": _read_b64(out_path),
            "preview_data_url": _render_page_data_url(out_path, op.page_number),
        }


@router.post("/redact")
async def stateless_redact(file: UploadFile = File(...), payload: str = Form(...)):
    op = RedactionOperation(**json.loads(payload))
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        res = RedactionService.apply_permanent_redaction(in_path, out_path, op)
        return {
            **res,
            "pdf_base64": _read_b64(out_path),
            "preview_data_url": _render_page_data_url(out_path, op.page_number),
        }


@router.post("/commit-batch")
async def stateless_commit_batch(file: UploadFile = File(...), operations: str = Form(...)):
    """Applies queued frontend edits in a single fast pass and returns updated PDF + analysis."""
    ops = json.loads(operations)
    with tempfile.TemporaryDirectory() as tmp:
        curr_path = os.path.join(tmp, "step_0.pdf")
        with open(curr_path, "wb") as f:
            f.write(await file.read())

        for idx, item in enumerate(ops):
            op_type = item.get("type")
            payload = item.get("payload") or {}
            next_path = os.path.join(tmp, f"step_{idx + 1}.pdf")
            if op_type == "edit-text":
                PDFEditorService.edit_existing_text(curr_path, next_path, TextEditOperation(**payload))
            elif op_type == "add-text":
                PDFEditorService.add_text_element(curr_path, next_path, AddTextOperation(**payload))
            elif op_type == "delete-element":
                PDFEditorService.delete_element(curr_path, next_path, DeleteElementOperation(**payload))
            elif op_type == "add-image":
                PDFEditorService.add_image_element(curr_path, next_path, AddImageOperation(**payload))
            elif op_type == "add-shape":
                PDFEditorService.add_shape_element(curr_path, next_path, AddShapeOperation(**payload))
            elif op_type == "annotate":
                PDFEditorService.add_annotation_element(curr_path, next_path, AddAnnotationOperation(**payload))
            elif op_type == "draw-ink":
                PDFEditorService.add_ink_element(curr_path, next_path, AddInkOperation(**payload))
            elif op_type == "watermark":
                PDFEditorService.add_watermark_all_pages(curr_path, next_path, AddWatermarkOperation(**payload))
            elif op_type == "remove-image":
                PDFEditorService.remove_image_element(curr_path, next_path, RemoveImageOperation(**payload))
            elif op_type == "remove-annotation":
                PDFEditorService.remove_annotation_element(curr_path, next_path, RemoveAnnotationOperation(**payload))
            else:
                continue
            curr_path = next_path

        analysis = PDFAnalyzer.analyze_document("local", curr_path, inline_previews=True)
        return {"pdf_base64": _read_b64(curr_path), "analysis": analysis.model_dump()}


@router.post("/watermark")
async def stateless_watermark(file: UploadFile = File(...), payload: str = Form(...)):
    op = AddWatermarkOperation(**json.loads(payload))
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        PDFEditorService.add_watermark_all_pages(in_path, out_path, op)
        analysis = PDFAnalyzer.analyze_document("local", out_path, inline_previews=True)
        return {"pdf_base64": _read_b64(out_path), "analysis": analysis.model_dump()}


@router.post("/page-numbers")
async def stateless_page_numbers(
    file: UploadFile = File(...),
    position: str = Form("bottom-center"),
    format_str: str = Form("Page {n} of {total}"),
    color: str = Form("#475569"),
):
    """Stamps crisp page numbers across all pages."""
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        doc = fitz.open(in_path)
        total = len(doc)
        rgb = hex_to_rgb_float(color)
        for idx, page in enumerate(doc):
            w, h = page.rect.width, page.rect.height
            label = format_str.replace("{n}", str(idx + 1)).replace("{total}", str(total))
            y = 28 if "top" in position else h - 22
            if "left" in position:
                x = 36
            elif "right" in position:
                x = w - 110
            else:
                x = (w / 2) - (len(label) * 2.8)
            page.insert_text(fitz.Point(x, y), label, fontsize=10, fontname="helv", color=rgb)
        doc.save(out_path, garbage=3, deflate=True)
        doc.close()
        analysis = PDFAnalyzer.analyze_document("local", out_path, inline_previews=True)
        return {"pdf_base64": _read_b64(out_path), "analysis": analysis.model_dump()}


@router.post("/header-footer")
async def stateless_header_footer(
    file: UploadFile = File(...),
    header_text: str = Form(""),
    footer_text: str = Form(""),
    color: str = Form("#475569"),
):
    """Adds customizable header and/or footer across every page."""
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        doc = fitz.open(in_path)
        rgb = hex_to_rgb_float(color)
        for page in doc:
            w, h = page.rect.width, page.rect.height
            if header_text.strip():
                page.insert_text(fitz.Point(36, 26), header_text.strip(), fontsize=9.5, fontname="helv", color=rgb)
            if footer_text.strip():
                page.insert_text(fitz.Point(36, h - 20), footer_text.strip(), fontsize=9.5, fontname="helv", color=rgb)
        doc.save(out_path, garbage=3, deflate=True)
        doc.close()
        analysis = PDFAnalyzer.analyze_document("local", out_path, inline_previews=True)
        return {"pdf_base64": _read_b64(out_path), "analysis": analysis.model_dump()}


@router.post("/clean-scan")
async def stateless_clean_scan(file: UploadFile = File(...), page_number: int = Form(1)):
    """CamScanner-grade OpenCV Document Enhancer: removes shadows, whitens paper, sharpens ink."""
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())

        doc = fitz.open(in_path)
        page = doc[page_number - 1]
        pix = page.get_pixmap(dpi=200)
        arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)[:, :, :3]

        # Morphological shadow normalization per channel
        rgb_planes = cv2.split(arr)
        result_planes = []
        kernel = np.ones((15, 15), np.uint8)
        for plane in rgb_planes:
            dilated = cv2.dilate(plane, kernel)
            bg = cv2.medianBlur(dilated, 21)
            diff = 255 - cv2.absdiff(plane, bg)
            norm = cv2.normalize(diff, None, alpha=0, beta=255, norm_type=cv2.NORM_MINMAX, dtype=cv2.CV_8UC1)
            result_planes.append(norm)
        cleaned = cv2.merge(result_planes)

        # Gentle contrast & unsharp mask
        blur_img = cv2.GaussianBlur(cleaned, (0, 0), 1.2)
        sharpened = cv2.addWeighted(cleaned, 1.35, blur_img, -0.35, 0)

        pil_clean = Image.fromarray(sharpened)
        buf = io.BytesIO()
        pil_clean.save(buf, format="JPEG", quality=92)

        rect = page.rect
        page.clean_contents()
        page.insert_image(rect, stream=buf.getvalue())
        doc.save(out_path, garbage=3, deflate=True)
        doc.close()

        return {
            "pdf_base64": _read_b64(out_path),
            "preview_data_url": _render_page_data_url(out_path, page_number),
        }


@router.post("/qr")
async def generate_qr_png(text: str = Form(...), fill_color: str = Form("#0F172A")):
    """Generates a crisp QR code PNG base64 string for dragging onto PDF."""
    qr = qrcode.QRCode(version=1, box_size=10, border=2)
    qr.add_data(text)
    qr.make(fit=True)
    img = qr.make_image(fill_color=fill_color, back_color="white").convert("RGBA")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return {"image_base64": f"data:image/png;base64,{b64}"}


@router.post("/stamp")
async def generate_stamp_png(label: str = Form("APPROVED"), color: str = Form("#16A34A")):
    """Generates a crisp transparent PNG rubber stamp."""
    w, h = 420, 140
    img = Image.new("RGBA", (w, h), (255, 255, 255, 0))
    draw = ImageDraw.Draw(img)
    rgb = tuple(int(color.lstrip("#")[i:i+2], 16) for i in (0, 2, 4))
    col = (*rgb, 235)
    fill_tint = (*rgb, 24)
    draw.rounded_rectangle([8, 8, w - 8, h - 8], radius=20, fill=fill_tint, outline=col, width=8)
    draw.rounded_rectangle([18, 18, w - 18, h - 18], radius=14, outline=col, width=2)

    try:
        font = ImageFont.truetype("arialbd.ttf", 48)
    except Exception:
        font = ImageFont.load_default()

    txt = label.upper()[:18]
    bbox = draw.textbbox((0, 0), txt, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    draw.text(((w - tw) / 2, (h - th) / 2 - 6), txt, fill=col, font=font)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return {"image_base64": f"data:image/png;base64,{b64}"}


@router.post("/type-signature")
async def generate_typed_signature(name: str = Form(...), color: str = Form("#0F172A"), style: str = Form("cursive")):
    """Generates a realistic transparent cursive/script signature PNG from typed text."""
    w, h = 520, 160
    img = Image.new("RGBA", (w, h), (255, 255, 255, 0))
    draw = ImageDraw.Draw(img)
    rgb = tuple(int(color.lstrip("#")[i:i+2], 16) for i in (0, 2, 4))

    font_candidates = (
        ["segoesc.ttf", "scriptbl.ttf", "timesi.ttf", "ariali.ttf"]
        if style == "cursive"
        else ["georgiai.ttf", "timesi.ttf", "ariali.ttf"]
    )
    font = None
    for fc in font_candidates:
        try:
            font = ImageFont.truetype(fc, 64)
            break
        except Exception:
            continue
    if font is None:
        font = ImageFont.load_default()

    bbox = draw.textbbox((0, 0), name, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    x = max(12, (w - tw) / 2)
    y = max(12, (h - th) / 2 - 8)
    draw.text((x, y), name, fill=(*rgb, 245), font=font)
    # Subtle signature underline flourish
    draw.line([(x, y + th + 6), (x + tw, y + th + 2)], fill=(*rgb, 180), width=3)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return {"image_base64": f"data:image/png;base64,{b64}"}


@router.post("/pages/rotate")
async def stateless_rotate_page(file: UploadFile = File(...), page_number: int = Form(1), degrees: int = Form(90)):
    with tempfile.TemporaryDirectory() as tmp:
        in_path, out_path = os.path.join(tmp, "in.pdf"), os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        PageManagerService.rotate_page(in_path, out_path, page_number, degrees)
        analysis = PDFAnalyzer.analyze_document("local", out_path, inline_previews=True)
        return {"pdf_base64": _read_b64(out_path), "analysis": analysis.model_dump()}


@router.post("/pages/duplicate")
async def stateless_duplicate_page(file: UploadFile = File(...), page_number: int = Form(1)):
    with tempfile.TemporaryDirectory() as tmp:
        in_path, out_path = os.path.join(tmp, "in.pdf"), os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        PageManagerService.duplicate_page(in_path, out_path, page_number)
        analysis = PDFAnalyzer.analyze_document("local", out_path, inline_previews=True)
        return {"pdf_base64": _read_b64(out_path), "analysis": analysis.model_dump()}


@router.post("/pages/delete")
async def stateless_delete_page(file: UploadFile = File(...), page_numbers: str = Form(...)):
    nums = json.loads(page_numbers)
    with tempfile.TemporaryDirectory() as tmp:
        in_path, out_path = os.path.join(tmp, "in.pdf"), os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        PageManagerService.delete_pages(in_path, out_path, nums)
        analysis = PDFAnalyzer.analyze_document("local", out_path, inline_previews=True)
        return {"pdf_base64": _read_b64(out_path), "analysis": analysis.model_dump()}


@router.post("/pages/insert-blank")
async def stateless_insert_blank(file: UploadFile = File(...), after_page: int = Form(1)):
    with tempfile.TemporaryDirectory() as tmp:
        in_path, out_path = os.path.join(tmp, "in.pdf"), os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        PageManagerService.insert_blank_page(in_path, out_path, after_page)
        analysis = PDFAnalyzer.analyze_document("local", out_path, inline_previews=True)
        return {"pdf_base64": _read_b64(out_path), "analysis": analysis.model_dump()}


@router.post("/pages/reorder")
async def stateless_reorder_pages(file: UploadFile = File(...), new_order: str = Form(...)):
    order = json.loads(new_order)
    with tempfile.TemporaryDirectory() as tmp:
        in_path, out_path = os.path.join(tmp, "in.pdf"), os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        PageManagerService.reorder_pages(in_path, out_path, order)
        analysis = PDFAnalyzer.analyze_document("local", out_path, inline_previews=True)
        return {"pdf_base64": _read_b64(out_path), "analysis": analysis.model_dump()}


@router.post("/pages/merge")
async def stateless_merge_pdf(file: UploadFile = File(...), append_file: UploadFile = File(...)):
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        add_path = os.path.join(tmp, "add.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())
        with open(add_path, "wb") as f:
            f.write(await append_file.read())
        PageManagerService.merge_pdf(in_path, add_path, out_path)
        analysis = PDFAnalyzer.analyze_document("local", out_path, inline_previews=True)
        return {"pdf_base64": _read_b64(out_path), "analysis": analysis.model_dump()}


@router.post("/pages/split")
async def stateless_split_pdf(file: UploadFile = File(...), pages_spec: str = Form(...)):
    """Extracts specific pages (e.g. '1,3-5') and returns a clean downloadable PDF."""
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "split.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())

        src = fitz.open(in_path)
        total = len(src)
        selected: List[int] = []
        for part in pages_spec.split(","):
            part = part.strip()
            if "-" in part:
                a, b = part.split("-", 1)
                for p in range(int(a), int(b) + 1):
                    if 1 <= p <= total:
                        selected.append(p - 1)
            elif part.isdigit():
                p = int(part)
                if 1 <= p <= total:
                    selected.append(p - 1)
        if not selected:
            src.close()
            raise HTTPException(status_code=400, detail="Invalid page range.")

        out = fitz.open()
        for idx in selected:
            out.insert_pdf(src, from_page=idx, to_page=idx)
        out.save(out_path, garbage=3, deflate=True)
        out.close()
        src.close()

        with open(out_path, "rb") as f:
            pdf_bytes = f.read()
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": 'attachment; filename="extracted_pages.pdf"'},
        )


@router.post("/compress")
async def stateless_compress(file: UploadFile = File(...)):
    """Compresses PDF streams & objects cleanly using PyMuPDF + pikepdf."""
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        mid_path = os.path.join(tmp, "mid.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        raw = await file.read()
        orig_size = len(raw)
        with open(in_path, "wb") as f:
            f.write(raw)

        doc = fitz.open(in_path)
        doc.save(mid_path, garbage=4, deflate=True, clean=True)
        doc.close()

        with pikepdf.open(mid_path) as pk:
            pk.save(out_path, compress_streams=True, object_stream_mode=pikepdf.ObjectStreamMode.generate)

        comp_size = os.path.getsize(out_path)
        saved_pct = round(max(0.0, ((orig_size - comp_size) / max(1, orig_size)) * 100), 1)
        return {
            "pdf_base64": _read_b64(out_path),
            "original_size": orig_size,
            "compressed_size": comp_size,
            "saved_percent": saved_pct,
        }


@router.post("/export")
async def stateless_export(
    file: UploadFile = File(...),
    format: str = Form("pdf"),
    optimize: bool = Form(True),
    flatten_forms: bool = Form(False),
    password: Optional[str] = Form(None),
    dpi: int = Form(200),
):
    """Exports PDF, Password PDF, PNG/JPG ZIP archive, or Markdown text directly in memory."""
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "in.pdf")
        out_path = os.path.join(tmp, "out.pdf")
        with open(in_path, "wb") as f:
            f.write(await file.read())

        if format in ("txt", "md"):
            doc = fitz.open(in_path)
            parts = []
            for i, p in enumerate(doc):
                txt = p.get_text("text").strip()
                parts.append(f"## Page {i + 1}\n\n{txt}" if format == "md" else f"--- Page {i + 1} ---\n{txt}")
            doc.close()
            content = "\n\n".join(parts).encode("utf-8")
            ext = "md" if format == "md" else "txt"
            return Response(
                content=content,
                media_type="text/plain",
                headers={"Content-Disposition": f'attachment; filename="document.{ext}"'},
            )

        if format in ("png", "jpg"):
            doc = fitz.open(in_path)
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
                for i, p in enumerate(doc):
                    pix = p.get_pixmap(dpi=dpi)
                    img_bytes = pix.tobytes("png" if format == "png" else "jpeg")
                    zf.writestr(f"page_{i + 1}.{format}", img_bytes)
            doc.close()
            return Response(
                content=buf.getvalue(),
                media_type="application/zip",
                headers={"Content-Disposition": f'attachment; filename="orbit_pages_{format}.zip"'},
            )

        # PDF export
        doc = fitz.open(in_path)
        if flatten_forms:
            for p in doc:
                for w in p.widgets():
                    p.delete_widget(w)
        doc.save(out_path, garbage=4 if optimize else 0, deflate=optimize)
        doc.close()

        if password and password.strip():
            enc_path = os.path.join(tmp, "enc.pdf")
            with pikepdf.open(out_path) as pk:
                pk.save(
                    enc_path,
                    encryption=pikepdf.Encryption(owner=password.strip(), user=password.strip(), R=4),
                )
            out_path = enc_path

        with open(out_path, "rb") as f:
            pdf_bytes = f.read()
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": 'attachment; filename="orbit_edited.pdf"'},
        )


@router.post("/compare")
async def stateless_compare(original_file: UploadFile = File(...), current_file: UploadFile = File(...)):
    """Compares original PDF vs current edited PDF statelessly."""
    with tempfile.TemporaryDirectory() as tmp:
        p_orig = os.path.join(tmp, "orig.pdf")
        p_curr = os.path.join(tmp, "curr.pdf")
        with open(p_orig, "wb") as f:
            f.write(await original_file.read())
        with open(p_curr, "wb") as f:
            f.write(await current_file.read())
        return DiffService.compare_documents(p_orig, p_curr)
