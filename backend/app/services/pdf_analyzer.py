import os
import uuid
import base64
from typing import List, Dict, Any, Optional
import fitz  # PyMuPDF
from backend.app.core.config import settings, RENDER_DIR
from backend.app.core.schemas import (
    BoundingBox,
    TextSpanSchema,
    TextLineSchema,
    TextBlockSchema,
    ImageObjectSchema,
    ShapeObjectSchema,
    TableCellSchema,
    TableObjectSchema,
    AnnotationSchema,
    FormFieldSchema,
    PageDataSchema,
    DocumentMetadataSchema,
    DocumentAnalysisSchema,
)

def int_color_to_hex(color_int: int) -> str:
    """Converts PyMuPDF color integer or tuple to #RRGGBB."""
    if isinstance(color_int, (tuple, list)):
        if len(color_int) == 3:
            r = int(color_int[0] * 255) if color_int[0] <= 1.0 else int(color_int[0])
            g = int(color_int[1] * 255) if color_int[1] <= 1.0 else int(color_int[1])
            b = int(color_int[2] * 255) if color_int[2] <= 1.0 else int(color_int[2])
            return f"#{r:02x}{g:02x}{b:02x}"
        return "#000000"
    r = (color_int >> 16) & 0xFF
    g = (color_int >> 8) & 0xFF
    b = color_int & 0xFF
    return f"#{r:02x}{g:02x}{b:02x}"

