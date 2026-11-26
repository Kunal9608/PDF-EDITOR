from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field

class BoundingBox(BaseModel):
    x: float
    y: float
    width: float
    height: float

class TextSpanSchema(BaseModel):
    id: str
    text: str
    bbox: BoundingBox
    font_name: str
    font_size: float
    font_weight: str = "normal"  # normal, bold
    font_style: str = "normal"   # normal, italic
    color: str = "#000000"       # hex
    flags: int = 0
    origin: List[float] = [0.0, 0.0]
    blur: float = 0.0            # 0.0 = sharp vector, >0 = matching vintage/scan blur

class TextLineSchema(BaseModel):
    id: str
    bbox: BoundingBox
    spans: List[TextSpanSchema]
    text: str

class TextBlockSchema(BaseModel):
    id: str
    bbox: BoundingBox
    lines: List[TextLineSchema]
    text: str
    is_ocr: bool = False
    confidence: Optional[float] = None

class ImageObjectSchema(BaseModel):
    id: str
    bbox: BoundingBox
    image_index: int
    width: int
    height: int
    format: str
    label: Optional[str] = None
    preview_url: Optional[str] = None

class ShapeObjectSchema(BaseModel):
    id: str
    shape_type: str  # rect, line, curve, circle
    bbox: BoundingBox
    stroke_color: Optional[str] = None
    fill_color: Optional[str] = None
    stroke_width: float = 1.0
    opacity: float = 1.0

class TableCellSchema(BaseModel):
    text: str
    bbox: BoundingBox
    row_idx: int
    col_idx: int

class TableObjectSchema(BaseModel):
    id: str
    bbox: BoundingBox
    rows_count: int
    cols_count: int
    cells: List[TableCellSchema]

class AnnotationSchema(BaseModel):
    id: str
    annot_type: str  # highlight, underline, squiggly, strikeout, text, ink, stamp, square, circle, line
    bbox: BoundingBox
    xref: Optional[int] = None
    author: Optional[str] = None
    contents: Optional[str] = None
    color: Optional[str] = None
    created_at: Optional[str] = None

class FormFieldSchema(BaseModel):
    id: str
    name: str
    field_type: str  # text, checkbox, radio, choice, button, signature
    value: Optional[str] = None
    bbox: BoundingBox
    read_only: bool = False
    options: Optional[List[str]] = None

class PageDataSchema(BaseModel):
    page_number: int
    width: float
    height: float
    rotation: int
    is_scanned: bool = False
    has_blur: bool = False
    blur_score: float = 0.0
    text_blocks: List[TextBlockSchema]
    images: List[ImageObjectSchema]
    shapes: List[ShapeObjectSchema]
    tables: List[TableObjectSchema]
    annotations: List[AnnotationSchema]
    form_fields: List[FormFieldSchema]
    preview_url: str

class DocumentMetadataSchema(BaseModel):
    title: Optional[str] = None
    author: Optional[str] = None
    subject: Optional[str] = None
    keywords: Optional[str] = None
    creator: Optional[str] = None
    producer: Optional[str] = None
    creation_date: Optional[str] = None
    mod_date: Optional[str] = None

class DocumentAnalysisSchema(BaseModel):
    document_id: str
    filename: str
    file_size: int
    page_count: int
    is_encrypted: bool
    is_scanned: bool
    metadata: DocumentMetadataSchema
    pages: List[PageDataSchema]

# Request Schemas
class TextEditOperation(BaseModel):
    page_number: int
    target_bbox: BoundingBox
    original_text: str
    new_text: str
    font_name: Optional[str] = None
    font_size: Optional[float] = None
    font_color: Optional[str] = None
    font_weight: Optional[str] = None
    font_style: Optional[str] = None
    alignment: Optional[str] = "left"  # left, center, right, justify
    blur: Optional[float] = 0.0        # Matching scan blur radius in pt
    auto_match_font: bool = True       # Auto-match font/size/ink from scanned/photo crop
    lock_font_size: bool = False       # Keep user-chosen/resized font_size exact
    new_bbox: Optional[BoundingBox] = None  # Provided if user dragged or resized text box
    rotation: float = 0.0              # Rotation angle in degrees

class AddTextOperation(BaseModel):
    page_number: int
    text: str
    position: BoundingBox
    font_name: str = "Helvetica"
    font_size: float = 12.0
    font_color: str = "#000000"
    font_weight: str = "normal"
    font_style: str = "normal"
    alignment: str = "left"
    rotation: float = 0.0

class AddShapeOperation(BaseModel):
    page_number: int
    shape_type: str  # rect, circle, line, arrow
    bbox: BoundingBox
    stroke_color: str = "#FF6A00"
    fill_color: Optional[str] = None
    stroke_width: float = 2.0
    opacity: float = 1.0
    rotation: float = 0.0

class AddImageOperation(BaseModel):
    page_number: int
    bbox: BoundingBox
    image_base64: str

class RemoveImageOperation(BaseModel):
    page_number: int
    xref: Optional[int] = None
    bbox: Optional[BoundingBox] = None

class AddAnnotationOperation(BaseModel):
    page_number: int
    annot_type: str  # highlight, underline, strikeout, note
    bbox: BoundingBox
    color: str = "#FACC15"
    contents: Optional[str] = None

class RemoveAnnotationOperation(BaseModel):
    page_number: int
    xref: Optional[int] = None
    bbox: Optional[BoundingBox] = None
    annot_type: Optional[str] = None

class AddInkOperation(BaseModel):
    page_number: int
    strokes: List[List[List[float]]]  # list of strokes, each stroke is list of [x, y] points
    color: str = "#FF6A00"
    width: float = 2.5
    opacity: float = 1.0

class AddWatermarkOperation(BaseModel):
    text: str
    color: str = "#94A3B8"
    opacity: float = 0.22
    font_size: float = 44.0
    angle: float = -45.0
    page_number: Optional[int] = None
    bbox: Optional[BoundingBox] = None

class DeleteElementOperation(BaseModel):
    page_number: int
    bbox: BoundingBox
    fill_white: bool = True

class PageRotateOperation(BaseModel):
    page_number: int
    degrees: int  # 90, 180, 270

class PageReorderOperation(BaseModel):
    new_order: List[int]  # 1-indexed list of page numbers

class PageDeleteOperation(BaseModel):
    page_numbers: List[int]

class RedactionOperation(BaseModel):
    page_number: int
    bbox: BoundingBox
    fill_color: str = "#000000"
    remove_underlying_text: bool = True

class ExportRequest(BaseModel):
    format: str = "pdf"  # pdf, png, jpg, searchable_pdf
    dpi: int = 300
    optimize: bool = True
    flatten_forms: bool = False
    password: Optional[str] = None
    page_range: Optional[str] = None

class AIAssistantRequest(BaseModel):
    task: str  # explain, summarize, grammar, rewrite, custom_qa, enhance_blur, translate
    text: Optional[str] = None
    lines: Optional[List[str]] = None
    query: Optional[str] = None
    page_number: Optional[int] = None
    target_lang: Optional[str] = "Hindi"
