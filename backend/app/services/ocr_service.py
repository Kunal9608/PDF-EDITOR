import io
import os
import re
import json
import base64
import requests
import fitz
import numpy as np
from PIL import Image
from typing import List, Dict, Any, Optional, Tuple

try:
    import winocr
    HAS_WINOCR = True
except ImportError:
    HAS_WINOCR = False

try:
    import pytesseract
    HAS_PYTESSERACT = True
except ImportError:
    HAS_PYTESSERACT = False

from backend.app.core.config import settings, OCR_CACHE_DIR
from backend.app.core.schemas import BoundingBox, TextBlockSchema, TextLineSchema, TextSpanSchema


def _detect_page_font_vl(img_bytes: bytes) -> str:
    """Uses NVIDIA Vision-Language model (nemotron-3.5-super-vl-120b-a12b) to identify dominant page font."""
    if not settings.NVIDIA_API_KEY:
        return "Helvetica"
    try:
        # Send top-half crop for fast font classification
        pil = Image.open(io.BytesIO(img_bytes)).convert("RGB")
        w, h = pil.size
        crop = pil.crop((0, 0, w, min(h, int(h * 0.45))))
        crop.thumbnail((800, 600))
        buf = io.BytesIO()
        crop.save(buf, format="JPEG", quality=82)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")

        url = settings.NVIDIA_BASE_URL.rstrip("/") + "/chat/completions"
        headers = {
            "Authorization": f"Bearer {settings.NVIDIA_API_KEY}",
            "Content-Type": "application/json",
            "User-Agent": "ORBIT-PDF/1.0",
        }
        prompt_txt = (
            "Identify the dominant body text font family in this scanned document image. "
            "Reply ONLY with one word: Times-Roman (if serif like Times New Roman/Georgia), "
            "Courier (if monospace), or Helvetica (if sans-serif like Arial/Calibri)."
        )
        payload = {
            "model": "nvidia/nemotron-3.5-super-vl-120b-a12b",
            "messages": [{
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt_txt},
                    {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}},
                ],
            }],
            "max_tokens": 1024,
            "temperature": 0.1,
        }
        res = requests.post(url, headers=headers, json=payload, timeout=15)
        if res.status_code == 200:
            msg = res.json()["choices"][0]["message"]
            txt = (msg.get("content") or msg.get("reasoning_content") or "").lower()
            if "times" in txt or "serif" in txt and "sans" not in txt:
                return "Times-Roman"
            if "courier" in txt or "mono" in txt:
                return "Courier"
    except Exception as e:
        print(f"[OCRService] VL font detection skipped: {e}")
    return "Helvetica"


