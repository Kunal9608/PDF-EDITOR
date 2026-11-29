# ORBIT Studio
### *"Every Format. One Studio. Microsoft-Grade & Beyond."*

[![Python](https://img.shields.io/badge/Python-3.11+-1558C9.svg)](https://python.org)
[![FastAPI](https://img.shields.io/badge/FastAPI-Stateless-1558C9.svg)](https://fastapi.tiangolo.com)
[![HTML5](https://img.shields.io/badge/Frontend-Pure_HTML5_&_JS-D4FF24.svg)](https://developer.mozilla.org)
[![PyMuPDF](https://img.shields.io/badge/PyMuPDF-2.1-1558C9.svg)](https://pymupdf.readthedocs.io)
[![Privacy](https://img.shields.io/badge/Storage-Zero--DB_IndexedDB-D4FF24.svg)](#)

**ORBIT Studio** is a unified, privacy-first, AI-native **Universal Document & Office Workbench** built with a **Void Black (`#030407`) + Cobalt Blue (`#1558C9`) + Acid Lime (`#D4FF24`)** design system.

Drop or create **PDFs, Word (`.docx`, `.md`, `.html`, `.txt`), Excel / Data (`.xlsx`, `.csv`, `.tsv`), PowerPoint (`.pptx`), Images, or Code (`.json`, `.py`, `.sql`, etc.)** — ORBIT automatically detects the true file format via magic bytes + structure sniffing and launches the matching studio with **zero server-side document persistence** (everything is stored locally in your browser's IndexedDB Vault).

---

## 🌟 Unified Studios

### 1. ORBIT PDF Studio (`.pdf`, Images → PDF)
- **Native Stream Editing**: Click any text span to edit inline, move, corner-scale, or rotate with automatic font, weight, paper grain, and ink blur matching.
- **Neural OCR**: Windows Native OCR (`winocr`) + Tesseract fallback for scanned documents and phone photos.
- **Vector & Security Tools**: Freehand ink, highlights, underlines, sticky notes, signatures, rubber stamps, QR codes, watermarks, page numbers, split/merge/rotate/compress, and permanent cryptographic redaction.
- **Isolated Document Zoom**: `Ctrl + Wheel`, `Ctrl + +` / `-` / `0`, or statusbar controls zoom **only** the PDF sheet.

### 2. ORBIT Word Studio (`.docx`, `.md`, `.html`, `.txt`, `.rtf`)
- **MS Word-Grade Tabbed Ribbon**:
  - **Home**: Font Family (with dynamic Google Fonts & document font auto-loader), Font Size, Bold/Italic/Underline/Strikethrough/Sub/Superscript, Text & Highlight colors, Styles (`Normal`, `Heading 1–4`, `Quote`, `Code`), Alignment, Lists, Indent/Outdent, Find & Replace.
  - **Insert**: Tables, Images, Hyperlinks, Dividers, Page Breaks, Callout Boxes, Date & Time.
  - **Layout**: Page Size (`A4`, `Letter`, `Legal`), Portrait/Landscape, Margins (`Normal`, `Narrow`, `Wide`), 1–2 Columns.
  - **Review & AI**: Live Word/Char/Read-Time stats + inline **ORBIT AI** (Fix Grammar, Polish & Rewrite, Summarize, Translate).
  - **View**: Light/Dark Paper toggle, Navigation Outline sidebar, and isolated document zoom (`50%–250%`).
- **Export**: `.docx`, `.pdf`, `.md`, `.html`, `.txt`.

### 3. ORBIT Sheet / Excel Studio (`.xlsx`, `.xlsm`, `.csv`, `.tsv`)
- **Live Excel Formula Engine**: Evaluates `SUM`, `AVERAGE`, `COUNT`, `COUNTA`, `MIN`, `MAX`, `IF`, `ROUND`, `ABS`, `SQRT`, `POWER`, `MOD`, `CONCAT`, `UPPER`, `LOWER`, `TRIM`, `LEN`, `TODAY`, `NOW`, cell ranges (`A1:D10`), and arithmetic expressions (sandboxed against arbitrary code execution).
- **Spreadsheet Tools**: Name Box + `fx` Formula Bar, Multi-Sheet tabs (add/rename), Cell formatting (fonts, colors, fills, borders, alignment, wrap, currency `₹`/`$`, percent), AutoSum (`Σ`), Sort A→Z / Z→A, Freeze Top Row, Bar & Line Chart generator, keyboard navigation (`Arrows`, `Tab`, `Enter`, `F2`, `Delete`), live `COUNT / SUM / AVG / MIN / MAX` status bar, and isolated grid zoom.
- **Export**: `.xlsx`, `.csv`, `.pdf`, `.json`.

### 4. ORBIT Slides / PowerPoint Studio (`.pptx`)
- **High-Fidelity PPTX Parser**: Preserves slide master/layout cascade, background images, opacity/watermarks (`alpha`/`alphaModFix`), `showMasterSp`, group shapes, tables, and per-run rich text formatting (colors, bold/italic, bullets `❖`, alignment).
- **7-Tab PowerPoint Ribbon**: **Home** (Layouts, New/Duplicate/Delete Slide, `+ Text`, `+ Image`, `+ Shape`, `+ Table`, Font/Size/`A+`/`A-`, Formatting, Bullets), **Insert**, **Design** (Themes, BG Color/Image, `16:9` / `4:3`), **Transitions**, **Animations**, **Review & AI** (AI Polish, Deck Summary, Grammar, Translate), and **View** + **Fullscreen Presenter (`F5`)**.
- **Real Scaled Slide Thumbnails**, **Right Slide Editor Inspector**, **Speaker Notes**, and isolated stage zoom.
- **Export**: `.pptx`, `.pdf`.

### 5. ORBIT Code / Structured Text Studio (`.json`, `.xml`, `.yaml`, `.py`, `.js`, `.ts`, `.sql`, etc.)
- Line-numbered editor with JSON Pretty-Print, Minify, Word Wrap, Copy, Download, and isolated font zoom.

---

## 🤖 Dual-Model ORBIT AI
Powered by environment-configured endpoints (`.env`, never hardcoded):
- **Primary**: Groq (`GROQ_API_KEY`)
- **Secondary Fallback**: NVIDIA Nemotron (`NVIDIA_API_KEY`)

---

## 🎨 Design System

| Token | Hex / Value | Usage |
|---|---|---|
| **Void Black** | `#030407` | Primary app canvas & deep background |
| **Shell / Surface** | `#07090F` / `#0C1018` | Topbar, ribbons, sidebars, cards |
| **Elevated Surface** | `#121826` / `#182135` | Inputs, dropdowns, hover states |
| **Cobalt Blue** | `#1558C9` | Primary brand accent, active tabs, AI & action buttons |
| **Acid Lime** | `#D4FF24` | Primary CTAs, active selection rings, sync/HUD highlights |
| **Primary / Secondary Text** | `#F3F6FC` / `#9AA5BC` | High-contrast UI typography |

---

## 🛡️ Security & Privacy Architecture
- **Zero-DB Local Vault**: Documents live in browser IndexedDB (`orbit_pdf_private_vault_v2`); backend `/api/stateless/*` and `/api/office/*` process files transiently in memory/temp dirs.
- **Upload & Header Hardening**: Upload size capped via `MAX_UPLOAD_SIZE_MB`; `Content-Disposition` filenames sanitized against path traversal and CRLF injection.
- **XSS & Formula Sandboxing**: Uploaded HTML files are sanitized (`<script>`, `<iframe>`, `on*=` attributes, and `javascript:` URIs stripped); Sheet formula evaluator strictly whitelists math/boolean tokens.
- **Security Headers**: `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, and `Referrer-Policy: strict-origin-when-cross-origin` enforced on all responses.
- **Secrets Management**: All API keys live strictly in `.env` (excluded via `.gitignore`).

---

## ⚡ Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl + Z` / `Cmd + Z` | Undo (PDF, Word, Sheet, Slides) |
| `Ctrl + Y` / `Ctrl + Shift + Z` | Redo |
| `Ctrl + Wheel` / `Ctrl + +` / `Ctrl + -` | Zoom **Document Only** (never browser UI) |
| `Ctrl + 0` | Reset Document Zoom to 100% |
| `F2` / `Enter` / `Arrows` / `Tab` | Navigate & edit cells (Sheet Studio) |
| `V / T / A / D / H / U / N / R` | Quick PDF tool switching |

---

## 🚀 Quick Start

```powershell
python main.py
```
Starts the FastAPI server and opens **ORBIT Studio** at `http://127.0.0.1:8000`.

---

## 🧪 Automated Tests

```powershell
python -m pytest backend/tests/test_office_engine.py -v
```
Verifies Word (`.docx` + PDF), Excel/CSV (`.xlsx`/`.csv` + PDF), PowerPoint (`.pptx` rich runs + PDF), Code/Markdown auto-detection, and Security (headers, XSS sanitization, filename sanitization).
