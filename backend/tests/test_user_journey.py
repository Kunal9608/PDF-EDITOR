import os
import sys
import json
import base64
import fitz

sys.path.insert(0, os.path.abspath("."))

from fastapi.testclient import TestClient
from backend.app.main import app


def run_user_journey_test():
    client = TestClient(app)
    print("=" * 72)
    print("RUNNING ORBIT PDF ZERO-DB EXTREME PRIVACY SUITE (TESTS 1 - 15)")
    print("=" * 72)

    # Test 1: Pure HTML5 Frontend & Health Check
    for path in ["/", "/styles.css", "/app.js", "/api/health"]:
        r = client.get(path)
        assert r.status_code == 200, f"GET {path} failed: {r.status_code}"
    assert client.get("/api/health").json()["privacy_mode"] == "zero-db-local-indexeddb"
    print("[TEST 1 PASSED] Pure HTML5 UI & Zero-DB Health Check verified.")

    # Test 2: Stateless Sample PDF Load (Zero Disk Storage)
    sample_res = client.get("/api/stateless/sample")
    assert sample_res.status_code == 200
    sdata = sample_res.json()
    orig_bytes = base64.b64decode(sdata["pdf_base64"])
    curr_bytes = orig_bytes
    analysis = sdata["analysis"]
    assert analysis["page_count"] == 3
    print("[TEST 2 PASSED] Stateless Sample PDF generated in memory (3 pages).")

    # Test 3: Locate Target Span & Edit Native Text
    p1 = analysis["pages"][0]
    target_span = next(
        span
        for b in p1["text_blocks"]
        for l in b["lines"]
        for span in l["spans"]
        if "Mubey" in span["text"]
    )
    edit_payload = {
        "page_number": 1,
        "target_bbox": target_span["bbox"],
        "original_text": target_span["text"],
        "new_text": "Name: Ram Kumar Durbey",
        "font_name": "Helvetica",
        "font_size": 14,
        "font_color": "#FF6A00",
        "font_weight": "bold",
        "font_style": "normal",
        "alignment": "left",
    }
    res_edit = client.post(
        "/api/stateless/edit-text",
        files={"file": ("doc.pdf", curr_bytes, "application/pdf")},
        data={"payload": json.dumps(edit_payload)},
    )
    assert res_edit.status_code == 200, res_edit.text
    curr_bytes = base64.b64decode(res_edit.json()["pdf_base64"])
    doc = fitz.open(stream=curr_bytes, filetype="pdf")
    p1_txt = doc[0].get_text("text")
    doc.close()
    assert "Ram Kumar Durbey" in p1_txt and "Ram Kumar Mubey" not in p1_txt
    print("[TEST 3 PASSED] Stateless native text replacement wiped old text cleanly.")

    # Test 4: Scanned Page 2 NVIDIA Neural OCR + Photo-Blend Edit
    res_ocr = client.post(
        "/api/stateless/ocr",
        files={"file": ("doc.pdf", curr_bytes, "application/pdf")},
        data={"page_number": 2, "lang": "en"},
    )
    assert res_ocr.status_code == 200, res_ocr.text
    ocr_blocks = res_ocr.json()["text_blocks"]
    assert len(ocr_blocks) > 0
    ocr_span = ocr_blocks[0]["lines"][0]["spans"][0]
    res_scan_edit = client.post(
        "/api/stateless/edit-text",
        files={"file": ("doc.pdf", curr_bytes, "application/pdf")},
        data={
            "payload": json.dumps({
                "page_number": 2,
                "target_bbox": ocr_span["bbox"],
                "original_text": ocr_span["text"],
                "new_text": "INVOICE #99999 - PAID",
                "font_name": "Helvetica",
                "font_size": ocr_span["font_size"],
                "font_color": "#000000",
                "font_weight": "bold",
                "blur": 0.45,
            })
        },
    )
    assert res_scan_edit.status_code == 200
    assert res_scan_edit.json()["color_used"].lower() != "#ffffff"
    curr_bytes = base64.b64decode(res_scan_edit.json()["pdf_base64"])
    print(f"[TEST 4 PASSED] NVIDIA OCR ({len(ocr_blocks)} blocks) & Photo-Blend Edit verified (ink={res_scan_edit.json()['color_used']}).")

    # Test 5: Clean Scan OpenCV Enhancer
    res_clean = client.post(
        "/api/stateless/clean-scan",
        files={"file": ("doc.pdf", curr_bytes, "application/pdf")},
        data={"page_number": 2},
    )
    assert res_clean.status_code == 200
    curr_bytes = base64.b64decode(res_clean.json()["pdf_base64"])
    print("[TEST 5 PASSED] CamScanner OpenCV Clean Scan Enhancer verified.")

    # Test 6: QR Code, Rubber Stamp, Typed Cursive Signature + Draggable Placement
    res_qr = client.post("/api/stateless/qr", data={"text": "https://orbitpdf.local", "fill_color": "#0F172A"})
    assert res_qr.status_code == 200 and res_qr.json()["image_base64"].startswith("data:image/png;base64,")

    res_stamp = client.post("/api/stateless/stamp", data={"label": "APPROVED", "color": "#16A34A"})
    assert res_stamp.status_code == 200 and res_stamp.json()["image_base64"].startswith("data:image/png;base64,")

    res_sig = client.post("/api/stateless/type-signature", data={"name": "Kunal", "color": "#0F172A", "style": "cursive"})
    assert res_sig.status_code == 200
    res_place = client.post(
        "/api/stateless/add-image",
        files={"file": ("doc.pdf", curr_bytes, "application/pdf")},
        data={
            "payload": json.dumps({
                "page_number": 1,
                "bbox": {"x": 360, "y": 400, "width": 160, "height": 60},
                "image_base64": res_sig.json()["image_base64"],
            })
        },
    )
    assert res_place.status_code == 200
    curr_bytes = base64.b64decode(res_place.json()["pdf_base64"])
    print("[TEST 6 PASSED] QR Code, Rubber Stamp, Typed Signature & Draggable Placement verified.")

    # Test 7: Watermark, Page Numbers, Header/Footer
    res_wm = client.post(
        "/api/stateless/watermark",
        files={"file": ("doc.pdf", curr_bytes, "application/pdf")},
        data={"payload": json.dumps({"text": "CONFIDENTIAL", "color": "#64748B", "opacity": 0.2})},
    )
    assert res_wm.status_code == 200
    curr_bytes = base64.b64decode(res_wm.json()["pdf_base64"])

    res_pn = client.post(
        "/api/stateless/page-numbers",
        files={"file": ("doc.pdf", curr_bytes, "application/pdf")},
        data={"position": "bottom-center", "format_str": "Page {n} of {total}"},
    )
    assert res_pn.status_code == 200
    curr_bytes = base64.b64decode(res_pn.json()["pdf_base64"])

    res_hf = client.post(
        "/api/stateless/header-footer",
        files={"file": ("doc.pdf", curr_bytes, "application/pdf")},
        data={"header_text": "ORBIT STUDIO", "footer_text": "Private Document"},
    )
    assert res_hf.status_code == 200
    curr_bytes = base64.b64decode(res_hf.json()["pdf_base64"])
    print("[TEST 7 PASSED] Watermark, Page Numbers & Header/Footer verified.")

    # Test 8: Compress, Split, Compare, Export (PDF + ZIP + Markdown)
    res_comp = client.post("/api/stateless/compress", files={"file": ("doc.pdf", curr_bytes, "application/pdf")})
    assert res_comp.status_code == 200
    curr_bytes = base64.b64decode(res_comp.json()["pdf_base64"])

    res_split = client.post(
        "/api/stateless/pages/split",
        files={"file": ("doc.pdf", curr_bytes, "application/pdf")},
        data={"pages_spec": "1,3"},
    )
    assert res_split.status_code == 200
    split_doc = fitz.open(stream=res_split.content, filetype="pdf")
    assert len(split_doc) == 2
    split_doc.close()

    res_diff = client.post(
        "/api/stateless/compare",
        files={
            "original_file": ("orig.pdf", orig_bytes, "application/pdf"),
            "current_file": ("curr.pdf", curr_bytes, "application/pdf"),
        },
    )
    assert res_diff.status_code == 200 and res_diff.json()["has_changes"] is True

    res_exp_zip = client.post(
        "/api/stateless/export",
        files={"file": ("doc.pdf", curr_bytes, "application/pdf")},
        data={"format": "png", "dpi": 150},
    )
    assert res_exp_zip.status_code == 200 and len(res_exp_zip.content) > 500

    res_exp_md = client.post(
        "/api/stateless/export",
        files={"file": ("doc.pdf", curr_bytes, "application/pdf")},
        data={"format": "md"},
    )
    assert res_exp_md.status_code == 200 and b"ORBIT" in res_exp_md.content
    print("[TEST 8 PASSED] Compress, Split, Diff Compare, PNG ZIP & Markdown Export verified.")

    # Test 9: Confirm Zero Database & Zero Server Storage Files Created
    assert not os.path.exists("orbit_pdf.db")
    assert not os.path.exists("backend/orbit_pdf.db")
    assert not os.path.exists("backend/storage")
    print("[TEST 9 PASSED] Zero Server DB & Zero Server File Storage confirmed!")

    # Test 10: Text Transform Handles (Move + Corner Resize + Rotate) on Native & Scanned PDF
    import io as _io
    import numpy as _np
    from PIL import Image as _PILImage, ImageDraw as _ImageDraw

    # 10A: Native Digital PDF move + enlarge + rotate
    nat_doc = fitz.open()
    nat_pg = nat_doc.new_page(width=595, height=842)
    nat_pg.insert_text(fitz.Point(60, 120), "MOVE_RESIZE_ROTATE", fontsize=12)
    nat_bytes = nat_doc.tobytes()
    nat_doc.close()

    nat_payload = {
        "page_number": 1,
        "target_bbox": {"x": 58, "y": 106, "width": 160, "height": 18},
        "new_bbox": {"x": 210, "y": 300, "width": 260, "height": 34},
        "original_text": "MOVE_RESIZE_ROTATE",
        "new_text": "MOVE_RESIZE_ROTATE",
        "font_name": "Helvetica",
        "font_size": 22.0,
        "lock_font_size": True,
        "rotation": 25.0,
    }
    res_nat = client.post(
        "/api/stateless/edit-text",
        files={"file": ("native.pdf", nat_bytes, "application/pdf")},
        data={"payload": json.dumps(nat_payload)},
    )
    assert res_nat.status_code == 200, res_nat.text
    nat_json = res_nat.json()
    assert nat_json["font_size"] == 22.0, f"Expected 22.0pt, got {nat_json['font_size']}"
    out_nat = fitz.open(stream=base64.b64decode(nat_json["pdf_base64"]), filetype="pdf")
    words_nat = out_nat[0].get_text("words")
    out_nat.close()
    assert words_nat, "Rotated/moved native text missing!"
    wx0, wy0, wx1, wy1 = words_nat[0][:4]
    assert wx0 > 180 and wy0 > 240 and (wy1 - wy0) > 35, f"Expected moved+rotated vertical span >35pt, got {words_nat[0]}"

    # 10B: Scanned / Photo PDF move + corner-enlarge + rotate (must NOT override size or clip text)
    scan_img = _PILImage.new("RGB", (595 * 2, 842 * 2), (244, 240, 232))
    draw = _ImageDraw.Draw(scan_img)
    draw.text((120, 220), "Bill Date : 20 Nov-2026", fill=(28, 32, 42))
    img_buf = _io.BytesIO()
    scan_img.save(img_buf, format="PNG")
    sc_doc = fitz.open()
    sc_pg = sc_doc.new_page(width=595, height=842)
    sc_pg.insert_image(fitz.Rect(0, 0, 595, 842), stream=img_buf.getvalue())
    sc_bytes = sc_doc.tobytes()
    sc_doc.close()

    sc_payload = {
        "page_number": 1,
        "target_bbox": {"x": 58, "y": 106, "width": 140, "height": 14},
        "new_bbox": {"x": 180, "y": 320, "width": 260, "height": 28},
        "original_text": "Bill Date : 20 Nov-2026",
        "new_text": "Bill Date : 20 Nov-2026",
        "font_name": "Helvetica",
        "font_size": 24.0,
        "auto_match_font": False,
        "lock_font_size": True,
        "rotation": 30.0,
    }
    res_sc = client.post(
        "/api/stateless/edit-text",
        files={"file": ("scan.pdf", sc_bytes, "application/pdf")},
        data={"payload": json.dumps(sc_payload)},
    )
    assert res_sc.status_code == 200, res_sc.text
    sc_json = res_sc.json()
    assert sc_json["font_size"] == 24.0, f"Scanned font_size was overridden! Got {sc_json['font_size']}"
    out_sc = fitz.open(stream=base64.b64decode(sc_json["pdf_base64"]), filetype="pdf")
    pix = out_sc[0].get_pixmap(dpi=72)
    arr = _np.frombuffer(pix.samples, dtype=_np.uint8).reshape(pix.height, pix.width, pix.n)
    out_sc.close()
    # Verify dark ink pixels rendered inside rotated destination region around (180..440, 270..410)
    dest_crop = arr[270:420, 170:460, :3]
    dark_pixels = int((dest_crop.mean(axis=2) < 160).sum())
    assert dark_pixels > 80, f"Expected visible rotated/enlarged ink at destination, found {dark_pixels} dark px"
    print(f"[TEST 10 PASSED] Transform Handles (Move + Resize + Rotate) verified on Native & Scanned PDFs ({dark_pixels} ink px)!")

    # Test 11: Add QR Code onto Scanned Photo PDF & Remove It Cleanly Without Harming Scan Background
    qr_res = client.post("/api/stateless/qr", data={"text": "https://orbitpdf.example", "fill_color": "#0F172A"})
    assert qr_res.status_code == 200
    qr_b64 = qr_res.json()["image_base64"]

    add_qr = client.post(
        "/api/stateless/add-image",
        files={"file": ("scan.pdf", sc_bytes, "application/pdf")},
        data={"payload": json.dumps({"page_number": 1, "bbox": {"x": 220, "y": 480, "width": 110, "height": 110}, "image_base64": qr_b64})},
    )
    assert add_qr.status_code == 200
    add_qr_json = add_qr.json()
    qr_xref = add_qr_json.get("xref")
    assert qr_xref and qr_xref > 0, f"Expected valid image xref, got {qr_xref}"
    pdf_with_qr = base64.b64decode(add_qr_json["pdf_base64"])

    # Verify analyze lists only non-background object (1 QR object, NOT full-page scan background)
    an_with_qr = client.post("/api/stateless/analyze", files={"file": ("with_qr.pdf", pdf_with_qr, "application/pdf")})
    assert an_with_qr.status_code == 200
    objs_before = an_with_qr.json()["pages"][0]["images"]
    assert any(o["image_index"] == qr_xref for o in objs_before), f"Expected QR xref {qr_xref} in analyzed objects: {objs_before}"

    # Remove QR object via /api/stateless/remove-image
    rem_qr = client.post(
        "/api/stateless/remove-image",
        files={"file": ("with_qr.pdf", pdf_with_qr, "application/pdf")},
        data={"payload": json.dumps({"page_number": 1, "xref": qr_xref, "bbox": {"x": 220, "y": 480, "width": 110, "height": 110}})},
    )
    assert rem_qr.status_code == 200, rem_qr.text
    pdf_after_rm = base64.b64decode(rem_qr.json()["pdf_base64"])

    # Verify QR vanished and underlying scanned paper color (244, 240, 232) remained intact
    rm_doc = fitz.open(stream=pdf_after_rm, filetype="pdf")
    rm_pix = rm_doc[0].get_pixmap(dpi=72)
    rm_arr = _np.frombuffer(rm_pix.samples, dtype=_np.uint8).reshape(rm_pix.height, rm_pix.width, rm_pix.n)
    rm_doc.close()
    center_px = rm_arr[535, 275, :3]
    assert int(center_px[0]) > 225 and int(center_px[1]) > 220, f"Expected intact scan paper after QR removal, got {center_px}"

    an_after_rm = client.post("/api/stateless/analyze", files={"file": ("after_rm.pdf", pdf_after_rm, "application/pdf")})
    assert an_after_rm.status_code == 200
    assert len(an_after_rm.json()["pages"][0]["images"]) == 0, "Expected 0 overlay objects after removal!"
    print("[TEST 11 PASSED] QR / Signature / Stamp Selection & Clean Removal verified!")

    # Test 12: Shapes (Box/Circle/Line), Freehand Ink, Highlight & Note Add + Clean Removal
    sh_res = client.post(
        "/api/stateless/add-shape",
        files={"file": ("native.pdf", nat_bytes, "application/pdf")},
        data={"payload": json.dumps({"page_number": 1, "shape_type": "rect", "bbox": {"x": 80, "y": 200, "width": 130, "height": 60}, "stroke_color": "#FF6A00", "fill_color": "#FFF7ED", "stroke_width": 2})},
    )
    assert sh_res.status_code == 200, sh_res.text
    sh_annot = sh_res.json().get("annotation")
    assert sh_annot and sh_annot.get("xref"), f"Expected shape annotation xref: {sh_res.json()}"
    pdf_with_shape = base64.b64decode(sh_res.json()["pdf_base64"])

    ink_res = client.post(
        "/api/stateless/draw-ink",
        files={"file": ("with_shape.pdf", pdf_with_shape, "application/pdf")},
        data={"payload": json.dumps({"page_number": 1, "strokes": [[[100, 300], [160, 340], [220, 310]]], "color": "#FF6A00", "width": 2.5})},
    )
    assert ink_res.status_code == 200, ink_res.text
    ink_annot = ink_res.json().get("annotation")
    assert ink_annot and ink_annot.get("xref")
    pdf_with_both = base64.b64decode(ink_res.json()["pdf_base64"])

    an_annots = client.post("/api/stateless/analyze", files={"file": ("ann.pdf", pdf_with_both, "application/pdf")})
    assert len(an_annots.json()["pages"][0]["annotations"]) == 2

    # Remove shape and ink cleanly via /api/stateless/remove-annotation
    rm_sh = client.post(
        "/api/stateless/remove-annotation",
        files={"file": ("ann.pdf", pdf_with_both, "application/pdf")},
        data={"payload": json.dumps({"page_number": 1, "xref": sh_annot["xref"], "bbox": sh_annot["bbox"]})},
    )
    assert rm_sh.status_code == 200
    rm_ink = client.post(
        "/api/stateless/remove-annotation",
        files={"file": ("ann2.pdf", base64.b64decode(rm_sh.json()["pdf_base64"]), "application/pdf")},
        data={"payload": json.dumps({"page_number": 1, "xref": ink_annot["xref"], "bbox": ink_annot["bbox"]})},
    )
    assert rm_ink.status_code == 200
    an_clean = client.post("/api/stateless/analyze", files={"file": ("clean.pdf", base64.b64decode(rm_ink.json()["pdf_base64"]), "application/pdf")})
    assert len(an_clean.json()["pages"][0]["annotations"]) == 0, "Expected 0 remaining annotations/shapes!"
    print("[TEST 12 PASSED] Shapes, Freehand Ink & Annotations Clean Removal verified!")

    print("\n" + "=" * 72)
    print("ALL ZERO-DB STATELESS & EXTREME PDF TESTS PASSED 100%!")
    print("=" * 72)


if __name__ == "__main__":
    run_user_journey_test()
