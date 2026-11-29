import base64
import csv
import html
import io
import json
import os
import re
import tempfile
import zipfile
from html.parser import HTMLParser
from typing import Any, Dict, List, Optional, Tuple

import docx
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor
import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
import pptx
from pptx.dml.color import RGBColor as PptxRGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import PP_ALIGN
from pptx.util import Emu, Inches as PptxInches, Pt as PptxPt
import pymupdf


# =====================================================================
# 1. AUTO-DETECTION ENGINE
# =====================================================================

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tiff", ".tif"}
WORD_EXTS = {".docx", ".doc", ".rtf", ".odt", ".html", ".htm", ".md", ".markdown", ".txt"}
SHEET_EXTS = {".xlsx", ".xlsm", ".xltx", ".xltm", ".xls", ".csv", ".tsv", ".ods"}
SLIDES_EXTS = {".pptx", ".ppt", ".ppsx", ".odp"}
CODE_EXTS = {
    ".json", ".xml", ".yaml", ".yml", ".py", ".js", ".ts", ".tsx", ".jsx",
    ".css", ".scss", ".sql", ".sh", ".bat", ".ps1", ".ini", ".toml", ".env", ".log",
}


def detect_file_format(filename: str, raw: bytes) -> Dict[str, str]:
    """Detects true file category using magic bytes first, then extension & content sniffing."""
    ext = os.path.splitext(filename or "")[1].lower()
    head = raw[:32] if raw else b""

    # 1. PDF magic
    if head.startswith(b"%PDF"):
        return {"category": "pdf", "ext": ".pdf", "mime": "application/pdf"}

    # 2. Image magic
    if (
        head.startswith(b"\x89PNG\r\n\x1a\n")
        or head.startswith(b"\xff\xd8\xff")
        or head.startswith(b"GIF8")
        or head.startswith(b"BM")
        or (head[:4] == b"RIFF" and head[8:12] == b"WEBP")
    ):
        return {"category": "image", "ext": ext or ".png", "mime": "image/png"}

    # 3. OOXML Zip container (.docx / .xlsx / .pptx)
    if head.startswith(b"PK\x03\x04"):
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                names = set(zf.namelist())
                if any(n.startswith("word/") for n in names):
                    return {"category": "word", "ext": ".docx", "mime": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"}
                if any(n.startswith("xl/") for n in names):
                    return {"category": "sheet", "ext": ".xlsx", "mime": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}
                if any(n.startswith("ppt/") for n in names):
                    return {"category": "slides", "ext": ".pptx", "mime": "application/vnd.openxmlformats-officedocument.presentationml.presentation"}
        except Exception:
            pass

    # 4. Extension-based routing
    if ext == ".pdf":
        return {"category": "pdf", "ext": ext, "mime": "application/pdf"}
    if ext in IMAGE_EXTS:
        return {"category": "image", "ext": ext, "mime": "image/png"}
    if ext in WORD_EXTS:
        return {"category": "word", "ext": ext, "mime": "text/plain"}
    if ext in SHEET_EXTS:
        return {"category": "sheet", "ext": ext, "mime": "text/csv"}
    if ext in SLIDES_EXTS:
        return {"category": "slides", "ext": ext, "mime": "application/vnd.openxmlformats-officedocument.presentationml.presentation"}
    if ext in CODE_EXTS:
        return {"category": "code", "ext": ext, "mime": "text/plain"}

    # 5. Content sniffing for unknown extensions
    try:
        sample = raw[:4096].decode("utf-8", errors="strict").strip()
        if sample.startswith("{") or sample.startswith("["):
            json.loads(raw.decode("utf-8"))
            return {"category": "code", "ext": ".json", "mime": "application/json"}
        if sample.lower().startswith("<!doctype html") or sample.lower().startswith("<html"):
            return {"category": "word", "ext": ".html", "mime": "text/html"}
        if "\t" in sample and sample.count("\n") >= 1:
            return {"category": "sheet", "ext": ".tsv", "mime": "text/tab-separated-values"}
        if "," in sample and sample.count("\n") >= 1:
            lines = [ln for ln in sample.splitlines()[:5] if ln.strip()]
            if len(lines) >= 2 and all("," in ln for ln in lines):
                return {"category": "sheet", "ext": ".csv", "mime": "text/csv"}
        return {"category": "word", "ext": ext or ".txt", "mime": "text/plain"}
    except Exception:
        return {"category": "unknown", "ext": ext, "mime": "application/octet-stream"}


# =====================================================================
# 2. COLOR & UNIT HELPERS
# =====================================================================

def _hex_to_rgb_tuple(hex_str: Optional[str], default=(15, 23, 42)) -> Tuple[int, int, int]:
    if not hex_str:
        return default
    s = hex_str.strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) == 8:
        s = s[2:]
    if len(s) != 6:
        return default
    try:
        return int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16)
    except ValueError:
        return default


def _argb_to_hex(argb: Optional[str]) -> Optional[str]:
    if not argb or not isinstance(argb, str):
        return None
    s = argb.strip().lstrip("#")
    if len(s) == 8:
        if s == "00000000":
            return None
        return "#" + s[2:].upper()
    if len(s) == 6:
        return "#" + s.upper()
    return None


def _emu_to_px(emu: Optional[int], default: float = 100.0) -> float:
    if emu is None:
        return default
    return round(float(emu) / 9525.0, 2)


def _px_to_emu(px: float) -> int:
    return int(round(float(px) * 9525.0))


def _render_html_to_pdf_bytes(html_content: str, page_width: float = 595, page_height: float = 842, margin: float = 44) -> bytes:
    """Renders HTML + CSS into a multi-page PDF natively using PyMuPDF Story."""
    story = pymupdf.Story(html=html_content)
    writer_buf = io.BytesIO()
    mediabox = pymupdf.Rect(0, 0, page_width, page_height)
    where = pymupdf.Rect(margin, margin, page_width - margin, page_height - margin)
    writer = pymupdf.DocumentWriter(writer_buf)
    more = 1
    while more:
        dev = writer.begin_page(mediabox)
        more, _ = story.place(where)
        story.draw(dev, None)
        writer.end_page()
    writer.close()
    return writer_buf.getvalue()


# =====================================================================
# 3. WORD ENGINE (.docx / .html / .md / .txt)
# =====================================================================

def _md_to_html(md_text: str) -> str:
    """Lightweight Markdown-to-HTML converter for .md files."""
    lines = md_text.splitlines()
    out: List[str] = []
    in_ul = False
    in_ol = False
    in_code = False

    def close_lists():
        nonlocal in_ul, in_ol
        if in_ul:
            out.append("</ul>")
            in_ul = False
        if in_ol:
            out.append("</ol>")
            in_ol = False

    def inline_fmt(txt: str) -> str:
        t = html.escape(txt)
        t = re.sub(r"`([^`]+)`", r"<code>\1</code>", t)
        t = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", t)
        t = re.sub(r"__([^_]+)__", r"<strong>\1</strong>", t)
        t = re.sub(r"\*([^*]+)\*", r"<em>\1</em>", t)
        t = re.sub(r"_([^_]+)_", r"<em>\1</em>", t)
        t = re.sub(r"~~([^~]+)~~", r"<s>\1</s>", t)
        t = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r'<a href="\2">\1</a>', t)
        return t

    for line in lines:
        stripped = line.strip()
        if stripped.startswith("```"):
            close_lists()
            if not in_code:
                out.append("<pre><code>")
                in_code = True
            else:
                out.append("</code></pre>")
                in_code = False
            continue
        if in_code:
            out.append(html.escape(line))
            continue

        if not stripped:
            close_lists()
            out.append("<p><br></p>")
            continue

        if stripped in ("---", "***", "___"):
            close_lists()
            out.append("<hr>")
            continue

        m_h = re.match(r"^(#{1,6})\s+(.*)$", stripped)
        if m_h:
            close_lists()
            lvl = len(m_h.group(1))
            out.append(f"<h{lvl}>{inline_fmt(m_h.group(2))}</h{lvl}>")
            continue

        if stripped.startswith("> "):
            close_lists()
            out.append(f"<blockquote>{inline_fmt(stripped[2:])}</blockquote>")
            continue

        m_ul = re.match(r"^[-*+]\s+(.*)$", stripped)
        if m_ul:
            if in_ol:
                out.append("</ol>")
                in_ol = False
            if not in_ul:
                out.append("<ul>")
                in_ul = True
            out.append(f"<li>{inline_fmt(m_ul.group(1))}</li>")
            continue

        m_ol = re.match(r"^\d+\.\s+(.*)$", stripped)
        if m_ol:
            if in_ul:
                out.append("</ul>")
                in_ul = False
            if not in_ol:
                out.append("<ol>")
                in_ol = True
            out.append(f"<li>{inline_fmt(m_ol.group(1))}</li>")
            continue

        close_lists()
        out.append(f"<p>{inline_fmt(stripped)}</p>")

    close_lists()
    if in_code:
        out.append("</code></pre>")
    return "\n".join(out)