def _measure_ink_metrics(
    img_np: Optional[np.ndarray], doc_w: float, doc_h: float, x1: float, y1: float, x2: float, y2: float
) -> Tuple[str, float, float, float, float, float, bool]:
    """Measures true ink color, tight ink bounds (pt), true cap font size, and visual boldness."""
    default_h = max(7.0, y2 - y1)
    default_size = round(max(6.5, min(default_h * 0.72, 18.0)), 1)
    if img_np is None:
        return "#1E293B", x1, y1, x2, y2, default_size, False

    try:
        ih, iw = img_np.shape[:2]
        px1 = max(0, min(iw - 1, int((x1 / doc_w) * iw)))
        py1 = max(0, min(ih - 1, int((y1 / doc_h) * ih)))
        px2 = max(px1 + 2, min(iw, int((x2 / doc_w) * iw)))
        py2 = max(py1 + 2, min(ih, int((y2 / doc_h) * ih)))
        crop = img_np[py1:py2, px1:px2]
        if crop.size == 0:
            return "#1E293B", x1, y1, x2, y2, default_size, False

        lum = 0.299 * crop[:, :, 0] + 0.587 * crop[:, :, 1] + 0.114 * crop[:, :, 2]
        bg_lum = np.percentile(lum, 75)
        ink_mask = lum <= min(175.0, bg_lum - 28.0)
        dark_pixels = crop[ink_mask]
        if len(dark_pixels) < 4:
            return "#1E293B", x1, y1, x2, y2, default_size, False

        # Sample core darkest 25% of ink pixels so anti-aliased fringe doesn't wash out color
        ink_lums = lum[ink_mask]
        core_thresh = np.percentile(ink_lums, 25)
        core_pixels = dark_pixels[ink_lums <= core_thresh]
        med = np.median(core_pixels if len(core_pixels) > 0 else dark_pixels, axis=0).astype(int)
        ink_hex = f"#{med[0]:02x}{med[1]:02x}{med[2]:02x}"

        # Isolate dominant single text row band so border lines or adjacent rows don't inflate font size
        row_counts = np.sum(ink_mask, axis=1)
        active_rows = np.where(row_counts >= 2)[0]
        if len(active_rows) > 0:
            diffs = np.diff(active_rows)
            splits = np.where(diffs > 3)[0]
            bands = np.split(active_rows, splits + 1)
            # Pick the band with most ink pixels (true text row)
            best_band = max(bands, key=lambda b: int(np.sum(row_counts[b])))
            r0, r1 = int(best_band[0]), int(best_band[-1])
            band_mask = np.zeros_like(ink_mask)
            band_mask[r0 : r1 + 1, :] = ink_mask[r0 : r1 + 1, :]
            ys, xs = np.where(band_mask)
        else:
            ys, xs = np.where(ink_mask)

        ty1 = (py1 + int(ys.min())) * (doc_h / ih)
        ty2 = (py1 + int(ys.max()) + 1) * (doc_h / ih)
        tx1 = (px1 + int(xs.min())) * (doc_w / iw)
        tx2 = (px1 + int(xs.max()) + 1) * (doc_w / iw)

        glyph_h_pt = max(4.2, ty2 - ty1)
        # Cap-height to font-size ratio is typically ~0.73
        est_pt = round(max(5.5, min(glyph_h_pt / 0.74, 28.0)), 1)

        # Estimate boldness by ink density inside tight ink bounding box
        tight_area = max(1, (int(ys.max()) - int(ys.min()) + 1) * (int(xs.max()) - int(xs.min()) + 1))
        band_ink_count = int(np.sum(ink_mask[int(ys.min()):int(ys.max()) + 1, int(xs.min()):int(xs.max()) + 1]))
        density = band_ink_count / tight_area
        is_bold = density > 0.27

        return ink_hex, tx1, ty1, max(tx1 + 6.0, tx2), max(ty1 + 6.0, ty2), est_pt, is_bold
    except Exception:
        return "#1E293B", x1, y1, x2, y2, default_size, False