class PDFAnalyzer:
    """Deep structural inspection and analysis of PDF documents."""

    @staticmethod
    def analyze_document(doc_id: str, pdf_path: str, render_dpi: int = 150, inline_previews: bool = False) -> DocumentAnalysisSchema:
        doc = fitz.open(pdf_path)
        meta = doc.metadata or {}

        doc_meta = DocumentMetadataSchema(
            title=meta.get("title") or os.path.basename(pdf_path),
            author=meta.get("author"),
            subject=meta.get("subject"),
            keywords=meta.get("keywords"),
            creator=meta.get("creator"),
            producer=meta.get("producer"),
            creation_date=meta.get("creationDate"),
            mod_date=meta.get("modDate"),
        )

        # Determine transaction step from pdf_path
        step = 0
        if "_step_" in os.path.basename(pdf_path):
            try:
                step = int(os.path.basename(pdf_path).split("_step_")[1].split(".")[0])
            except Exception:
                step = 0

        pages_data: List[PageDataSchema] = []
        is_any_scanned = False

        for page_idx in range(len(doc)):
            page = doc[page_idx]
            page_data = PDFAnalyzer._analyze_page(doc_id, page, page_idx + 1, render_dpi, step=step, inline_previews=inline_previews)
            if page_data.is_scanned:
                is_any_scanned = True
            pages_data.append(page_data)

        doc.close()

        file_size = os.path.getsize(pdf_path)

        return DocumentAnalysisSchema(
            document_id=doc_id,
            filename=os.path.basename(pdf_path),
            file_size=file_size,
            page_count=len(pages_data),
            is_encrypted=doc.is_encrypted,
            is_scanned=is_any_scanned,
            metadata=doc_meta,
            pages=pages_data,
        )

    @staticmethod
    def _analyze_page(doc_id: str, page: fitz.Page, page_num: int, dpi: int, step: int = 0, inline_previews: bool = False) -> PageDataSchema:
        rect = page.rect
        width = rect.width
        height = rect.height
        rotation = page.rotation

        if inline_previews:
            pix = page.get_pixmap(dpi=dpi)
            img_b64 = base64.b64encode(pix.tobytes("jpeg")).decode("ascii")
            preview_url = f"data:image/jpeg;base64,{img_b64}"
        else:
            RENDER_DIR.mkdir(parents=True, exist_ok=True)
            preview_filename = f"{doc_id}_step_{step}_p_{page_num}_{dpi}dpi.png"
            preview_path = RENDER_DIR / preview_filename
            if not preview_path.exists():
                pix = page.get_pixmap(dpi=dpi)
                pix.save(str(preview_path))
            preview_url = f"/api/documents/{doc_id}/pages/{page_num}/preview?v={step}"

        # 1. Extract Text Hierarchy (Blocks -> Lines -> Spans)
        text_blocks: List[TextBlockSchema] = []
        page_dict = page.get_text("dict")
        raw_blocks = page_dict.get("blocks", [])

        total_chars = 0

        for b_idx, block in enumerate(raw_blocks):
            if block.get("type") == 0:  # Text block
                bbox_raw = block.get("bbox", [0, 0, 0, 0])
                block_bbox = BoundingBox(
                    x=bbox_raw[0],
                    y=bbox_raw[1],
                    width=max(1.0, bbox_raw[2] - bbox_raw[0]),
                    height=max(1.0, bbox_raw[3] - bbox_raw[1]),
                )

                lines: List[TextLineSchema] = []
                block_full_text = []

                for l_idx, line in enumerate(block.get("lines", [])):
                    l_bbox = line.get("bbox", [0, 0, 0, 0])
                    line_bbox = BoundingBox(
                        x=l_bbox[0],
                        y=l_bbox[1],
                        width=max(1.0, l_bbox[2] - l_bbox[0]),
                        height=max(1.0, l_bbox[3] - l_bbox[1]),
                    )

                    spans: List[TextSpanSchema] = []
                    line_full_text = []

                    for s_idx, span in enumerate(line.get("spans", [])):
                        span_text = span.get("text", "")
                        if not span_text:
                            continue
                        line_full_text.append(span_text)
                        total_chars += len(span_text.strip())

                        s_bbox = span.get("bbox", [0, 0, 0, 0])
                        span_bbox = BoundingBox(
                            x=s_bbox[0],
                            y=s_bbox[1],
                            width=max(1.0, s_bbox[2] - s_bbox[0]),
                            height=max(1.0, s_bbox[3] - s_bbox[1]),
                        )

                        flags = span.get("flags", 0)
                        font_weight = "bold" if (flags & 2 != 0 or "bold" in span.get("font", "").lower()) else "normal"
                        font_style = "italic" if (flags & 1 != 0 or "italic" in span.get("font", "").lower() or "oblique" in span.get("font", "").lower()) else "normal"

                        color_hex = int_color_to_hex(span.get("color", 0))

                        spans.append(
                            TextSpanSchema(
                                id=f"span_{page_num}_{b_idx}_{l_idx}_{s_idx}",
                                text=span_text,
                                bbox=span_bbox,
                                font_name=span.get("font", "Helvetica"),
                                font_size=round(float(span.get("size", 12.0)), 1),
                                font_weight=font_weight,
                                font_style=font_style,
                                color=color_hex,
                                flags=flags,
                                origin=list(span.get("origin", [s_bbox[0], s_bbox[3]])),
                                blur=0.0,
                            )
                        )

                    if spans:
                        l_text = " ".join(line_full_text)
                        block_full_text.append(l_text)
                        lines.append(
                            TextLineSchema(
                                id=f"line_{page_num}_{b_idx}_{l_idx}",
                                bbox=line_bbox,
                                spans=spans,
                                text=l_text,
                            )
                        )

                if lines:
                    text_blocks.append(
                        TextBlockSchema(
                            id=f"block_{page_num}_{b_idx}",
                            bbox=block_bbox,
                            lines=lines,
                            text="\n".join(block_full_text),
                            is_ocr=False,
                        )
                    )

        # If scanned page has minimal native text, load persisted OCR blocks if available
        if total_chars < 15:
            from backend.app.services.ocr_service import OCRService
            cached_ocr = OCRService.load_ocr_cache(doc_id, page_num)
            if cached_ocr:
                text_blocks.extend(cached_ocr)

        # 2. Extract Non-Background Images (Signatures, QR codes, Stamps, Inserted Images)
        images: List[ImageObjectSchema] = []
        raw_image_count = 0
        page_area = max(1.0, width * height)
        for img_idx, img_info in enumerate(page.get_images(full=True)):
            xref = img_info[0]
            px_w, px_h = img_info[2], img_info[3]
            if px_w <= 2 and px_h <= 2:
                continue  # Ignore PyMuPDF 1x1 deleted-image placeholders
            raw_image_count += 1
            try:
                img_rects = page.get_image_rects(xref)
                for r_idx, r in enumerate(img_rects):
                    if r.width < 4 or r.height < 4:
                        continue
                    if (r.width * r.height) >= page_area * 0.72:
                        continue  # Skip full-page scanned background photos
                    images.append(
                        ImageObjectSchema(
                            id=f"img_{page_num}_{xref}_{r_idx}",
                            bbox=BoundingBox(x=r.x0, y=r.y0, width=r.width, height=r.height),
                            image_index=xref,
                            width=int(r.width),
                            height=int(r.height),
                            format="png",
                            label="Embedded Image",
                        )
                    )
            except Exception:
                pass

        # 3. Extract Drawings / Vector Shapes
        shapes: List[ShapeObjectSchema] = []
        try:
            drawings = page.get_drawings()
            for d_idx, d in enumerate(drawings[:50]):  # Limit to 50 significant shapes
                r = d.get("rect")
                if r and r.width > 2 and r.height > 2:
                    stroke_c = int_color_to_hex(d.get("color")) if d.get("color") else None
                    fill_c = int_color_to_hex(d.get("fill")) if d.get("fill") else None
                    shapes.append(
                        ShapeObjectSchema(
                            id=f"shape_{page_num}_{d_idx}",
                            shape_type="rect" if d.get("type") == "f" else "path",
                            bbox=BoundingBox(x=r.x0, y=r.y0, width=r.width, height=r.height),
                            stroke_color=stroke_c,
                            fill_color=fill_c,
                            stroke_width=float(d.get("width", 1.0)),
                            opacity=float(d.get("opacity", 1.0)),
                        )
                    )
        except Exception:
            pass

        # 4. Extract Tables (Skip or fast scan to prevent freezing - avoids 34s hang)
        tables: List[TableObjectSchema] = []

        # 5. Extract Annotations
        annotations: List[AnnotationSchema] = []
        try:
            for a_idx, annot in enumerate(page.annots()):
                r = annot.rect
                a_type = annot.type[1] if isinstance(annot.type, tuple) else str(annot.type)
                annotations.append(
                    AnnotationSchema(
                        id=f"annot_{page_num}_{annot.xref}_{a_idx}",
                        annot_type=a_type.lower(),
                        bbox=BoundingBox(x=r.x0, y=r.y0, width=r.width, height=r.height),
                        xref=annot.xref,
                        contents=annot.info.get("content"),
                        author=annot.info.get("title"),
                    )
                )
        except Exception:
            pass

        # 6. Extract Form Fields
        form_fields: List[FormFieldSchema] = []
        try:
            for w_idx, widget in enumerate(page.widgets()):
                r = widget.rect
                form_fields.append(
                    FormFieldSchema(
                        id=f"widget_{page_num}_{w_idx}",
                        name=widget.field_name or f"field_{w_idx}",
                        field_type=widget.field_type_string.lower(),
                        value=widget.field_value,
                        bbox=BoundingBox(x=r.x0, y=r.y0, width=r.width, height=r.height),
                        read_only=widget.is_read_only,
                    )
                )
        except Exception:
            pass

        # Detect if page is scanned or contains blurred text
        is_scanned = (total_chars < 30 and raw_image_count > 0)
        has_blur = is_scanned or any(b.is_ocr and (b.confidence or 100) < 85 for b in text_blocks)
        blur_score = 1.2 if is_scanned else (0.8 if has_blur else 0.0)

        return PageDataSchema(
            page_number=page_num,
            width=width,
            height=height,
            rotation=rotation,
            is_scanned=is_scanned,
            has_blur=has_blur,
            blur_score=blur_score,
            text_blocks=text_blocks,
            images=images,
            shapes=shapes,
            tables=tables,
            annotations=annotations,
            form_fields=form_fields,
            preview_url=preview_url,
        )