def _clean_font_name(name: Optional[str]) -> Optional[str]:
    if not name:
        return None
    s = str(name).strip().strip("'\"")
    if not s or s.startswith("+"):
        return None
    if "+" in s and len(s.split("+", 1)[0]) == 6:
        s = s.split("+", 1)[1]
    return s or None


def _extract_docx_theme_fonts(doc) -> Tuple[Optional[str], Optional[str]]:
    """Extracts (major_font, minor_font) from a .docx theme part if present."""
    try:
        for rel in doc.part.rels.values():
            if "theme" in rel.reltype:
                xml_bytes = rel.target_part.blob
                txt = xml_bytes.decode("utf-8", errors="ignore")
                m_maj = re.search(r"<a:majorFont>.*?<a:latin[^>]*typeface=\"([^\"]+)\"", txt, re.S)
                m_min = re.search(r"<a:minorFont>.*?<a:latin[^>]*typeface=\"([^\"]+)\"", txt, re.S)
                return (m_maj.group(1) if m_maj else None), (m_min.group(1) if m_min else None)
    except Exception:
        pass
    return None, None


def _docx_to_html(raw: bytes) -> Dict[str, Any]:
    """Parses a .docx file into rich editable HTML + metadata + fontsUsed."""
    doc = docx.Document(io.BytesIO(raw))
    parts: List[str] = []
    fonts_used: set[str] = set()

    maj_font, min_font = _extract_docx_theme_fonts(doc)
    default_font = None
    try:
        normal_style = doc.styles["Normal"]
        if normal_style and normal_style.font and normal_style.font.name:
            default_font = _clean_font_name(normal_style.font.name)
    except Exception:
        pass
    if not default_font:
        default_font = _clean_font_name(min_font) or "Calibri"
    fonts_used.add(default_font)
    if maj_font:
        fonts_used.add(maj_font)

    # Map relationship IDs to embedded image data URLs
    rel_images: Dict[str, str] = {}
    for rel in doc.part.rels.values():
        if "image" in rel.reltype:
            try:
                blob = rel.target_part.blob
                ctype = rel.target_part.content_type or "image/png"
                b64 = base64.b64encode(blob).decode("ascii")
                rel_images[rel.rId] = f"data:{ctype};base64,{b64}"
            except Exception:
                pass

    def _resolve_run_font(run, p_style_font: Optional[str]) -> Optional[str]:
        fn = _clean_font_name(run.font.name)
        if not fn:
            try:
                rPr = run._element.find(qn("w:rPr"))
                if rPr is not None:
                    rFonts = rPr.find(qn("w:rFonts"))
                    if rFonts is not None:
                        fn = (
                            _clean_font_name(rFonts.get(qn("w:ascii")))
                            or _clean_font_name(rFonts.get(qn("w:hAnsi")))
                            or _clean_font_name(rFonts.get(qn("w:cs")))
                        )
                        if not fn:
                            th = rFonts.get(qn("w:asciiTheme")) or ""
                            if "major" in th:
                                fn = _clean_font_name(maj_font)
                            elif "minor" in th:
                                fn = _clean_font_name(min_font)
            except Exception:
                pass
        return fn or p_style_font or default_font

    def render_run(run, p_style_font: Optional[str] = None) -> str:
        text = run.text or ""
        # Check for inline images in run XML
        imgs_html = ""
        blips = run._element.findall(".//{http://schemas.openxmlformats.org/drawingml/2006/main}blip")
        for blip in blips:
            rid = blip.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed")
            if rid and rid in rel_images:
                imgs_html += f'<img src="{rel_images[rid]}" style="max-width:100%;height:auto;border-radius:4px;" />'

        if not text and not imgs_html:
            return ""
        escaped = html.escape(text).replace("\n", "<br>")
        styles: List[str] = []
        r_font = _resolve_run_font(run, p_style_font)
        if r_font:
            fonts_used.add(r_font)
            styles.append(f"font-family:'{html.escape(r_font)}', sans-serif")
        if run.font.size:
            pt = round(run.font.size.pt, 1)
            styles.append(f"font-size:{pt}pt")
        if run.font.color and run.font.color.rgb:
            styles.append(f"color:#{str(run.font.color.rgb)}")
        if run.font.highlight_color:
            styles.append("background-color:#FEF08A;color:#0F172A")

        inner = escaped
        if run.bold:
            inner = f"<strong>{inner}</strong>"
        if run.italic:
            inner = f"<em>{inner}</em>"
        if run.underline:
            inner = f"<u>{inner}</u>"
        if run.font.strike:
            inner = f"<s>{inner}</s>"
        if run.font.subscript:
            inner = f"<sub>{inner}</sub>"
        if run.font.superscript:
            inner = f"<sup>{inner}</sup>"
        if styles and escaped:
            inner = f'<span style="{";".join(styles)}">{inner}</span>'
        return inner + imgs_html

    def render_paragraph(p) -> str:
        style_name = (p.style.name or "").lower() if p.style else ""
        p_font = _clean_font_name(p.style.font.name) if (p.style and p.style.font) else None
        if p_font:
            fonts_used.add(p_font)
        tag = "p"
        if "heading 1" in style_name or style_name == "title":
            tag = "h1"
        elif "heading 2" in style_name or style_name == "subtitle":
            tag = "h2"
        elif "heading 3" in style_name:
            tag = "h3"
        elif "heading 4" in style_name:
            tag = "h4"
        elif "quote" in style_name:
            tag = "blockquote"

        align_map = {
            WD_ALIGN_PARAGRAPH.CENTER: "center",
            WD_ALIGN_PARAGRAPH.RIGHT: "right",
            WD_ALIGN_PARAGRAPH.JUSTIFY: "justify",
            WD_ALIGN_PARAGRAPH.LEFT: "left",
        }
        align = align_map.get(p.alignment, "")
        style_attr = f' style="text-align:{align}"' if align else ""
        inner = "".join(render_run(r, p_font) for r in p.runs)
        if not inner and p.text:
            inner = html.escape(p.text)
        if not inner:
            inner = "<br>"
        if "list bullet" in style_name:
            return f"<ul><li{style_attr}>{inner}</li></ul>"
        if "list number" in style_name:
            return f"<ol><li{style_attr}>{inner}</li></ol>"
        return f"<{tag}{style_attr}>{inner}</{tag}>"

    # Iterate body elements in exact document order (paragraphs + tables)
    body = doc.element.body
    p_map = {p._element: p for p in doc.paragraphs}
    t_map = {t._element: t for t in doc.tables}

    for child in body:
        if child in p_map:
            parts.append(render_paragraph(p_map[child]))
        elif child in t_map:
            tbl = t_map[child]
            rows_html = ['<table style="border-collapse:collapse;width:100%;margin:10px 0;">']
            for r_idx, row in enumerate(tbl.rows):
                rows_html.append("<tr>")
                for cell in row.cells:
                    cell_tag = "th" if r_idx == 0 else "td"
                    bg = "background:#F1F5F9;font-weight:600;" if r_idx == 0 else ""
                    cell_inner = "<br>".join(
                        "".join(render_run(r) for r in cp.runs) or html.escape(cp.text)
                        for cp in cell.paragraphs
                    )
                    rows_html.append(
                        f'<{cell_tag} style="border:1px solid #CBD5E1;padding:6px 10px;{bg}">{cell_inner or "<br>"}</{cell_tag}>'
                    )
                rows_html.append("</tr>")
            rows_html.append("</table>")
            parts.append("".join(rows_html))

    # Merge adjacent <ul>/<ol> lists cleanly
    joined = "\n".join(parts)
    joined = joined.replace("</ul>\n<ul>", "").replace("</ol>\n<ol>", "")
    if not joined.strip():
        joined = "<p><br></p>"

    return {
        "html": joined,
        "fontsUsed": sorted(fonts_used),
        "meta": {
            "paragraphs": len(doc.paragraphs),
            "tables": len(doc.tables),
            "images": len(rel_images),
        },
    }


