# ORBIT PDF Studio
### *"Every Element. Fully Editable."*

[![Python](https://img.shields.io/badge/Python-3.10+-blue.svg)](https://python.org)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115-009688.svg)](https://fastapi.tiangolo.com)
[![React](https://img.shields.io/badge/React-19-61DAFB.svg)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6.svg)](https://www.typescriptlang.org)
[![Vite](https://img.shields.io/badge/Vite-6.0-646CFF.svg)](https://vitejs.dev)
[![TailwindCSS](https://img.shields.io/badge/TailwindCSS-v4-38B2AC.svg)](https://tailwindcss.com)
[![PyMuPDF](https://img.shields.io/badge/PyMuPDF-1.24-red.svg)](https://pymupdf.readthedocs.io)

**ORBIT PDF** is a professional-grade, AI-native PDF editing studio that combines the deep editing power of Adobe Acrobat, the design precision and layer control of Figma, the simplicity of Linear, and the speed of modern desktop software.

Designed with an ultra-clean **Dark-and-Orange visual identity** (`#0B0B0D` canvas with `#FF6A00` accents), ORBIT PDF treats PDFs as rich hierarchical document models rather than flat raster images.

---

## 🌟 Key Features

### 1. Genuine Native PDF Text Editing (Core Engine)
- **Direct Object Interaction**: Click directly on any text block, heading, paragraph, or individual line.
- **True Content Stream Modification**: Unlike primitive web tools that place white rectangle boxes over text, ORBIT PDF applies true cryptographic PDF stream wiping (`apply_redactions`) and baseline-exact typographic re-insertion (`insert_text`).
- **Typography Matching**: Automatically extracts and matches font family, font size, font weight, color (RGB), character bounds, line bounds, and baseline alignment.
- **Multi-line & Reflow Preservation**: Preserves nearby elements and page margins when modifying text.

### 2. Intelligent Scanned PDF OCR Detection
- **Instant Scan Analysis**: Detects whether uploaded documents are pure vector text or scanned page images.
- **Windows Native OCR & Tesseract**: Integrates `winocr` (Windows Media OCR) and Tesseract OCR to extract searchable text, bounding boxes, and words from scanned documents directly into editable text objects.

### 3. Visual Page Organizer
- **Interactive Thumbnails**: Real-time thumbnail preview for every page with live render updates.
- **Page Transformations**: Rotate clockwise/counter-clockwise ($90^\circ, 180^\circ, 270^\circ$), delete pages, duplicate pages, reorder via visual buttons, and insert blank pages.

### 4. Figma-Inspired Inspector & Layer Hierarchy
- **Context-Aware Inspector**: Shows typography controls (Font Family, Size, Bold, Italic, Color presets, Alignment), object dimensions ($X, Y, W, H$), and page actions.
- **Document Outline & Layers**: Hierarchical tree navigation (`Document -> Pages -> TextBlocks -> Spans -> Images`).
- **Snapping & Alignment**: Precision handles for resizing and dragging elements.

### 5. True Security Redaction
- **Permanent Data Purge**: Irreversibly obliterates sensitive data from underlying PDF content streams, text indices, and metadata.
- **Blackout & Overlay Styling**: Renders certified redaction blocks over target coordinates.

### 6. Vector Shapes & Image Tools
- **Annotations & Shapes**: Add rectangles, circles, highlighted callouts, and custom color overlays.
- **Asset Insertion**: Insert corporate logos, signatures, and photographic assets with drag-and-drop ease.

### 7. Export & Optimization Engine
- **Verification Gate**: Validates PDF syntax and structure before allowing download.
- **Optimization Levels**:
  - `Balanced`: Standard export with clean streams.
  - `Max Compressed`: Stream deflation and garbage collection via pikepdf.
  - `Lossless`: High-fidelity print export preserving 300 DPI assets.
- **Security**: AES-256 password protection and permissions control.
- **Multi-Format**: Export to PDF, high-res PNG, or JPG.

### 8. Document Comparison & Visual Diff
- **Side-by-Side Diff**: Compare original vs edited documents.
- **Visual Overlay Diff**: Highlights added, removed, and modified text lines with exact page and line numbers.

### 9. AI Assistant Studio
- **Document Summarizer**: Instant executive summaries and key bullet takeaways.
- **Grammar & Spell Checker**: Scans text blocks for typos and formatting flaws.
- **Tone & Variant Generator**: Rewrite selected paragraphs in Professional, Concise, Persuasive, or Formal tone.
- **Document Q&A**: Ask natural language questions about any uploaded document.

---

## 🎨 Design System

| Element | Color Code | Description |
|---|---|---|
| **App Canvas / Deep Background** | `#0B0B0D` | Obsidian void background |
| **Secondary Surface / Header** | `#111114` | Neutral deep surface |
| **Panel Surface** | `#17171B` | Sidebars and inspector cards |
| **Elevated Surface** | `#1D1D22` | Modals, active tooltips, dropdowns |
| **Primary Orange** | `#FF6A00` | Accent buttons, active tools, selection borders |
| **Secondary Orange** | `#FF8A3D` | Hover states and glow effects |
| **Primary Text** | `#F5F5F5` | Headings, active values, high contrast |
| **Secondary Text** | `#A1A1AA` | Labels, placeholders, hints |
| **Borders** | `rgba(255, 255, 255, 0.08)` | Subtle modern glass borders |

---

## 🚀 Quick Start

### Start the Studio
Run `main.py` directly from the project root:
```powershell
python main.py
```
This automatically initializes the FastAPI backend, serves the production React frontend, and launches **ORBIT PDF** in your default web browser at `http://127.0.0.1:8000`.

---

### Optional: Frontend Hot-Reload Development Server
If you wish to modify the React frontend with instant Vite HMR:
```powershell
cd frontend
npm run dev
```
Open [http://localhost:5173](http://localhost:5173).

---

## 📁 Project Structure

```
PDFSSSS/
├── main.py                          # Unified server entrypoint & browser launcher
├── README.md                        # Documentation & Architecture guide
│
├── backend/                         # FastAPI & Python PDF Processing Engine
│   ├── run_server.py                # Server entrypoint with auto-browser launch
│   ├── orbit_pdf.db                 # SQLite document metadata & history store
│   ├── app/
│   │   ├── main.py                  # FastAPI app & static mount
│   │   ├── core/
│   │   │   ├── config.py            # System configuration & path constants
│   │   │   ├── database.py          # SQLAlchemy SQLite connection
│   │   │   ├── models.py            # Document & EditTransaction DB models
│   │   │   └── schemas.py           # Pydantic v2 data contracts
│   │   ├── services/
│   │   │   ├── pdf_analyzer.py      # Deep structural inspection engine
│   │   │   ├── pdf_editor.py        # Stream redaction & text re-insertion
│   │   │   ├── ocr_service.py       # Windows Native OCR / Tesseract fallback
│   │   │   ├── page_manager.py      # Page rotation, reorder, delete, duplicate
│   │   │   ├── redaction_service.py # Security redaction stream wiper
│   │   │   ├── export_service.py    # Optimization, pikepdf deflater, password
│   │   │   ├── diff_service.py      # Visual & text diff analyzer
│   │   │   └── ai_assistant.py      # Summarizer, grammar & variant generator
│   │   └── api/                     # REST API Routers
│   │       ├── documents.py         # Upload, list, analyze, delete
│   │       ├── editor.py            # Text edits, shape/image additions
│   │       ├── pages.py             # Page management endpoints
│   │       ├── redaction.py         # Permanent redactions
│   │       ├── ocr.py               # OCR trigger & text layer sync
│   │       ├── export.py            # Export & verified file delivery
│   │       ├── history.py           # Undo/redo transaction management
│   │       ├── compare.py           # Document comparison
│   │       └── ai.py                # AI assistant interactions
│   ├── storage/
│   │   ├── uploads/                 # Original uploaded PDF documents
│   │   ├── exports/                 # Processed and edited PDFs
│   │   └── renders/                 # High-res page preview images (DPI 150)
│   └── tests/
│       └── test_pdf_engine.py       # 7-stage automated verification test suite
│
└── frontend/                        # React 19 + TypeScript + Vite + Tailwind
    ├── dist/                        # Production build served by FastAPI
    ├── src/
    │   ├── types.ts                 # TypeScript schemas matching backend
    │   ├── App.tsx                  # Root state coordinator & shortcuts
    │   ├── main.tsx                 # React DOM mount point
    │   ├── index.css                # Obsidian & orange theme styling
    │   └── components/
    │       ├── Header.tsx           # Menus, tools, undo/redo, save, export
    │       ├── Sidebar.tsx          # Thumbnails, layer tree, outline
    │       ├── Canvas.tsx           # Multi-page interactive canvas & text editor
    │       ├── Inspector.tsx        # Typography, geometry & page controls
    │       ├── StatusBar.tsx        # Zoom, page count, document geometry
    │       ├── Dashboard.tsx        # Drag & drop upload & recent files
    │       ├── CommandPalette.tsx   # Ctrl+K action runner
    │       ├── ExportModal.tsx      # Export configuration & download
    │       ├── CompareModal.tsx     # Visual diff modal
    │       ├── AIAssistantModal.tsx # AI tools modal
    │       └── AnalysisModal.tsx    # Live analysis checklist modal
    ├── vite.config.ts               # Proxy configuration to :8000
    └── tsconfig.app.json            # Strict TypeScript configuration
```

---

## ⚡ Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl + K` / `Cmd + K` | Open Command Palette |
| `Ctrl + Z` / `Cmd + Z` | Undo last edit action |
| `Ctrl + Y` / `Cmd + Y` | Redo action |
| `Ctrl + S` / `Cmd + S` | Save / commit document |
| `Ctrl + E` / `Cmd + E` | Open Export Modal |
| `Ctrl + +` / `Ctrl + =` | Zoom In |
| `Ctrl + -` | Zoom Out |
| `Ctrl + 0` | Reset Zoom to 100% |
| `Delete` / `Backspace` | Delete selected element |
| `Escape` | Deselect element or close modals |

---

## 🧪 Automated Test Verification

ORBIT PDF includes a comprehensive verification suite (`backend/tests/test_pdf_engine.py`).
To run the automated tests:

```powershell
python backend/tests/test_pdf_engine.py
```

### Verified Test Cases:
1. `test_01_upload_and_analyze`: Verifies structure extraction, bounding boxes, font metadata, and page dimensions.
2. `test_02_text_editing`: Verifies native stream redaction and baseline-exact typographic re-insertion of replacement text.
3. `test_03_insert_shape`: Verifies drawing vector rectangle overlays with custom fill and stroke colors.
4. `test_04_page_rotation`: Verifies non-destructive $90^\circ$ page rotation and thumbnail re-render.
5. `test_05_page_reorder`: Verifies reordering page sequence while preserving stream integrity.
6. `test_06_redaction_permanent`: Verifies true cryptographic removal of sensitive text from page streams.
7. `test_07_export_optimization`: Verifies stream deflation, garbage collection, and PDF specification compliance.

---

## 🛡️ License & Architecture Notes
- Built for enterprise-grade performance and zero external subscription dependencies.
- Native Windows OCR integration allows offline scanned document OCR processing without cloud API keys.
- PyMuPDF and pikepdf provide high-speed C++ level PDF stream operations.