class OCRService:
    """Universal OCR Service with NVIDIA NeMo Retriever Parse, Windows Native OCR, and Tesseract."""

    @staticmethod
    def save_ocr_cache(doc_id: str, page_number: int, blocks: List[TextBlockSchema]) -> None:
        cache_file = OCR_CACHE_DIR / f"{doc_id}_p{page_number}.json"
        with open(cache_file, "w", encoding="utf-8") as f:
            json.dump([b.model_dump() for b in blocks], f)

    @staticmethod
    def load_ocr_cache(doc_id: str, page_number: int) -> Optional[List[TextBlockSchema]]:
        cache_file = OCR_CACHE_DIR / f"{doc_id}_p{page_number}.json"
        if not cache_file.exists():
            return None
        try:
            with open(cache_file, "r", encoding="utf-8") as f:
                raw = json.load(f)
            return [TextBlockSchema(**b) for b in raw]
        except Exception:
            return None

    @staticmethod
    def update_ocr_cache_span(doc_id: str, page_number: int, target_bbox: BoundingBox, new_text: Optional[str] = None, remove: bool = False, font_color: Optional[str] = None, font_size: Optional[float] = None, font_weight: Optional[str] = None, font_style: Optional[str] = None, blur: Optional[float] = None) -> None:
        blocks = OCRService.load_ocr_cache(doc_id, page_number)
        if not blocks:
            return
        updated_blocks: List[TextBlockSchema] = []
        for b in blocks:
            new_lines = []
            for l in b.lines:
                new_spans = []
                for s in l.spans:
                    is_match = (
                        abs(s.bbox.x - target_bbox.x) < 5.0
                        and abs(s.bbox.y - target_bbox.y) < 5.0
                    )
                    if is_match:
                        if remove:
                            continue
                        if new_text is not None:
                            s.text = new_text
                        if font_color is not None:
                            s.color = font_color
                        if font_size is not None:
                            s.font_size = font_size
                        if font_weight is not None:
                            s.font_weight = font_weight
                        if font_style is not None:
                            s.font_style = font_style
                        if blur is not None:
                            s.blur = blur
                    new_spans.append(s)
                if new_spans:
                    l.spans = new_spans
                    l.text = " ".join(sp.text for sp in new_spans)
                    new_lines.append(l)
            if new_lines:
                b.lines = new_lines
                b.text = "\n".join(ln.text for ln in new_lines)
                updated_blocks.append(b)
        OCRService.save_ocr_cache(doc_id, page_number, updated_blocks)

    @staticmethod
    def process_with_nvidia(
        img_bytes: bytes,
        img_np: Optional[np.ndarray],
        doc_w: float,
        doc_h: float,
        page_number: int,
    ) -> List[TextBlockSchema]:
        """Runs NVIDIA NeMo Retriever Parse (nemotron-3.5-parse) with cell-level span splitting & color sampling."""
        if not settings.NVIDIA_API_KEY:
            return []

        invoke_url = settings.NVIDIA_PARSE_URL
        headers = {
            "Authorization": f"Bearer {settings.NVIDIA_API_KEY}",
            "Accept": "application/json",
            "User-Agent": "ORBIT-PDF/1.0",
        }

        files = {
            "document": ("page.jpg", img_bytes, "image/jpeg"),
            "options": (None, json.dumps({"decoding": {"max_output_tokens": 8192}}), "application/json"),
        }

        try:
            res = requests.post(invoke_url, headers=headers, files=files, timeout=45)
            if res.status_code != 200:
                print(f"[OCRService] NVIDIA Parse returned status {res.status_code}: {res.text[:200]}")
                return []

            data = res.json()
            content = data.get("content", "")
            if not content:
                return []

            pattern = re.compile(
                r"<x_([\d\.]+)>[\s]*<y_([\d\.]+)>[\s]*(.*?)[\s]*<x_([\d\.]+)>[\s]*<y_([\d\.]+)>[\s]*(?:<class_([\w\-]+)>)?",
                re.DOTALL,
            )

            blocks: List[TextBlockSchema] = []
            matches = list(pattern.finditer(content))
            dominant_font = _detect_page_font_vl(img_bytes) if matches else "Helvetica"

            for b_idx, m in enumerate(matches):
                x1_str, y1_str, raw_text, x2_str, y2_str, cls_type = m.groups()
                x1, y1 = float(x1_str) * doc_w, float(y1_str) * doc_h
                x2, y2 = float(x2_str) * doc_w, float(y2_str) * doc_h
                bw = max(1.0, x2 - x1)
                bh = max(1.0, y2 - y1)

                cleaned_text = raw_text.strip()
                if not cleaned_text:
                    continue

                cleaned_text = re.sub(r"\\begin\{tabular\}\{.*?\}", "", cleaned_text)
                cleaned_text = re.sub(r"\\end\{tabular\}", "", cleaned_text)
                cleaned_text = re.sub(r"\\hline", "", cleaned_text)
                cleaned_text = re.sub(r"<br\s*/?>", "\n", cleaned_text, flags=re.IGNORECASE)
                cleaned_text = cleaned_text.replace("\\\\", "\n").replace("\r\n", "\n")

                lines_raw = [l.strip() for l in cleaned_text.split("\n") if l.strip()]
                if not lines_raw:
                    continue

                # If OCR packed multiple visual rows into 1 tall line, segment rows by ink projection
                row_y_ranges: Optional[List[Tuple[float, float]]] = None
                if len(lines_raw) == 1 and bh > 16.0 and img_np is not None:
                    try:
                        ih, iw = img_np.shape[:2]
                        px1 = max(0, min(iw - 1, int((x1 / doc_w) * iw)))
                        py1 = max(0, min(ih - 1, int((y1 / doc_h) * ih)))
                        px2 = max(px1 + 2, min(iw, int((x2 / doc_w) * iw)))
                        py2 = max(py1 + 2, min(ih, int((y2 / doc_h) * ih)))
                        crop = img_np[py1:py2, px1:px2]
                        lum = 0.299 * crop[:, :, 0] + 0.587 * crop[:, :, 1] + 0.114 * crop[:, :, 2]
                        bg_lum = np.percentile(lum, 75)
                        row_ink = np.sum(lum <= min(175.0, bg_lum - 28.0), axis=1) >= 2
                        bands = []
                        in_band, b_start = False, 0
                        for ri, has_ink in enumerate(row_ink):
                            if has_ink and not in_band:
                                in_band, b_start = True, ri
                            elif not has_ink and in_band:
                                if ri - b_start >= 3:
                                    bands.append((b_start, ri))
                                in_band = False
                        if in_band and len(row_ink) - b_start >= 3:
                            bands.append((b_start, len(row_ink)))
                        if len(bands) > 1:
                            words = lines_raw[0].split()
                            if len(words) >= len(bands):
                                split_lines = []
                                row_y_ranges = []
                                per = max(1, len(words) // len(bands))
                                for bi, (rs, re_idx) in enumerate(bands):
                                    chunk = words[bi * per : (bi + 1) * per] if bi < len(bands) - 1 else words[bi * per :]
                                    if chunk:
                                        split_lines.append(" ".join(chunk))
                                        row_y_ranges.append(((py1 + rs) * (doc_h / ih) - 1.0, (py1 + re_idx) * (doc_h / ih) + 1.0))
                                if split_lines:
                                    lines_raw = split_lines
                    except Exception:
                        row_y_ranges = None

                line_h = bh / max(1, len(lines_raw))
                lines: List[TextLineSchema] = []

                for l_idx, l_str in enumerate(lines_raw):
                    if row_y_ranges and l_idx < len(row_y_ranges):
                        ly, ly_end = row_y_ranges[l_idx]
                        cur_lh = max(8.0, ly_end - ly)
                    else:
                        ly = y1 + (l_idx * line_h)
                        cur_lh = line_h
                    cols = [c.strip() for c in l_str.split("&")] if "&" in l_str else [l_str]
                    col_w = bw / max(1, len(cols))

                    spans: List[TextSpanSchema] = []
                    for c_idx, col_text in enumerate(cols):
                        plain_col = col_text.replace("**", "").strip()
                        if not plain_col:
                            continue
                        cx = x1 + (c_idx * col_w)
                        ink_hex, tx1, ty1, tx2, ty2, est_pt, px_bold = _measure_ink_metrics(
                            img_np, doc_w, doc_h, cx, ly, cx + col_w, ly + cur_lh
                        )
                        is_header = bool(cls_type and "header" in cls_type.lower())
                        is_bold = px_bold or is_header
                        s_bbox = BoundingBox(x=tx1, y=ty1, width=max(8.0, tx2 - tx1), height=max(7.0, ty2 - ty1))

                        spans.append(
                            TextSpanSchema(
                                id=f"nvidia_span_{page_number}_{b_idx}_{l_idx}_{c_idx}",
                                text=plain_col,
                                bbox=s_bbox,
                                font_name=dominant_font,
                                font_size=est_pt,
                                font_weight="bold" if is_bold else "normal",
                                font_style="normal",
                                color=ink_hex,
                                blur=0.5,
                            )
                        )

                    if not spans:
                        continue

                    l_bbox = BoundingBox(x=x1, y=ly, width=bw, height=line_h)
                    lines.append(
                        TextLineSchema(
                            id=f"nvidia_line_{page_number}_{b_idx}_{l_idx}",
                            bbox=l_bbox,
                            spans=spans,
                            text=" ".join(sp.text for sp in spans),
                        )
                    )

                if not lines:
                    continue

                full_text = "\n".join(l.text for l in lines)
                block_bbox = BoundingBox(x=x1, y=y1, width=bw, height=bh)

                blocks.append(
                    TextBlockSchema(
                        id=f"nvidia_block_{page_number}_{b_idx}",
                        bbox=block_bbox,
                        lines=lines,
                        text=full_text,
                        is_ocr=True,
                        confidence=0.98,
                    )
                )

            print(f"[OCRService] NVIDIA Parse extracted {len(blocks)} blocks for page {page_number}")
            return blocks

        except Exception as e:
            print(f"[OCRService] NVIDIA Parse error: {e}")
            return []

    @staticmethod
    def process_scanned_page(
        pdf_path: str,
        page_number: int,
        lang: str = "en",
        dpi: int = 300,
        doc_id: Optional[str] = None,
    ) -> List[TextBlockSchema]:
        """Runs best OCR on a PDF page: NVIDIA NeMo Retriever Parse -> WinOCR -> Tesseract."""
        doc = fitz.open(pdf_path)
        page_idx = page_number - 1
        page = doc[page_idx]

        doc_w, doc_h = page.rect.width, page.rect.height

        pix = page.get_pixmap(dpi=240)
        img_bytes = pix.tobytes("jpeg")
        img_pil = Image.open(io.BytesIO(img_bytes)).convert("RGB")
        img_np = np.array(img_pil)

        nvidia_blocks = OCRService.process_with_nvidia(img_bytes, img_np, doc_w, doc_h, page_number)
        if nvidia_blocks and len(nvidia_blocks) > 0:
            doc.close()
            if doc_id:
                OCRService.save_ocr_cache(doc_id, page_number, nvidia_blocks)
            return nvidia_blocks

        # Local Fallback: High DPI rendering for WinOCR or Tesseract
        pix_hi = page.get_pixmap(dpi=dpi)
        img = Image.open(io.BytesIO(pix_hi.tobytes("png"))).convert("RGB")
        img_hi_np = np.array(img)
        img_w, img_h = img.size
        scale_x = doc_w / img_w
        scale_y = doc_h / img_h
        doc.close()

        blocks: List[TextBlockSchema] = []

        if HAS_WINOCR:
            try:
                lang_code = "en" if lang.startswith("en") else ("hi" if lang.startswith("hi") else "en")
                ocr_res = winocr.recognize_pil_sync(img, lang_code)
                raw_lines = ocr_res.get("lines", []) if isinstance(ocr_res, dict) else []

                for l_idx, line in enumerate(raw_lines):
                    line_text = line.get("text", "")
                    words = line.get("words", [])
                    if not words:
                        continue

                    spans: List[TextSpanSchema] = []
                    for w_idx, w in enumerate(words):
                        r = w.get("bounding_rect", {})
                        wx = float(r.get("x", 0)) * scale_x
                        wy = float(r.get("y", 0)) * scale_y
                        ww = float(r.get("width", 0)) * scale_x
                        wh = float(r.get("height", 0)) * scale_y
                        ink_hex, _, _, _, _, est_pt, px_bold = _measure_ink_metrics(img_hi_np, doc_w, doc_h, wx, wy, wx + ww, wy + wh)

                        spans.append(
                            TextSpanSchema(
                                id=f"ocr_span_{page_number}_{l_idx}_{w_idx}",
                                text=w.get("text", ""),
                                bbox=BoundingBox(x=wx, y=wy, width=ww, height=wh),
                                font_name="Helvetica",
                                font_size=est_pt,
                                font_weight="bold" if px_bold else "normal",
                                font_style="normal",
                                color=ink_hex,
                                blur=0.45,
                            )
                        )

                    min_x = min(s.bbox.x for s in spans)
                    min_y = min(s.bbox.y for s in spans)
                    max_x = max(s.bbox.x + s.bbox.width for s in spans)
                    max_y = max(s.bbox.y + s.bbox.height for s in spans)
                    line_bbox = BoundingBox(x=min_x, y=min_y, width=max_x - min_x, height=max_y - min_y)

                    t_line = TextLineSchema(
                        id=f"ocr_line_{page_number}_{l_idx}",
                        bbox=line_bbox,
                        spans=spans,
                        text=line_text,
                    )

                    blocks.append(
                        TextBlockSchema(
                            id=f"ocr_block_{page_number}_{l_idx}",
                            bbox=line_bbox,
                            lines=[t_line],
                            text=line_text,
                            is_ocr=True,
                            confidence=0.95,
                        )
                    )
                if blocks:
                    if doc_id:
                        OCRService.save_ocr_cache(doc_id, page_number, blocks)
                    return blocks
            except Exception as e:
                print(f"[OCR] WinOCR error: {e}")

        if HAS_PYTESSERACT:
            try:
                tess_data = pytesseract.image_to_data(img, output_type=pytesseract.Output.DICT)
                n = len(tess_data["text"])
                for i in range(n):
                    w_text = tess_data["text"][i].strip()
                    if not w_text:
                        continue
                    wx = float(tess_data["left"][i]) * scale_x
                    wy = float(tess_data["top"][i]) * scale_y
                    ww = float(tess_data["width"][i]) * scale_x
                    wh = float(tess_data["height"][i]) * scale_y
                    conf = float(tess_data["conf"][i]) / 100.0
                    bbox = BoundingBox(x=wx, y=wy, width=ww, height=wh)
                    span = TextSpanSchema(
                        id=f"tess_span_{page_number}_{i}",
                        text=w_text,
                        bbox=bbox,
                        font_name="Helvetica",
                        font_size=round(max(7.5, wh * 0.85), 1),
                        color="#1E293B",
                        blur=0.4,
                    )
                    line = TextLineSchema(
                        id=f"tess_line_{page_number}_{i}",
                        bbox=bbox,
                        spans=[span],
                        text=w_text,
                    )
                    blocks.append(
                        TextBlockSchema(
                            id=f"tess_block_{page_number}_{i}",
                            bbox=bbox,
                            lines=[line],
                            text=w_text,
                            is_ocr=True,
                            confidence=conf,
                        )
                    )
                if doc_id and blocks:
                    OCRService.save_ocr_cache(doc_id, page_number, blocks)
                return blocks
            except Exception as e:
                print(f"[OCR] Tesseract error: {e}")

        return blocks