def _sanitize_untrusted_html(raw_html: str) -> str:
    """Strips active script/iframe/object tags and inline event handlers from uploaded HTML."""
    cleaned = re.sub(r"<(script|iframe|object|embed|form)[^>]*>.*?</\1>", "", raw_html, flags=re.I | re.S)
    cleaned = re.sub(r"<(script|iframe|object|embed)[^>]*/>", "", cleaned, flags=re.I)
    cleaned = re.sub(r"\son[a-z]+\s*=\s*(\"[^\"]*\"|'[^']*'|[^\s>]+)", "", cleaned, flags=re.I)
    cleaned = re.sub(r"javascript\s*:", "blocked:", cleaned, flags=re.I)
    return cleaned


def parse_word_document(filename: str, raw: bytes) -> Dict[str, Any]:
    ext = os.path.splitext(filename or "")[1].lower()
    if ext == ".docx" or raw[:4] == b"PK\x03\x04":
        parsed = _docx_to_html(raw)
        return {
            "category": "word",
            "filename": filename,
            "ext": ".docx",
            "html": parsed["html"],
            "fontsUsed": parsed.get("fontsUsed", []),
            "meta": parsed["meta"],
        }

    text = raw.decode("utf-8", errors="replace")
    if ext in (".html", ".htm"):
        # Extract body content if full HTML doc & sanitize untrusted scripts
        m = re.search(r"<body[^>]*>(.*?)</body>", text, flags=re.I | re.S)
        body_html = _sanitize_untrusted_html(m.group(1).strip() if m else text)
        return {"category": "word", "filename": filename, "ext": ext, "html": body_html or "<p><br></p>", "meta": {}}

    if ext in (".md", ".markdown"):
        return {"category": "word", "filename": filename, "ext": ext, "html": _md_to_html(text), "meta": {}}

    # Plain text / RTF fallback
    if ext == ".rtf" and text.lstrip().startswith("{\\rtf"):
        plain = re.sub(r"\\[a-z]+\d*\s?|\{|\}", "", text)
        lines = [f"<p>{html.escape(ln) if ln.strip() else '<br>'}</p>" for ln in plain.splitlines()]
    else:
        lines = [f"<p>{html.escape(ln) if ln.strip() else '<br>'}</p>" for ln in text.splitlines()]
    return {
        "category": "word",
        "filename": filename,
        "ext": ext or ".txt",
        "html": "\n".join(lines) or "<p><br></p>",
        "meta": {},
    }


class _WordHTMLToDocxParser(HTMLParser):
    """Converts rich HTML from ORBIT Word Studio into a styled python-docx Document."""

    def __init__(self, doc: docx.Document):
        super().__init__()
        self.doc = doc
        self.cur_p = None
        self.style_stack: List[Dict[str, Any]] = []
        self.list_mode: Optional[str] = None
        self.in_table = False
        self.table_rows: List[List[str]] = []
        self.cur_row: List[str] = []
        self.in_cell = False
        self.cell_buf: List[str] = []

    def _cur_fmt(self) -> Dict[str, Any]:
        merged = {
            "bold": False,
            "italic": False,
            "underline": False,
            "strike": False,
            "sub": False,
            "sup": False,
            "color": None,
            "bg": None,
            "font": None,
            "size": None,
        }
        for s in self.style_stack:
            for k, v in s.items():
                if v is not None and v is not False:
                    merged[k] = v
        return merged

    def _parse_style_attr(self, attrs_dict: Dict[str, str]) -> Dict[str, Any]:
        fmt: Dict[str, Any] = {}
        st = attrs_dict.get("style", "")
        for part in st.split(";"):
            if ":" not in part:
                continue
            k, v = part.split(":", 1)
            k = k.strip().lower()
            v = v.strip()
            if k == "color":
                fmt["color"] = v
            elif k == "background-color":
                fmt["bg"] = v
            elif k == "font-family":
                fmt["font"] = v.split(",")[0].strip().strip("'\"")
            elif k == "font-size":
                m = re.match(r"([\d.]+)", v)
                if m:
                    val = float(m.group(1))
                    if "px" in v:
                        val = round(val * 0.75, 1)
                    fmt["size"] = val
            elif k == "font-weight" and ("bold" in v or v in ("600", "700", "800")):
                fmt["bold"] = True
            elif k == "font-style" and "italic" in v:
                fmt["italic"] = True
            elif k == "text-decoration":
                if "underline" in v:
                    fmt["underline"] = True
                if "line-through" in v:
                    fmt["strike"] = True
        return fmt

    def _ensure_p(self, style_name: Optional[str] = None, align: Optional[str] = None):
        if self.cur_p is None:
            self.cur_p = self.doc.add_paragraph(style=style_name)
            if align:
                amap = {
                    "center": WD_ALIGN_PARAGRAPH.CENTER,
                    "right": WD_ALIGN_PARAGRAPH.RIGHT,
                    "justify": WD_ALIGN_PARAGRAPH.JUSTIFY,
                    "left": WD_ALIGN_PARAGRAPH.LEFT,
                }
                if align in amap:
                    self.cur_p.alignment = amap[align]

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]):
        tag = tag.lower()
        ad = {k.lower(): (v or "") for k, v in attrs}
        st = ad.get("style", "")
        align = None
        m_al = re.search(r"text-align:\s*(left|center|right|justify)", st, re.I)
        if m_al:
            align = m_al.group(1).lower()

        if tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
            lvl = int(tag[1])
            self.cur_p = self.doc.add_heading("", level=min(lvl, 4))
            if align:
                amap = {"center": WD_ALIGN_PARAGRAPH.CENTER, "right": WD_ALIGN_PARAGRAPH.RIGHT, "justify": WD_ALIGN_PARAGRAPH.JUSTIFY}
                if align in amap:
                    self.cur_p.alignment = amap[align]
            return
        if tag == "p":
            self.cur_p = None
            self._ensure_p(align=align)
            return
        if tag == "blockquote":
            self.cur_p = None
            self._ensure_p(style_name="Quote" if "Quote" in [s.name for s in self.doc.styles] else None, align=align)
            return
        if tag == "ul":
            self.list_mode = "List Bullet"
            return
        if tag == "ol":
            self.list_mode = "List Number"
            return
        if tag == "li":
            self.cur_p = None
            self._ensure_p(style_name=self.list_mode or "List Bullet", align=align)
            return
        if tag == "hr":
            self.cur_p = self.doc.add_paragraph("─" * 48)
            self.cur_p = None
            return
        if tag == "br":
            if self.in_cell:
                self.cell_buf.append("\n")
            elif self.cur_p is not None:
                self.cur_p.add_run("\n")
            return
        if tag == "table":
            self.in_table = True
            self.table_rows = []
            return
        if tag == "tr" and self.in_table:
            self.cur_row = []
            return
        if tag in ("td", "th") and self.in_table:
            self.in_cell = True
            self.cell_buf = []
            return
        if tag == "img":
            src = ad.get("src", "")
            if src.startswith("data:image/") and ";base64," in src:
                try:
                    b64 = src.split(";base64,", 1)[1]
                    img_bytes = base64.b64decode(b64)
                    self._ensure_p()
                    run = self.cur_p.add_run()
                    run.add_picture(io.BytesIO(img_bytes), width=Inches(4.5))
                except Exception:
                    pass
            return

        fmt = self._parse_style_attr(ad)
        if tag in ("b", "strong"):
            fmt["bold"] = True
        elif tag in ("i", "em"):
            fmt["italic"] = True
        elif tag == "u":
            fmt["underline"] = True
        elif tag in ("s", "strike", "del"):
            fmt["strike"] = True
        elif tag == "sub":
            fmt["sub"] = True
        elif tag == "sup":
            fmt["sup"] = True
        self.style_stack.append(fmt)

    def handle_endtag(self, tag: str):
        tag = tag.lower()
        if tag in ("h1", "h2", "h3", "h4", "h5", "h6", "p", "blockquote", "li"):
            self.cur_p = None
            return
        if tag in ("ul", "ol"):
            self.list_mode = None
            return
        if tag in ("td", "th") and self.in_table:
            self.in_cell = False
            self.cur_row.append("".join(self.cell_buf).strip())
            return
        if tag == "tr" and self.in_table:
            if self.cur_row:
                self.table_rows.append(self.cur_row)
            return
        if tag == "table" and self.in_table:
            self.in_table = False
            if self.table_rows:
                cols = max(len(r) for r in self.table_rows)
                if cols > 0:
                    tbl = self.doc.add_table(rows=len(self.table_rows), cols=cols)
                    tbl.style = "Table Grid"
                    for r_i, row in enumerate(self.table_rows):
                        for c_i, val in enumerate(row):
                            tbl.cell(r_i, c_i).text = val
            self.table_rows = []
            return
        if tag in ("b", "strong", "i", "em", "u", "s", "strike", "del", "sub", "sup", "span", "font", "a", "code"):
            if self.style_stack:
                self.style_stack.pop()

    def handle_data(self, data: str):
        if not data:
            return
        if self.in_cell:
            self.cell_buf.append(data)
            return
        if not data.strip() and self.cur_p is None:
            return
        self._ensure_p()
        fmt = self._cur_fmt()
        run = self.cur_p.add_run(data)
        run.bold = fmt["bold"]
        run.italic = fmt["italic"]
        run.underline = fmt["underline"]
        run.font.strike = fmt["strike"]
        if fmt["sub"]:
            run.font.subscript = True
        if fmt["sup"]:
            run.font.superscript = True
        if fmt["font"]:
            run.font.name = fmt["font"]
        if fmt["size"]:
            run.font.size = Pt(max(6.0, min(72.0, fmt["size"])))
        if fmt["color"]:
            r, g, b = _hex_to_rgb_tuple(fmt["color"])
            run.font.color.rgb = RGBColor(r, g, b)


