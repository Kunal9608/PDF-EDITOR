import io
import json
import docx
import openpyxl
import pptx
from fastapi.testclient import TestClient

from backend.app.main import app

client = TestClient(app)


def test_word_roundtrip_and_pdf_export():
    d = docx.Document()
    d.add_heading("ORBIT Quarterly Report", level=1)
    p = d.add_paragraph("Revenue grew by ")
    r = p.add_run("42%")
    r.bold = True
    tbl = d.add_table(rows=2, cols=2)
    tbl.cell(0, 0).text = "Region"
    tbl.cell(0, 1).text = "Sales"
    tbl.cell(1, 0).text = "APAC"
    tbl.cell(1, 1).text = "$120,000"
    buf = io.BytesIO()
    d.save(buf)
    buf.seek(0)

    res = client.post(
        "/api/office/open",
        files={"file": ("report.docx", buf.read(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["category"] == "word"
    assert "ORBIT Quarterly Report" in data["html"]
    assert "<strong>42%</strong>" in data["html"]

    exp_docx = client.post("/api/office/word/export", json={"filename": "report.docx", "html": data["html"], "format": "docx"})
    assert exp_docx.status_code == 200
    assert exp_docx.content[:2] == b"PK"

    exp_pdf = client.post("/api/office/word/export", json={"filename": "report.docx", "html": data["html"], "format": "pdf"})
    assert exp_pdf.status_code == 200
    assert exp_pdf.content[:4] == b"%PDF"


def test_excel_and_csv_roundtrip_and_pdf_export():
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Sales"
    ws["A1"] = "Item"
    ws["B1"] = "Amount"
    ws["A2"] = "Widget"
    ws["B2"] = 100
    ws["B3"] = "=B2*2"
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)

    res = client.post(
        "/api/office/open",
        files={"file": ("budget.xlsx", buf.read(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["category"] == "sheet"
    assert data["sheets"][0]["name"] == "Sales"
    assert data["sheets"][0]["cells"]["B3"]["v"] == "=B2*2"

    exp_xlsx = client.post("/api/office/sheet/export", json={"filename": "budget.xlsx", "sheets": data["sheets"], "format": "xlsx"})
    assert exp_xlsx.status_code == 200
    assert exp_xlsx.content[:2] == b"PK"

    exp_pdf = client.post("/api/office/sheet/export", json={"filename": "budget.xlsx", "sheets": data["sheets"], "format": "pdf"})
    assert exp_pdf.status_code == 200
    assert exp_pdf.content[:4] == b"%PDF"

    csv_bytes = b"Name,Score\nAlice,95\nBob,88\n"
    res_csv = client.post("/api/office/open", files={"file": ("scores.csv", csv_bytes, "text/csv")})
    assert res_csv.status_code == 200
    assert res_csv.json()["category"] == "sheet"
    assert res_csv.json()["sheets"][0]["cells"]["B2"]["v"] == 95


def test_pptx_roundtrip_and_pdf_export():
    prs = pptx.Presentation()
    sl = prs.slides.add_slide(prs.slide_layouts[6])
    tb = sl.shapes.add_textbox(pptx.util.Inches(1), pptx.util.Inches(1), pptx.util.Inches(5), pptx.util.Inches(1))
    p = tb.text_frame.paragraphs[0]
    r1 = p.add_run()
    r1.text = "ID: "
    r1.font.bold = True
    r2 = p.add_run()
    r2.text = "25159"
    r2.font.color.rgb = pptx.dml.color.RGBColor(0x15, 0x58, 0xC9)
    buf = io.BytesIO()
    prs.save(buf)
    buf.seek(0)

    res = client.post(
        "/api/office/open",
        files={"file": ("deck.pptx", buf.read(), "application/vnd.openxmlformats-officedocument.presentationml.presentation")},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["category"] == "slides"
    assert len(data["slides"]) == 1
    el = data["slides"][0]["elements"][0]
    assert "ID: 25159" in el["text"]
    assert "#1558C9" in el["richHtml"]
    assert "font-weight:700" in el["richHtml"]

    exp_pptx = client.post("/api/office/slides/export", json={"filename": "deck.pptx", "slides": data["slides"], "format": "pptx"})
    assert exp_pptx.status_code == 200
    assert exp_pptx.content[:2] == b"PK"

    exp_pdf = client.post("/api/office/slides/export", json={"filename": "deck.pptx", "slides": data["slides"], "format": "pdf"})
    assert exp_pdf.status_code == 200
    assert exp_pdf.content[:4] == b"%PDF"


def test_code_and_markdown_autodetect():
    res_json = client.post("/api/office/open", files={"file": ("config.json", json.dumps({"ok": True}).encode(), "application/json")})
    assert res_json.status_code == 200
    assert res_json.json()["category"] == "code"

    res_md = client.post("/api/office/open", files={"file": ("notes.md", b"# Title\n- item 1", "text/markdown")})
    assert res_md.status_code == 200
    assert res_md.json()["category"] == "word"
    assert "<h1>Title</h1>" in res_md.json()["html"]


def test_security_sanitization_and_headers():
    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.headers.get("x-content-type-options") == "nosniff"
    assert health.headers.get("x-frame-options") == "SAMEORIGIN"

    dirty_html = b'<html><body><p onclick="alert(1)">Hello</p><script>alert(9)</script><img src="javascript:alert(2)"></body></html>'
    res = client.post("/api/office/open", files={"file": ("evil.html", dirty_html, "text/html")})
    assert res.status_code == 200
    cleaned = res.json()["html"]
    assert "<script" not in cleaned.lower()
    assert "onclick=" not in cleaned.lower()
    assert "javascript:" not in cleaned.lower()
    assert "Hello" in cleaned

    exp = client.post(
        "/api/office/word/export",
        json={"filename": '../../evil"\r\nX-Injected: 1.docx', "html": "<p>Safe</p>", "format": "txt"},
    )
    assert exp.status_code == 200
    cd = exp.headers.get("content-disposition", "")
    assert "\r" not in cd and "\n" not in cd and ".." not in cd