def export_word_document(html_content: str, fmt: str = "docx", page_size: str = "A4", orientation: str = "portrait") -> Tuple[bytes, str, str]:
    """Exports Word HTML content to docx, pdf, html, md, or txt."""
    fmt = (fmt or "docx").lower()
    if fmt == "docx":
        doc = docx.Document()
        sec = doc.sections[0]
        if page_size == "Letter":
            sec.page_width, sec.page_height = Inches(8.5), Inches(11.0)
        elif page_size == "Legal":
            sec.page_width, sec.page_height = Inches(8.5), Inches(14.0)
        else:
            sec.page_width, sec.page_height = Inches(8.27), Inches(11.69)
        if orientation == "landscape":
            sec.page_width, sec.page_height = sec.page_height, sec.page_width

        parser = _WordHTMLToDocxParser(doc)
        parser.feed(html_content or "<p></p>")
        buf = io.BytesIO()
        doc.save(buf)
        return buf.getvalue(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"

    if fmt == "pdf":
        pw, ph = (612, 792) if page_size == "Letter" else ((612, 1008) if page_size == "Legal" else (595, 842))
        if orientation == "landscape":
            pw, ph = ph, pw
        styled_html = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
body {{ font-family: Helvetica, Arial, sans-serif; font-size: 11pt; line-height: 1.5; color: #0F172A; }}
h1 {{ font-size: 20pt; margin: 14pt 0 6pt; color: #0F172A; }}
h2 {{ font-size: 15pt; margin: 12pt 0 5pt; color: #1E293B; }}
h3 {{ font-size: 12.5pt; margin: 10pt 0 4pt; color: #334155; }}
p {{ margin: 0 0 7pt; }}
table {{ border-collapse: collapse; width: 100%; margin: 10pt 0; }}
th, td {{ border: 1px solid #CBD5E1; padding: 5pt 7pt; text-align: left; }}
th {{ background: #F1F5F9; font-weight: bold; }}
blockquote {{ border-left: 3pt solid #1558C9; padding-left: 10pt; color: #475569; margin: 8pt 0; }}
code {{ font-family: Courier, monospace; background: #F1F5F9; padding: 1pt 3pt; }}
</style></head><body>{html_content}</body></html>"""
        return _render_html_to_pdf_bytes(styled_html, pw, ph), "application/pdf", ".pdf"

    if fmt == "html":
        full = f"<!DOCTYPE html><html><head><meta charset='utf-8'><title>Document</title></head><body>{html_content}</body></html>"
        return full.encode("utf-8"), "text/html", ".html"

    # Plain text or Markdown fallback
    plain = re.sub(r"<br\s*/?>", "\n", html_content or "", flags=re.I)
    plain = re.sub(r"</(p|h[1-6]|li|tr|div|blockquote)>", "\n", plain, flags=re.I)
    plain = re.sub(r"<[^>]+>", "", plain)
    plain = html.unescape(plain).strip()
    if fmt == "md":
        return plain.encode("utf-8"), "text/markdown", ".md"
    return plain.encode("utf-8"), "text/plain", ".txt"


# =====================================================================
# 4. EXCEL / SPREADSHEET ENGINE (.xlsx / .csv / .tsv)
# =====================================================================

def parse_spreadsheet(filename: str, raw: bytes) -> Dict[str, Any]:
    ext = os.path.splitext(filename or "")[1].lower()

    # CSV / TSV
    if ext in (".csv", ".tsv") or not raw[:4] == b"PK\x03\x04":
        text = raw.decode("utf-8-sig", errors="replace")
        delimiter = "\t" if ext == ".tsv" else ","
        if ext not in (".csv", ".tsv"):
            try:
                dialect = csv.Sniffer().sniff(text[:2048], delimiters=",\t;|")
                delimiter = dialect.delimiter
            except Exception:
                delimiter = ","
        reader = csv.reader(io.StringIO(text), delimiter=delimiter)
        cells: Dict[str, Any] = {}
        max_r, max_c = 0, 0
        for r_idx, row in enumerate(reader, start=1):
            max_r = max(max_r, r_idx)
            for c_idx, val in enumerate(row, start=1):
                max_c = max(max_c, c_idx)
                if val != "":
                    ref = f"{get_column_letter(c_idx)}{r_idx}"
                    num_val: Any = val
                    try:
                        if re.fullmatch(r"-?\d+", val.strip()):
                            num_val = int(val.strip())
                        elif re.fullmatch(r"-?\d+\.\d+", val.strip()):
                            num_val = float(val.strip())
                    except Exception:
                        pass
                    cells[ref] = {"v": num_val, "s": {"bold": r_idx == 1}}
        return {
            "category": "sheet",
            "filename": filename,
            "ext": ext or ".csv",
            "sheets": [
                {
                    "name": os.path.splitext(filename)[0][:28] or "Sheet1",
                    "rows": max(40, max_r + 15),
                    "cols": max(16, max_c + 6),
                    "cells": cells,
                    "colWidths": {},
                    "rowHeights": {},
                    "merges": [],
                    "frozenRows": 1 if max_r > 1 else 0,
                    "frozenCols": 0,
                }
            ],
        }

    # XLSX / XLSM via openpyxl
    wb_f = openpyxl.load_workbook(io.BytesIO(raw), data_only=False)
    wb_v = openpyxl.load_workbook(io.BytesIO(raw), data_only=True)
    sheets_out: List[Dict[str, Any]] = []

    for sname in wb_f.sheetnames:
        ws_f = wb_f[sname]
        ws_v = wb_v[sname]
        cells: Dict[str, Any] = {}

        for row in ws_f.iter_rows():
            for cell in row:
                val = cell.value
                cached = ws_v[cell.coordinate].value
                st_obj: Dict[str, Any] = {}

                if cell.font:
                    if cell.font.bold:
                        st_obj["bold"] = True
                    if cell.font.italic:
                        st_obj["italic"] = True
                    if cell.font.underline:
                        st_obj["underline"] = True
                    if cell.font.strike:
                        st_obj["strike"] = True
                    if cell.font.size:
                        st_obj["fontSize"] = float(cell.font.size)
                    if cell.font.name:
                        st_obj["fontFamily"] = cell.font.name
                    if cell.font.color and cell.font.color.type == "rgb":
                        c_hex = _argb_to_hex(cell.font.color.rgb)
                        if c_hex:
                            st_obj["color"] = c_hex

                if cell.fill and cell.fill.fill_type == "solid" and cell.fill.fgColor and cell.fill.fgColor.type == "rgb":
                    bg_hex = _argb_to_hex(cell.fill.fgColor.rgb)
                    if bg_hex and bg_hex != "#000000":
                        st_obj["bg"] = bg_hex

                if cell.alignment:
                    if cell.alignment.horizontal:
                        st_obj["align"] = cell.alignment.horizontal
                    if cell.alignment.vertical:
                        st_obj["valign"] = cell.alignment.vertical
                    if cell.alignment.wrap_text:
                        st_obj["wrap"] = True

                if cell.number_format and cell.number_format != "General":
                    st_obj["numFmt"] = cell.number_format

                if val is not None or st_obj:
                    entry: Dict[str, Any] = {}
                    if val is not None:
                        if isinstance(val, (int, float, bool)):
                            entry["v"] = val
                        else:
                            entry["v"] = str(val)
                    if cached is not None and isinstance(val, str) and val.startswith("="):
                        entry["cv"] = cached if isinstance(cached, (int, float, bool)) else str(cached)
                    if st_obj:
                        entry["s"] = st_obj
                    cells[cell.coordinate] = entry

        col_widths = {}
        for col_letter, dim in ws_f.column_dimensions.items():
            if dim.width:
                col_widths[col_letter] = round(float(dim.width) * 8.2, 1)

        row_heights = {}
        for r_idx, dim in ws_f.row_dimensions.items():
            if dim.height:
                row_heights[str(r_idx)] = round(float(dim.height) * 1.33, 1)

        merges = [str(m) for m in ws_f.merged_cells.ranges]
        frozen_rows, frozen_cols = 0, 0
        if ws_f.freeze_panes:
            try:
                fp_cell = ws_f[ws_f.freeze_panes]
                frozen_rows = max(0, fp_cell.row - 1)
                frozen_cols = max(0, fp_cell.column - 1)
            except Exception:
                pass

        sheets_out.append({
            "name": sname,
            "rows": max(50, (ws_f.max_row or 1) + 15),
            "cols": max(18, (ws_f.max_column or 1) + 6),
            "cells": cells,
            "colWidths": col_widths,
            "rowHeights": row_heights,
            "merges": merges,
            "frozenRows": frozen_rows,
            "frozenCols": frozen_cols,
        })

    return {
        "category": "sheet",
        "filename": filename,
        "ext": ".xlsx",
        "fontsUsed": sorted({
            cs["s"]["fontFamily"]
            for sh in sheets_out
            for cs in sh["cells"].values()
            if cs.get("s", {}).get("fontFamily")
        }),
        "sheets": sheets_out or [{"name": "Sheet1", "rows": 50, "cols": 18, "cells": {}, "colWidths": {}, "rowHeights": {}, "merges": [], "frozenRows": 0, "frozenCols": 0}],
    }


def export_spreadsheet(sheets: List[Dict[str, Any]], fmt: str = "xlsx", active_index: int = 0) -> Tuple[bytes, str, str]:
    fmt = (fmt or "xlsx").lower()
    if not sheets:
        sheets = [{"name": "Sheet1", "cells": {}}]

    if fmt in ("csv", "tsv"):
        delim = "\t" if fmt == "tsv" else ","
        sh = sheets[min(active_index, len(sheets) - 1)]
        cells = sh.get("cells", {})
        max_r, max_c = 1, 1
        parsed_coords: Dict[Tuple[int, int], Any] = {}
        for ref, cdata in cells.items():
            m = re.match(r"^([A-Z]+)(\d+)$", ref)
            if not m:
                continue
            col_str, r_num = m.group(1), int(m.group(2))
            c_num = 0
            for ch in col_str:
                c_num = c_num * 26 + (ord(ch) - 64)
            max_r = max(max_r, r_num)
            max_c = max(max_c, c_num)
            val = cdata.get("cv", cdata.get("v", ""))
            parsed_coords[(r_num, c_num)] = val
        out_io = io.StringIO()
        writer = csv.writer(out_io, delimiter=delim)
        for r in range(1, max_r + 1):
            writer.writerow([parsed_coords.get((r, c), "") for c in range(1, max_c + 1)])
        return out_io.getvalue().encode("utf-8-sig"), "text/csv" if fmt == "csv" else "text/tab-separated-values", f".{fmt}"

    if fmt == "json":
        return json.dumps(sheets, indent=2).encode("utf-8"), "application/json", ".json"

    if fmt == "pdf":
        sh = sheets[min(active_index, len(sheets) - 1)]
        cells = sh.get("cells", {})
        max_r, max_c = 1, 1
        grid: Dict[Tuple[int, int], Dict[str, Any]] = {}
        for ref, cdata in cells.items():
            m = re.match(r"^([A-Z]+)(\d+)$", ref)
            if not m:
                continue
            col_str, r_num = m.group(1), int(m.group(2))
            c_num = 0
            for ch in col_str:
                c_num = c_num * 26 + (ord(ch) - 64)
            max_r = max(max_r, r_num)
            max_c = max(max_c, c_num)
            grid[(r_num, c_num)] = cdata
        rows_html = ["<table><thead><tr><th></th>"]
        for c in range(1, max_c + 1):
            rows_html.append(f"<th>{get_column_letter(c)}</th>")
        rows_html.append("</tr></thead><tbody>")
        for r in range(1, max_r + 1):
            rows_html.append(f"<tr><td style='background:#F1F5F9;font-weight:bold;'>{r}</td>")
            for c in range(1, max_c + 1):
                cd = grid.get((r, c), {})
                val = html.escape(str(cd.get("cv", cd.get("v", ""))))
                st = cd.get("s", {})
                css = []
                if st.get("bold"):
                    css.append("font-weight:bold")
                if st.get("bg"):
                    css.append(f"background:{st['bg']}")
                if st.get("color"):
                    css.append(f"color:{st['color']}")
                if st.get("align"):
                    css.append(f"text-align:{st['align']}")
                rows_html.append(f"<td style='{';'.join(css)}'>{val}</td>")
            rows_html.append("</tr>")
        rows_html.append("</tbody></table>")
        html_doc = f"""<!DOCTYPE html><html><head><meta charset="utf-8"><style>
body {{ font-family: Helvetica, Arial, sans-serif; font-size: 9pt; }}
h2 {{ margin: 0 0 8pt; font-size: 13pt; }}
table {{ border-collapse: collapse; width: 100%; }}
th, td {{ border: 1px solid #CBD5E1; padding: 3pt 5pt; }}
th {{ background: #E2E8F0; font-weight: bold; }}
</style></head><body><h2>{html.escape(sh.get('name', 'Sheet1'))}</h2>{''.join(rows_html)}</body></html>"""
        return _render_html_to_pdf_bytes(html_doc, 842, 595, 28), "application/pdf", ".pdf"

    # XLSX Export
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    for sh in sheets:
        ws = wb.create_sheet(title=(sh.get("name") or "Sheet1")[:31])
        for ref, cdata in (sh.get("cells") or {}).items():
            cell = ws[ref]
            val = cdata.get("v")
            if val is not None:
                cell.value = val
            st = cdata.get("s") or {}
            if any(k in st for k in ("bold", "italic", "underline", "strike", "fontSize", "fontFamily", "color")):
                c_rgb = None
                if st.get("color"):
                    r, g, b = _hex_to_rgb_tuple(st["color"])
                    c_rgb = f"FF{r:02X}{g:02X}{b:02X}"
                cell.font = Font(
                    name=st.get("fontFamily") or "Calibri",
                    size=st.get("fontSize") or 11,
                    bold=bool(st.get("bold")),
                    italic=bool(st.get("italic")),
                    underline="single" if st.get("underline") else None,
                    strike=bool(st.get("strike")),
                    color=c_rgb,
                )
            if st.get("bg"):
                r, g, b = _hex_to_rgb_tuple(st["bg"])
                cell.fill = PatternFill(start_color=f"FF{r:02X}{g:02X}{b:02X}", end_color=f"FF{r:02X}{g:02X}{b:02X}", fill_type="solid")
            if any(k in st for k in ("align", "valign", "wrap")):
                cell.alignment = Alignment(
                    horizontal=st.get("align") or "general",
                    vertical=st.get("valign") or "center",
                    wrap_text=bool(st.get("wrap")),
                )
            if st.get("border"):
                thin = Side(border_style="thin", color="FF64748B")
                if st["border"] == "all":
                    cell.border = Border(left=thin, right=thin, top=thin, bottom=thin)
                elif st["border"] == "bottom":
                    cell.border = Border(bottom=thin)
            if st.get("numFmt"):
                cell.number_format = st["numFmt"]

        for col_letter, px_w in (sh.get("colWidths") or {}).items():
            ws.column_dimensions[col_letter].width = max(4.0, round(float(px_w) / 8.2, 2))
        for r_idx, px_h in (sh.get("rowHeights") or {}).items():
            ws.row_dimensions[int(r_idx)].height = max(12.0, round(float(px_h) / 1.33, 2))
        for m_range in sh.get("merges") or []:
            try:
                ws.merge_cells(m_range)
            except Exception:
                pass
        fr, fc = int(sh.get("frozenRows") or 0), int(sh.get("frozenCols") or 0)
        if fr or fc:
            ws.freeze_panes = f"{get_column_letter(fc + 1)}{fr + 1}"

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx"


# =====================================================================
# 5. POWERPOINT / SLIDES ENGINE (.pptx)
# =====================================================================

def _extract_bg_from_part(part_obj) -> Tuple[Optional[str], Optional[str]]:
    """Extracts (bg_hex, bg_image_data_url) from a slide, layout, or master."""
    bg_hex: Optional[str] = None
    bg_img: Optional[str] = None
    try:
        bg = part_obj.background
        fill = bg.fill
        if fill.type is not None and fill.fore_color and fill.fore_color.rgb:
            bg_hex = "#" + str(fill.fore_color.rgb)
    except Exception:
        pass
    try:
        # Check XML for blipFill background image
        bg_el = part_obj._element.find(".//{http://schemas.openxmlformats.org/presentationml/2006/main}bg")
        if bg_el is not None:
            blip = bg_el.find(".//{http://schemas.openxmlformats.org/drawingml/2006/main}blip")
            if blip is not None:
                rid = blip.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed")
                if rid and rid in part_obj.part.rels:
                    rel = part_obj.part.rels[rid]
                    blob = rel.target_part.blob
                    ctype = rel.target_part.content_type or "image/png"
                    bg_img = f"data:{ctype};base64,{base64.b64encode(blob).decode('ascii')}"
    except Exception:
        pass
    return bg_hex, bg_img


def _extract_pptx_theme_fonts(prs) -> Tuple[Optional[str], Optional[str]]:
    """Extracts (major_font, minor_font) from presentation slide master theme XML."""
    try:
        for master in prs.slide_masters:
            for rel in master.part.rels.values():
                if "theme" in rel.reltype:
                    txt = rel.target_part.blob.decode("utf-8", errors="ignore")
                    m_maj = re.search(r"<a:majorFont>.*?<a:latin[^>]*typeface=\"([^\"]+)\"", txt, re.S)
                    m_min = re.search(r"<a:minorFont>.*?<a:latin[^>]*typeface=\"([^\"]+)\"", txt, re.S)
                    return (m_maj.group(1) if m_maj else None), (m_min.group(1) if m_min else None)
    except Exception:
        pass
    return None, None


def _extract_fill_opacity(el) -> float:
    """Extracts 0.0..1.0 alpha/opacity from OOXML solidFill/blip if present."""
    try:
        ns_a = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
        for tag in ("alpha", "alphaModFix"):
            node = el.find(f".//{ns_a}{tag}")
            if node is not None:
                val = node.get("val") or node.get("amt")
                if val is not None:
                    return max(0.05, min(1.0, int(val) / 100000.0))
    except Exception:
        pass
    return 1.0


def _extract_pptx_shape(
    shape,
    prefix_id: str,
    elements: List[Dict[str, Any]],
    offset_x: float = 0.0,
    offset_y: float = 0.0,
    theme_fonts: Tuple[Optional[str], Optional[str]] = (None, None),
    fonts_used: Optional[set] = None,
):
    """Recursively extracts shapes, groups, pictures, tables, and rich textboxes from a pptx shape."""
    # Group shape (MSO_SHAPE_TYPE.GROUP == 6)
    if getattr(shape, "shape_type", None) == 6 or hasattr(shape, "shapes"):
        try:
            for c_idx, child in enumerate(shape.shapes):
                _extract_pptx_shape(child, f"{prefix_id}_g{c_idx}", elements, offset_x, offset_y, theme_fonts, fonts_used)
            return
        except Exception:
            pass

    x = round(_emu_to_px(getattr(shape, "left", 0), 0) + offset_x, 2)
    y = round(_emu_to_px(getattr(shape, "top", 0), 0) + offset_y, 2)
    w = max(12.0, _emu_to_px(getattr(shape, "width", 0), 120))
    h = max(12.0, _emu_to_px(getattr(shape, "height", 0), 40))
    rot = float(getattr(shape, "rotation", 0) or 0)
    opacity = _extract_fill_opacity(shape._element)

    # Picture or Picture Placeholder
    try:
        if getattr(shape, "shape_type", None) == 13 or (hasattr(shape, "image") and shape.image is not None):
            blob = shape.image.blob
            ctype = shape.image.content_type or "image/png"
            # Convert WMF/EMF or TIFF to PNG if possible so browsers render cleanly
            if "wmf" in ctype or "emf" in ctype or "tiff" in ctype:
                try:
                    pil_im = Image.open(io.BytesIO(blob))
                    out_b = io.BytesIO()
                    pil_im.save(out_b, format="PNG")
                    blob = out_b.getvalue()
                    ctype = "image/png"
                except Exception:
                    pass
            img_b64 = base64.b64encode(blob).decode("ascii")
            elements.append({
                "id": prefix_id,
                "type": "image",
                "x": x, "y": y, "w": w, "h": h, "rotation": rot,
                "opacity": opacity,
                "src": f"data:{ctype};base64,{img_b64}",
            })
            return
    except Exception:
        pass

    # Table
    if getattr(shape, "has_table", False):
        try:
            tbl_rows = []
            for row in shape.table.rows:
                tbl_rows.append([cell.text or "" for cell in row.cells])
            elements.append({
                "id": prefix_id,
                "type": "table",
                "x": x, "y": y, "w": w, "h": h, "rotation": rot,
                "rows": tbl_rows,
            })
            return
        except Exception:
            pass

    fill_hex = "transparent"
    stroke_hex = "transparent"
    try:
        if shape.fill.type is not None and shape.fill.fore_color and shape.fill.fore_color.rgb:
            fill_hex = "#" + str(shape.fill.fore_color.rgb)
    except Exception:
        pass
    try:
        if shape.line.fill.type is not None and shape.line.color and shape.line.color.rgb:
            stroke_hex = "#" + str(shape.line.color.rgb)
    except Exception:
        pass

    text_val = ""
    rich_html = ""
    font_size = 18.0
    color_hex = "#0F172A"
    bold = False
    italic = False
    align = "left"
    v_align = "top"
    maj_font, min_font = theme_fonts
    is_title_ph = False
    try:
        if getattr(shape, "is_placeholder", False) and "title" in str(shape.placeholder_format.type).lower():
            is_title_ph = True
    except Exception:
        pass
    font_family = _clean_font_name(maj_font if is_title_ph else min_font) or "Calibri"

    def _run_font(r_obj) -> str:
        raw_fn = r_obj.font.name
        if raw_fn == "+mj-lt" and maj_font:
            return maj_font
        if raw_fn == "+mn-lt" and min_font:
            return min_font
        if _clean_font_name(raw_fn):
            return _clean_font_name(raw_fn)
        try:
            rPr = r_obj._r.find("{http://schemas.openxmlformats.org/drawingml/2006/main}rPr")
            if rPr is not None:
                latin = rPr.find("{http://schemas.openxmlformats.org/drawingml/2006/main}latin")
                if latin is not None:
                    tf = latin.get("typeface")
                    if tf == "+mj-lt" and maj_font:
                        return maj_font
                    if tf == "+mn-lt" and min_font:
                        return min_font
                    if _clean_font_name(tf):
                        return _clean_font_name(tf)
        except Exception:
            pass
        return font_family

    if getattr(shape, "has_text_frame", False):
        try:
            va_str = str(shape.text_frame.vertical_anchor or "").lower()
            if "middle" in va_str:
                v_align = "middle"
            elif "bottom" in va_str:
                v_align = "bottom"
        except Exception:
            pass

        paras = list(shape.text_frame.paragraphs)
        text_val = "\n".join(p.text or "" for p in paras).strip()
        p_html_parts: List[str] = []
        first_run_captured = False

        for p_idx, p in enumerate(paras):
            p_align = "left"
            if p.alignment == PP_ALIGN.CENTER:
                p_align = "center"
            elif p.alignment == PP_ALIGN.RIGHT:
                p_align = "right"
            elif p.alignment == PP_ALIGN.JUSTIFY:
                p_align = "justify"
            if p_idx == 0:
                align = p_align

            # Check bullet character or auto-numbering in pPr
            bullet_prefix = ""
            try:
                ns_a = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
                pPr = p._p.find(f"{ns_a}pPr")
                if pPr is not None:
                    buChar = pPr.find(f"{ns_a}buChar")
                    buAuto = pPr.find(f"{ns_a}buAutoNum")
                    if buChar is not None and buChar.get("char"):
                        bullet_prefix = f"{html.escape(buChar.get('char'))} "
                    elif buAuto is not None:
                        bullet_prefix = f"{p_idx + 1}. "
            except Exception:
                pass

            run_htmls: List[str] = []
            for r in p.runs:
                r_txt = r.text or ""
                if not r_txt:
                    continue
                rf = _run_font(r)
                if fonts_used is not None and rf:
                    fonts_used.add(rf)
                r_size = round(r.font.size.pt, 1) if r.font.size else font_size
                r_color = color_hex
                try:
                    if r.font.color and r.font.color.rgb:
                        r_color = "#" + str(r.font.color.rgb)
                except Exception:
                    pass
                r_bold = bool(r.font.bold)
                r_italic = bool(r.font.italic)
                r_under = bool(r.font.underline)

                if not first_run_captured and r_txt.strip():
                    first_run_captured = True
                    font_size = r_size
                    font_family = rf
                    color_hex = r_color
                    bold = r_bold
                    italic = r_italic

                st_list = [
                    f"font-family:'{html.escape(rf)}',sans-serif",
                    f"font-size:{r_size}pt",
                    f"color:{r_color}",
                ]
                if r_bold:
                    st_list.append("font-weight:700")
                if r_italic:
                    st_list.append("font-style:italic")
                if r_under:
                    st_list.append("text-decoration:underline")
                run_htmls.append(f'<span style="{";".join(st_list)}">{html.escape(r_txt)}</span>')

            if not run_htmls and (p.text or "").strip():
                run_htmls.append(html.escape(p.text))
            p_inner = (bullet_prefix + "".join(run_htmls)) or "<br>"
            p_html_parts.append(f'<p style="margin:0 0 4px;text-align:{p_align};">{p_inner}</p>')

        rich_html = "".join(p_html_parts)

    if fonts_used is not None and font_family and text_val:
        fonts_used.add(font_family)

    # Skip completely empty invisible placeholders
    if not text_val and fill_hex == "transparent" and stroke_hex == "transparent":
        return

    shape_kind = "text" if (getattr(shape, "has_text_frame", False) and fill_hex == "transparent" and stroke_hex == "transparent") else "rect"
    try:
        st_str = str(shape.auto_shape_type or "").lower()
        if "oval" in st_str:
            shape_kind = "circle"
        elif "triangle" in st_str:
            shape_kind = "triangle"
        elif "round" in st_str:
            shape_kind = "roundRect"
        elif "arrow" in st_str:
            shape_kind = "arrow"
    except Exception:
        pass

    elements.append({
        "id": prefix_id,
        "type": shape_kind,
        "x": x, "y": y, "w": w, "h": h, "rotation": rot,
        "opacity": opacity,
        "text": text_val,
        "richHtml": rich_html,
        "fontSize": font_size,
        "fontFamily": font_family,
        "color": color_hex,
        "bold": bold,
        "italic": italic,
        "align": align,
        "vAlign": v_align,
        "fill": fill_hex,
        "stroke": stroke_hex,
    })


def parse_presentation(filename: str, raw: bytes) -> Dict[str, Any]:
    prs = pptx.Presentation(io.BytesIO(raw))
    sw = _emu_to_px(prs.slide_width, 960.0)
    sh = _emu_to_px(prs.slide_height, 540.0)
    theme_fonts = _extract_pptx_theme_fonts(prs)
    fonts_used: set[str] = set()
    for tf in theme_fonts:
        if _clean_font_name(tf):
            fonts_used.add(_clean_font_name(tf))
    slides_out: List[Dict[str, Any]] = []

    for idx, slide in enumerate(prs.slides, start=1):
        # Cascade background: slide -> layout -> master
        s_bg, s_img = _extract_bg_from_part(slide)
        l_bg, l_img = _extract_bg_from_part(slide.slide_layout)
        m_bg, m_img = _extract_bg_from_part(slide.slide_layout.slide_master)
        bg_color = s_bg or l_bg or m_bg or "#FFFFFF"
        bg_image = s_img or l_img or m_img

        notes_text = ""
        try:
            if slide.has_notes_slide and slide.notes_slide.notes_text_frame:
                notes_text = slide.notes_slide.notes_text_frame.text or ""
        except Exception:
            pass

        elements: List[Dict[str, Any]] = []

        # Respect showMasterSp="0" on slide and layout
        show_master_on_slide = slide._element.get("showMasterSp") != "0"
        show_master_on_layout = slide.slide_layout._element.get("showMasterSp") != "0"

        if show_master_on_slide and show_master_on_layout:
            try:
                for m_idx, shp in enumerate(slide.slide_layout.slide_master.shapes):
                    if not getattr(shp, "is_placeholder", False):
                        _extract_pptx_shape(shp, f"el_{idx}_m{m_idx}", elements, 0.0, 0.0, theme_fonts, fonts_used)
            except Exception:
                pass
        if show_master_on_slide:
            try:
                for l_idx, shp in enumerate(slide.slide_layout.shapes):
                    if not getattr(shp, "is_placeholder", False):
                        _extract_pptx_shape(shp, f"el_{idx}_l{l_idx}", elements, 0.0, 0.0, theme_fonts, fonts_used)
            except Exception:
                pass

        # 2. Slide's own shapes
        for s_idx, shape in enumerate(slide.shapes):
            _extract_pptx_shape(shape, f"el_{idx}_{s_idx}", elements, 0.0, 0.0, theme_fonts, fonts_used)

        slides_out.append({
            "id": f"slide_{idx}",
            "bg": bg_color,
            "bgImage": bg_image,
            "notes": notes_text,
            "elements": elements,
        })

    return {
        "category": "slides",
        "filename": filename,
        "ext": ".pptx",
        "width": sw,
        "height": sh,
        "fontsUsed": sorted(fonts_used),
        "slides": slides_out or [{"id": "slide_1", "bg": "#0F172A", "notes": "", "elements": []}],
    }


def export_presentation(slides: List[Dict[str, Any]], width: float = 960.0, height: float = 540.0, fmt: str = "pptx") -> Tuple[bytes, str, str]:
    fmt = (fmt or "pptx").lower()
    if fmt == "pdf":
        doc = pymupdf.open()
        for sl in slides:
            page = doc.new_page(width=width, height=height)
            bg = _hex_to_rgb_tuple(sl.get("bg") or "#FFFFFF", (255, 255, 255))
            page.draw_rect(pymupdf.Rect(0, 0, width, height), fill=tuple(c / 255.0 for c in bg), color=None)
            for el in sl.get("elements") or []:
                x, y, w, h = float(el.get("x", 0)), float(el.get("y", 0)), float(el.get("w", 100)), float(el.get("h", 40))
                rect = pymupdf.Rect(x, y, x + w, y + h)
                etype = el.get("type", "text")
                if etype == "image" and el.get("src", "").startswith("data:image/"):
                    try:
                        b64 = el["src"].split(";base64,", 1)[1]
                        page.insert_image(rect, stream=base64.b64decode(b64))
                    except Exception:
                        pass
                    continue
                fill = el.get("fill")
                stroke = el.get("stroke")
                f_rgb = tuple(c / 255.0 for c in _hex_to_rgb_tuple(fill)) if (fill and fill != "transparent") else None
                s_rgb = tuple(c / 255.0 for c in _hex_to_rgb_tuple(stroke)) if (stroke and stroke != "transparent") else None
                if f_rgb or s_rgb:
                    if etype == "circle":
                        page.draw_oval(rect, fill=f_rgb, color=s_rgb, width=1.5)
                    else:
                        page.draw_rect(rect, fill=f_rgb, color=s_rgb, width=1.5)
                txt = el.get("text") or ""
                if txt:
                    tc = tuple(c / 255.0 for c in _hex_to_rgb_tuple(el.get("color") or "#0F172A"))
                    fs = float(el.get("fontSize") or 18)
                    al = {"left": 0, "center": 1, "right": 2}.get(el.get("align", "left"), 0)
                    page.insert_textbox(rect, txt, fontsize=fs, color=tc, align=al)
        buf = io.BytesIO()
        doc.save(buf, garbage=3, deflate=True)
        doc.close()
        return buf.getvalue(), "application/pdf", ".pdf"

    # PPTX Export
    prs = pptx.Presentation()
    prs.slide_width = _px_to_emu(width)
    prs.slide_height = _px_to_emu(height)
    blank_layout = prs.slide_layouts[6]

    shape_map = {
        "rect": MSO_SHAPE.RECTANGLE,
        "roundRect": MSO_SHAPE.ROUNDED_RECTANGLE,
        "circle": MSO_SHAPE.OVAL,
        "triangle": MSO_SHAPE.ISOSCELES_TRIANGLE,
        "arrow": MSO_SHAPE.RIGHT_ARROW,
    }

    for sl in slides:
        slide = prs.slides.add_slide(blank_layout)
        bg = sl.get("bg")
        if bg and bg != "transparent":
            r, g, b = _hex_to_rgb_tuple(bg, (255, 255, 255))
            slide.background.fill.solid()
            slide.background.fill.fore_color.rgb = PptxRGBColor(r, g, b)

        if sl.get("notes"):
            try:
                slide.notes_slide.notes_text_frame.text = str(sl["notes"])
            except Exception:
                pass

        for el in sl.get("elements") or []:
            x = _px_to_emu(el.get("x", 40))
            y = _px_to_emu(el.get("y", 40))
            w = _px_to_emu(max(20, el.get("w", 200)))
            h = _px_to_emu(max(20, el.get("h", 50)))
            etype = el.get("type", "text")

            if etype == "image" and el.get("src", "").startswith("data:image/"):
                try:
                    b64 = el["src"].split(";base64,", 1)[1]
                    slide.shapes.add_picture(io.BytesIO(base64.b64decode(b64)), x, y, w, h)
                except Exception:
                    pass
                continue

            if etype in shape_map:
                shp = slide.shapes.add_shape(shape_map[etype], x, y, w, h)
                fill = el.get("fill")
                if fill and fill != "transparent":
                    r, g, b = _hex_to_rgb_tuple(fill)
                    shp.fill.solid()
                    shp.fill.fore_color.rgb = PptxRGBColor(r, g, b)
                else:
                    shp.fill.background()
                stroke = el.get("stroke")
                if stroke and stroke != "transparent":
                    r, g, b = _hex_to_rgb_tuple(stroke)
                    shp.line.color.rgb = PptxRGBColor(r, g, b)
                else:
                    shp.line.fill.background()
            else:
                shp = slide.shapes.add_textbox(x, y, w, h)

            if el.get("rotation"):
                shp.rotation = float(el["rotation"])

            if el.get("text"):
                tf = shp.text_frame
                tf.word_wrap = True
                tf.text = str(el["text"])
                for p in tf.paragraphs:
                    al_map = {"center": PP_ALIGN.CENTER, "right": PP_ALIGN.RIGHT, "left": PP_ALIGN.LEFT}
                    p.alignment = al_map.get(el.get("align", "left"), PP_ALIGN.LEFT)
                    for run in p.runs:
                        run.font.size = PptxPt(float(el.get("fontSize") or 18))
                        if el.get("fontFamily"):
                            run.font.name = el["fontFamily"]
                        run.font.bold = bool(el.get("bold"))
                        run.font.italic = bool(el.get("italic"))
                        r, g, b = _hex_to_rgb_tuple(el.get("color") or "#0F172A")
                        run.font.color.rgb = PptxRGBColor(r, g, b)

    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue(), "application/vnd.openxmlformats-officedocument.presentationml.presentation", ".pptx"
