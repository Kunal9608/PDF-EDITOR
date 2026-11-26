import os
import io
import re
import json
import shutil
import base64
import tempfile
import requests
from typing import Optional, Dict, Any, List, Tuple
import fitz  # PyMuPDF
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
from backend.app.core.config import settings, RENDER_DIR
from backend.app.core.schemas import (
    BoundingBox,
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
)

def hex_to_rgb_float(hex_str: Optional[str]) -> Tuple[float, float, float]:
    """Converts #RRGGBB hex string to (r, g, b) floats in 0.0-1.0 range."""
    if not hex_str or not hex_str.startswith("#"):
        return (0.0, 0.0, 0.0)
    try:
        hex_clean = hex_str.lstrip("#")
        if len(hex_clean) == 3:
            hex_clean = "".join([c * 2 for c in hex_clean])
        r = int(hex_clean[0:2], 16) / 255.0
        g = int(hex_clean[2:4], 16) / 255.0
        b = int(hex_clean[4:6], 16) / 255.0
        return (r, g, b)
    except Exception:
        return (0.0, 0.0, 0.0)

def match_pdf_font(font_name: Optional[str], weight: Optional[str] = "normal", style: Optional[str] = "normal") -> str:
    """Matches font family, weight, and style to standard PyMuPDF 14 standard PDF fonts."""
    fn = (font_name or "").lower()
    is_bold = (weight == "bold" or "bold" in fn)
    is_italic = (style == "italic" or "italic" in fn or "oblique" in fn)

    if "times" in fn or "serif" in fn or "roman" in fn or "georgia" in fn or "playfair" in fn or "merriweather" in fn:
        if is_bold and is_italic:
            return "tibi"
        elif is_bold:
            return "tibo"
        elif is_italic:
            return "tiit"
        else:
            return "tiro"
    elif "courier" in fn or "mono" in fn or "jetbrains" in fn:
        if is_bold and is_italic:
            return "cobi"
        elif is_bold:
            return "cobo"
        elif is_italic:
            return "coit"
        else:
            return "cour"
    else:  # Sans-serif default (Helvetica/Arial)
        if is_bold and is_italic:
            return "hebi"
        elif is_bold:
            return "hebo"
        elif is_italic:
            return "heit"
        else:
            return "helv"

def _get_windows_ttf(font_name: Optional[str], weight: str = "normal", style: str = "normal") -> Optional[str]:
    """Maps matched font family/weight/style to crisp local TrueType fonts."""
    fn = (font_name or "").lower()
    is_bold = weight == "bold" or "bold" in fn
    is_italic = style == "italic" or "italic" in fn or "oblique" in fn
    fonts_dir = "C:/Windows/Fonts"

    if "dancing" in fn or "segoe script" in fn:
        candidates = ["segoescb.ttf", "segoesc.ttf"] if is_bold else ["segoesc.ttf"]
    elif "ink free" in fn:
        candidates = ["Inkfree.ttf"]
    elif "comic" in fn:
        candidates = ["comicz.ttf" if (is_bold and is_italic) else "comicbd.ttf" if is_bold else "comici.ttf" if is_italic else "comic.ttf"]
    elif "impact" in fn:
        candidates = ["impact.ttf"]
    elif "stencil" in fn:
        candidates = ["STENCIL.TTF"]
    elif "copperplate" in fn:
        candidates = ["COPRGTB.TTF", "COPRGTL.TTF"]
    elif "rockwell" in fn:
        candidates = ["ROCKBI.TTF" if (is_bold and is_italic) else "ROCKB.TTF" if is_bold else "ROCKI.TTF" if is_italic else "ROCK.TTF"]
    elif "garamond" in fn:
        candidates = ["GARABD.TTF" if is_bold else "GARAIT.TTF" if is_italic else "GARA.TTF"]
    elif "palatino" in fn:
        candidates = ["palabi.ttf" if (is_bold and is_italic) else "palab.ttf" if is_bold else "palai.ttf" if is_italic else "pala.ttf"]
    elif "georgia" in fn or "playfair" in fn or "merriweather" in fn:
        candidates = ["georgiaz.ttf" if (is_bold and is_italic) else "georgiab.ttf" if is_bold else "georgiai.ttf" if is_italic else "georgia.ttf"]
    elif "bahnschrift" in fn or "space grotesk" in fn:
        candidates = ["bahnschrift.ttf"]
    elif "consolas" in fn or "jetbrains" in fn:
        candidates = ["consolaz.ttf" if (is_bold and is_italic) else "consolab.ttf" if is_bold else "consolai.ttf" if is_italic else "consola.ttf"]
    elif "verdana" in fn:
        candidates = ["verdanaz.ttf" if (is_bold and is_italic) else "verdanab.ttf" if is_bold else "verdanai.ttf" if is_italic else "verdana.ttf"]
    elif "trebuchet" in fn:
        candidates = ["trebucbi.ttf" if (is_bold and is_italic) else "trebucbd.ttf" if is_bold else "trebucit.ttf" if is_italic else "trebuc.ttf"]
    elif "calibri" in fn or "poppins" in fn:
        candidates = ["calibriz.ttf" if (is_bold and is_italic) else "calibrib.ttf" if is_bold else "calibrii.ttf" if is_italic else "calibri.ttf"]
    elif "times" in fn or "serif" in fn or "roman" in fn:
        candidates = ["timesbi.ttf" if (is_bold and is_italic) else "timesbd.ttf" if is_bold else "timesi.ttf" if is_italic else "times.ttf"]
    elif "courier" in fn or "mono" in fn:
        candidates = ["courbi.ttf" if (is_bold and is_italic) else "courbd.ttf" if is_bold else "couri.ttf" if is_italic else "cour.ttf"]
    else:
        candidates = ["arialbi.ttf" if (is_bold and is_italic) else "arialbd.ttf" if is_bold else "ariali.ttf" if is_italic else "arial.ttf"]

    for c in candidates:
        p = os.path.join(fonts_dir, c)
        if os.path.exists(p):
            return p
    return None


def _resolve_page_font(page: fitz.Page, font_name: Optional[str], weight: str = "normal", style: str = "normal") -> str:
    """Registers custom TrueType font onto the PDF page when a distinct font is selected, falling back to Base14 codes."""
    fn = (font_name or "").lower()
    is_base = any(k in fn for k in ("helvetica", "arial", "times", "courier")) and not any(
        u in fn for u in ("georgia", "garamond", "palatino", "rockwell", "calibri", "verdana", "trebuchet", "impact", "stencil", "copperplate", "segoe script", "ink free", "dancing", "comic", "consolas", "jetbrains", "bahnschrift", "space grotesk", "poppins", "playfair", "merriweather")
    )
    if not is_base:
        ttf_path = _get_windows_ttf(font_name, weight, style)
        if ttf_path:
            safe_tag = "orb_" + re.sub(r"[^a-z0-9]", "", os.path.splitext(os.path.basename(ttf_path))[0].lower())
            try:
                page.insert_font(fontname=safe_tag, fontfile=ttf_path)
                return safe_tag
            except Exception:
                pass
    return match_pdf_font(font_name, weight, style)


def _detect_crop_font_vl(crop_pil: Optional[Image.Image]) -> Optional[Dict[str, str]]:
    """Uses NVIDIA Vision-Language model (nemotron-3.5-super-vl-120b-a12b) on the exact line crop to match font."""
    if crop_pil is None or not settings.NVIDIA_API_KEY:
        return None
    try:
        # Upscale small crops so VL sees serifs & stroke thickness clearly
        w, h = crop_pil.size
        if w < 240:
            scale = 240 / max(1, w)
            crop_pil = crop_pil.resize((int(w * scale), max(40, int(h * scale))), Image.Resampling.BICUBIC)
        buf = io.BytesIO()
        crop_pil.convert("RGB").save(buf, format="JPEG", quality=88)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")

        url = settings.NVIDIA_BASE_URL.rstrip("/") + "/chat/completions"
        headers = {
            "Authorization": f"Bearer {settings.NVIDIA_API_KEY}",
            "Content-Type": "application/json",
            "User-Agent": "ORBIT-PDF/1.0",
        }
        prompt_txt = (
            "Identify the exact font in this cropped text line. Reply ONLY with compact JSON: "
            '{"font_family": "Times-Roman" or "Helvetica" or "Courier", '
            '"font_weight": "normal" or "bold", "font_style": "normal" or "italic"}.'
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
            content_str = msg.get("content") or ""
            m = re.search(r"\{.*\}", content_str, re.DOTALL)
            if m:
                parsed = json.loads(m.group(0))
                return {
                    "font_family": parsed.get("font_family", "Helvetica"),
                    "font_weight": parsed.get("font_weight", "normal"),
                    "font_style": parsed.get("font_style", "normal"),
                }
            # Fallback to reasoning_content analysis if truncated before final JSON
            rc = (msg.get("reasoning_content") or "").lower()
            if rc:
                fam = "Times-Roman" if ("times" in rc or ("serif" in rc and "sans-serif" not in rc)) else ("Courier" if "courier" in rc else "Helvetica")
                wt = "bold" if "bold" in rc and "not bold" not in rc else "normal"
                st = "italic" if "italic" in rc and "not italic" not in rc else "normal"
                return {"font_family": fam, "font_weight": wt, "font_style": st}
    except Exception as e:
        print(f"[PDFEditorService] VL crop font match skipped: {e}")
    return None


def _sample_region_appearance(page: fitz.Page, target_rect: fitz.Rect) -> Dict[str, Any]:
    """Samples local paper background, ink color, grain, tight glyph height, tilt angle & VL crop."""
    has_bg_image = False
    try:
        for img_info in page.get_images(full=True):
            for r in page.get_image_rects(img_info[0]):
                if r.intersects(target_rect):
                    has_bg_image = True
                    break
            if has_bg_image:
                break
    except Exception:
        has_bg_image = len(page.get_images()) > 0

    info: Dict[str, Any] = {
        "bg_rgb": (1.0, 1.0, 1.0),
        "ink_rgb": (0.12, 0.16, 0.23),
        "grain_std": 0.0,
        "has_bg_image": has_bg_image,
        "crop_pil": None,
        "glyph_h_pt": None,
        "ink_top_pt": target_rect.y0,
        "ink_left_pt": target_rect.x0,
        "tilt_deg": 0.0,
    }

    try:
        pad = 6.0
        sample_rect = fitz.Rect(
            max(0, target_rect.x0 - pad),
            max(0, target_rect.y0 - pad),
            min(page.rect.width, target_rect.x1 + pad),
            min(page.rect.height, target_rect.y1 + pad),
        )
        dpi = 220
        pix = page.get_pixmap(clip=sample_rect, dpi=dpi)
        arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)[:, :, :3]
        info["crop_pil"] = Image.fromarray(arr)
        lum = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]

        bg_thresh = np.percentile(lum, 55)
        bg_pixels = arr[lum >= bg_thresh]
        if len(bg_pixels) > 0:
            med_bg = np.median(bg_pixels, axis=0)
            info["bg_rgb"] = (float(med_bg[0]) / 255.0, float(med_bg[1]) / 255.0, float(med_bg[2]) / 255.0)
            info["grain_std"] = float(np.std(bg_pixels))

        bg_lum = 0.299 * info["bg_rgb"][0] * 255 + 0.587 * info["bg_rgb"][1] * 255 + 0.114 * info["bg_rgb"][2] * 255
        ink_mask = lum <= min(175.0, bg_lum - 28.0)
        ink_pixels = arr[ink_mask]
        if len(ink_pixels) > 4:
            ink_lums = lum[ink_mask]
            core_pixels = ink_pixels[ink_lums <= np.percentile(ink_lums, 25)]
            med_ink = np.median(core_pixels if len(core_pixels) > 0 else ink_pixels, axis=0)
            info["ink_rgb"] = (float(med_ink[0]) / 255.0, float(med_ink[1]) / 255.0, float(med_ink[2]) / 255.0)

            # Restrict glyph height measurement to inner region excluding border pad
            px_per_pt = dpi / 72.0
            pad_px = int(pad * px_per_pt)
            inner_mask = ink_mask[pad_px:max(pad_px + 2, arr.shape[0] - pad_px), pad_px:max(pad_px + 2, arr.shape[1] - pad_px)]
            if inner_mask.size > 0 and np.any(inner_mask):
                ys, xs = np.where(inner_mask)
                info["glyph_h_pt"] = max(4.5, float(ys.max() - ys.min() + 1) / px_per_pt)
                info["ink_top_pt"] = target_rect.y0 + (float(ys.min()) / px_per_pt)
                info["ink_left_pt"] = target_rect.x0 + (float(xs.min()) / px_per_pt)

                # Estimate subtle paper tilt angle via weighted median slope across X slices
                if xs.max() - xs.min() > 30:
                    coef = np.polyfit(xs, ys, 1)
                    angle = float(np.degrees(np.arctan(coef[0])))
                    if abs(angle) <= 6.0:
                        info["tilt_deg"] = -angle
    except Exception:
        pass

    return info


def _insert_photo_blended_text_patch(
    page: fitz.Page,
    target_rect: fitz.Rect,
    text: str,
    bg_rgb: Tuple[float, float, float],
    ink_rgb: Tuple[float, float, float],
    grain_std: float,
    font_name: Optional[str],
    font_weight: str,
    font_style: str,
    font_size: float,
    ink_left_pt: float,
    ink_top_pt: float,
    blur: float = 0.5,
    tilt_deg: float = 0.0,
    transparent_bg: bool = False,
    expand_on_rotate: bool = False,
    allow_autofit: bool = True,
):
    """Renders replacement text using matched TrueType font onto a feathered grain-matched paper patch or transparent ink overlay."""
    px_per_pt = 4.0  # 288 DPI supersampled crispness before soft optical blur
    w_px = max(40, int(target_rect.width * px_per_pt))
    h_px = max(24, int(target_rect.height * px_per_pt))

    ttf_path = _get_windows_ttf(font_name, font_weight, font_style)
    px_font_size = max(12, int(font_size * px_per_pt))
    try:
        pil_font = ImageFont.truetype(ttf_path, px_font_size) if ttf_path else ImageFont.load_default()
    except Exception:
        pil_font = ImageFont.load_default()

    ir = int(max(0, min(255, ink_rgb[0] * 255)))
    ig = int(max(0, min(255, ink_rgb[1] * 255)))
    ib = int(max(0, min(255, ink_rgb[2] * 255)))

    draw_x = max(2, int((ink_left_pt - target_rect.x0) * px_per_pt))
    draw_y = max(1, int((ink_top_pt - target_rect.y0) * px_per_pt) - int(px_font_size * 0.12))

    lines_list = text.splitlines() if text else []
    place_rect = fitz.Rect(target_rect)

    if lines_list:
        probe_draw = ImageDraw.Draw(Image.new("RGBA", (10, 10), (0, 0, 0, 0)))
        longest = max(lines_list, key=lambda ln: probe_draw.textbbox((0, 0), ln, font=pil_font)[2])
        measured = probe_draw.textbbox((0, 0), longest, font=pil_font)
        rendered_w = max(1, measured[2] - measured[0])
        rendered_h = max(1, (measured[3] - measured[1]) * len(lines_list))
        max_avail_w = max(20, w_px - draw_x - 4)

        if allow_autofit and rendered_w > max_avail_w:
            shrink = max(0.55, max_avail_w / rendered_w)
            px_font_size = max(10, int(px_font_size * shrink))
            try:
                pil_font = ImageFont.truetype(ttf_path, px_font_size) if ttf_path else ImageFont.load_default()
            except Exception:
                pass
        elif not allow_autofit:
            need_w = draw_x + rendered_w + 16
            need_h = max(h_px, draw_y + int(rendered_h * 1.25) + 12)
            if need_w > w_px:
                w_px = need_w
                if not expand_on_rotate:
                    place_rect.x1 = place_rect.x0 + (w_px / px_per_pt)
            if need_h > h_px:
                h_px = need_h
                if not expand_on_rotate:
                    place_rect.y1 = place_rect.y0 + (h_px / px_per_pt)

    txt_layer = Image.new("RGBA", (w_px, h_px), (0, 0, 0, 0))
    draw = ImageDraw.Draw(txt_layer)
    if lines_list:
        line_step = max(px_font_size + 4, int((h_px - draw_y) / max(1, len(lines_list))))
        for idx, ln in enumerate(lines_list):
            draw.text((draw_x, draw_y + idx * line_step), ln, fill=(ir, ig, ib, 245), font=pil_font)

    blur_radius = max(0.35, min(1.3, blur * 1.1))
    if lines_list:
        txt_layer = txt_layer.filter(ImageFilter.GaussianBlur(radius=blur_radius))

    if abs(tilt_deg) > 0.15:
        if expand_on_rotate:
            pad_px = 8
            padded = Image.new("RGBA", (w_px + pad_px * 2, h_px + pad_px * 2), (0, 0, 0, 0))
            padded.paste(txt_layer, (pad_px, pad_px))
            txt_layer = padded.rotate(tilt_deg, resample=Image.Resampling.BICUBIC, expand=True)
            w_px, h_px = txt_layer.size
            cx = (target_rect.x0 + target_rect.x1) / 2.0
            cy = (target_rect.y0 + target_rect.y1) / 2.0
            w_pt = w_px / px_per_pt
            h_pt = h_px / px_per_pt
            place_rect = fitz.Rect(cx - w_pt / 2.0, cy - h_pt / 2.0, cx + w_pt / 2.0, cy + h_pt / 2.0)
        else:
            txt_layer = txt_layer.rotate(tilt_deg, resample=Image.Resampling.BICUBIC, expand=False)

    if transparent_bg:
        comp_arr = np.array(txt_layer)
        if grain_std > 2.0:
            ink_grain = np.random.normal(0, min(3.5, grain_std * 0.25), (h_px, w_px, 3))
            ink_mask = comp_arr[:, :, 3] > 10
            comp_arr[ink_mask, :3] = np.clip(
                comp_arr[ink_mask, :3].astype(np.float32) + ink_grain[ink_mask], 0, 255
            ).astype(np.uint8)
    else:
        r_u8 = int(max(0, min(255, bg_rgb[0] * 255)))
        g_u8 = int(max(0, min(255, bg_rgb[1] * 255)))
        b_u8 = int(max(0, min(255, bg_rgb[2] * 255)))

        patch = np.zeros((h_px, w_px, 4), dtype=np.uint8)
        patch[:, :, 0] = r_u8
        patch[:, :, 1] = g_u8
        patch[:, :, 2] = b_u8
        patch[:, :, 3] = 255

        if grain_std > 1.5:
            noise = np.random.normal(0, min(5.5, grain_std * 0.42), (h_px, w_px, 3))
            patch[:, :, :3] = np.clip(patch[:, :, :3].astype(np.float32) + noise, 0, 255).astype(np.uint8)

        patch_pil = Image.fromarray(patch, mode="RGBA")
        composited = Image.alpha_composite(patch_pil, txt_layer)
        comp_arr = np.array(composited)

        if grain_std > 2.0:
            ink_grain = np.random.normal(0, min(3.5, grain_std * 0.25), (h_px, w_px, 3))
            comp_arr[:, :, :3] = np.clip(comp_arr[:, :, :3].astype(np.float32) + ink_grain, 0, 255).astype(np.uint8)

        # Soft alpha feather on outer 4px border
        alpha = np.full((h_px, w_px), 255, dtype=np.uint8)
        border = min(4, w_px // 6, h_px // 6)
        if border >= 1:
            for i in range(border):
                val = int(255 * ((i + 1) / (border + 1)))
                alpha[i, :] = np.minimum(alpha[i, :], val)
                alpha[h_px - 1 - i, :] = np.minimum(alpha[h_px - 1 - i, :], val)
                alpha[:, i] = np.minimum(alpha[:, i], val)
                alpha[:, w_px - 1 - i] = np.minimum(alpha[:, w_px - 1 - i], val)
        comp_arr[:, :, 3] = alpha

    final_img = Image.fromarray(comp_arr, mode="RGBA")
    buf = io.BytesIO()
    final_img.save(buf, format="PNG")
    page.insert_image(place_rect, stream=buf.getvalue())


def insert_softened_text(
    page: fitz.Page,
    point: fitz.Point,
    text: str,
    fontsize: float,
    fontname: str,
    color: Tuple[float, float, float],
    blur: float = 0.0,
    rotation: float = 0.0,
    pivot: Optional[fitz.Point] = None,
):
    """Inserts text into PDF page with optional scan blur simulation and arbitrary rotation."""
    morph_arg = None
    if abs(rotation) >= 0.15:
        rot_pivot = pivot if pivot is not None else point
        morph_arg = (rot_pivot, fitz.Matrix(-rotation))

    if blur and blur > 0.05:
        radius = min(1.5, blur * 0.4)
        for dx, dy in [(-radius, 0), (radius, 0), (0, -radius), (0, radius)]:
            page.insert_text(
                fitz.Point(point.x + dx, point.y + dy),
                text,
                fontsize=fontsize,
                fontname=fontname,
                color=color,
                fill_opacity=0.3,
                morph=morph_arg,
            )
        page.insert_text(
            point,
            text,
            fontsize=fontsize,
            fontname=fontname,
            color=color,
            fill_opacity=0.85,
            morph=morph_arg,
        )
    else:
        page.insert_text(
            point,
            text,
            fontsize=fontsize,
            fontname=fontname,
            color=color,
            morph=morph_arg,
        )

class PDFEditorService:
    """High-Fidelity PDF Editing Engine for Existing Content Manipulation."""

    @staticmethod
    def edit_existing_text(
        pdf_path: str,
        output_path: str,
        op: TextEditOperation,
    ) -> Dict[str, Any]:
        """
        Genuine existing PDF text editing:
        1. Identifies the target text bounding box.
        2. Applies native PDF redaction to permanently strip original text from content stream.
        3. Formulates font, color, and size matching the original text.
        4. Re-inserts the modified text with proper word wrapping and alignment.
        """
        doc = fitz.open(pdf_path)
        page_idx = op.page_number - 1
        if not (0 <= page_idx < len(doc)):
            doc.close()
            raise ValueError(f"Page {op.page_number} out of range (Total: {len(doc)})")

        page = doc[page_idx]
        b = op.target_bbox

        # Build rect with small padding
        target_rect = fitz.Rect(
            b.x - 1.0,
            b.y - 1.0,
            b.x + b.width + 1.0,
            b.y + b.height + 1.0,
        )

        # Sample local paper background, ink color, grain, tight glyph height & tilt BEFORE redacting
        app_info = _sample_region_appearance(page, target_rect)
        bg_rgb = app_info["bg_rgb"]
        sampled_ink_rgb = app_info["ink_rgb"]
        grain_std = app_info["grain_std"]
        has_bg_image = app_info["has_bg_image"]

        # 1. Native Redaction: Cleanly removes vector text characters if present
        redact = page.add_redact_annot(target_rect, fill=None if has_bg_image else (1, 1, 1))
        page.apply_redactions(images=fitz.PDF_REDACT_IMAGE_NONE)

        # 2. Match font family, weight, size & color
        matched_font_name = op.font_name or "Helvetica"
        matched_weight = op.font_weight or "normal"
        matched_style = op.font_style or "normal"
        font_size = op.font_size or 12.0
        user_resized = op.new_bbox is not None or bool(getattr(op, "lock_font_size", False))

        if has_bg_image and getattr(op, "auto_match_font", True):
            # Ask NVIDIA VL on exact line crop to guarantee identical Serif/Sans/Mono & weight match
            vl_font = _detect_crop_font_vl(app_info.get("crop_pil"))
            if vl_font:
                matched_font_name = vl_font["font_family"]
                matched_weight = vl_font["font_weight"]
                matched_style = vl_font["font_style"]
            if (not user_resized) and app_info.get("glyph_h_pt") and (not op.font_size or abs(op.font_size - b.height) < 3.5):
                font_size = round(max(6.5, min(app_info["glyph_h_pt"] / 0.76, 28.0)), 1)

        font_code = _resolve_page_font(page, matched_font_name, matched_weight, matched_style)
        if has_bg_image and (not op.font_color or op.font_color.lower() in ("#000000", "#1e293b", "#0f172a")):
            color_rgb = sampled_ink_rgb
        else:
            color_rgb = hex_to_rgb_float(op.font_color)

        align_code = 0  # 0: Left, 1: Center, 2: Right, 3: Justify
        if op.alignment == "center":
            align_code = 1
        elif op.alignment == "right":
            align_code = 2
        elif op.alignment == "justify":
            align_code = 3

        # 3. Intelligent box expansion if new text is longer (only when user didn't resize box explicitly)
        est_char_len = len(op.new_text)
        orig_char_len = max(1, len(op.original_text))

        if (not user_resized) and est_char_len > orig_char_len * 2:
            font_size = max(8.0, font_size * 0.9)

        # 4. Insert updated text with exact typography, baseline preservation, move/resize & rotation
        dest_box = op.new_bbox if op.new_bbox else b
        dest_rect = fitz.Rect(dest_box.x - 1.5, dest_box.y - 1.5, dest_box.x + dest_box.width + 1.5, dest_box.y + dest_box.height + 1.5)
        user_rot = getattr(op, "rotation", 0.0) or 0.0
        needs_transform = bool(op.new_bbox) or abs(user_rot) >= 0.5 or user_resized

        blur_val = getattr(op, "blur", 0.0) or (0.5 if has_bg_image else 0.0)
        if has_bg_image:
            if needs_transform:
                # Step A: Erase old location seamlessly into local paper grain
                _insert_photo_blended_text_patch(
                    page=page,
                    target_rect=target_rect,
                    text="",
                    bg_rgb=bg_rgb,
                    ink_rgb=color_rgb,
                    grain_std=grain_std,
                    font_name=matched_font_name,
                    font_weight=matched_weight,
                    font_style=matched_style,
                    font_size=font_size,
                    ink_left_pt=b.x,
                    ink_top_pt=b.y,
                )
                moved_far = abs(dest_box.x - b.x) > 4 or abs(dest_box.y - b.y) > 4
                if moved_far:
                    dest_info = _sample_region_appearance(page, dest_rect)
                    bg_rgb = dest_info["bg_rgb"]
                    grain_std = dest_info["grain_std"]

                # Step B: Draw transformed/rotated/resized text cleanly without clipping or covering surroundings
                patch_tilt = -user_rot if abs(user_rot) >= 0.5 else app_info.get("tilt_deg", 0.0)
                _insert_photo_blended_text_patch(
                    page=page,
                    target_rect=dest_rect,
                    text=op.new_text,
                    bg_rgb=bg_rgb,
                    ink_rgb=color_rgb,
                    grain_std=grain_std,
                    font_name=matched_font_name,
                    font_weight=matched_weight,
                    font_style=matched_style,
                    font_size=font_size,
                    ink_left_pt=dest_box.x,
                    ink_top_pt=dest_box.y,
                    blur=blur_val,
                    tilt_deg=patch_tilt,
                    transparent_bg=True,
                    expand_on_rotate=(abs(user_rot) >= 0.5),
                    allow_autofit=False,
                )
            else:
                _insert_photo_blended_text_patch(
                    page=page,
                    target_rect=dest_rect,
                    text=op.new_text,
                    bg_rgb=bg_rgb,
                    ink_rgb=color_rgb,
                    grain_std=grain_std,
                    font_name=matched_font_name,
                    font_weight=matched_weight,
                    font_style=matched_style,
                    font_size=font_size,
                    ink_left_pt=app_info.get("ink_left_pt", b.x),
                    ink_top_pt=app_info.get("ink_top_pt", b.y),
                    blur=blur_val,
                    tilt_deg=app_info.get("tilt_deg", 0.0),
                )

            # Keep invisible searchable text in PDF stream for Ctrl+F and text extraction
            baseline_y = dest_box.y + max(font_size * 0.88, dest_box.height * 0.82)
            piv = fitz.Point(dest_box.x + dest_box.width / 2.0, dest_box.y + dest_box.height / 2.0)
            page.insert_text(
                fitz.Point(dest_box.x, baseline_y),
                op.new_text,
                fontsize=font_size,
                fontname=font_code,
                render_mode=3,
                morph=(piv, fitz.Matrix(-user_rot)) if abs(user_rot) >= 0.2 else None,
            )
        else:
            piv = fitz.Point(dest_box.x + dest_box.width / 2.0, dest_box.y + dest_box.height / 2.0)
            if "\n" not in op.new_text:
                baseline_y = dest_box.y + max(font_size * 0.88, dest_box.height * 0.82)
                insert_softened_text(
                    page,
                    fitz.Point(dest_box.x, baseline_y),
                    op.new_text,
                    fontsize=font_size,
                    fontname=font_code,
                    color=color_rgb,
                    blur=blur_val,
                    rotation=user_rot,
                    pivot=piv,
                )
            else:
                lines = op.new_text.splitlines()
                line_height = max(font_size * 1.25, dest_box.height / max(1, len(lines)))
                for l_idx, line_str in enumerate(lines):
                    line_baseline = dest_box.y + (l_idx * line_height) + (font_size * 0.88)
                    insert_softened_text(
                        page,
                        fitz.Point(dest_box.x, line_baseline),
                        line_str,
                        fontsize=font_size,
                        fontname=font_code,
                        color=color_rgb,
                        blur=blur_val,
                        rotation=user_rot,
                        pivot=piv,
                    )

        # Save to output path
        doc.save(output_path, garbage=3, deflate=True)
        doc.close()

        # Invalidate preview cache for this page
        PDFEditorService._clear_page_cache(output_path, op.page_number)

        return {
            "status": "success",
            "page_number": op.page_number,
            "original_text": op.original_text,
            "new_text": op.new_text,
            "font_used": font_code,
            "font_name_used": matched_font_name,
            "font_weight_used": matched_weight,
            "font_style_used": matched_style,
            "font_size": font_size,
            "color_used": f"#{int(color_rgb[0]*255):02x}{int(color_rgb[1]*255):02x}{int(color_rgb[2]*255):02x}",
        }

    @staticmethod
    def add_text_element(pdf_path: str, output_path: str, op: AddTextOperation) -> Dict[str, Any]:
        """Inserts a new text block into the document."""
        doc = fitz.open(pdf_path)
        page_idx = op.page_number - 1
        page = doc[page_idx]

        b = op.position
        rect = fitz.Rect(b.x, b.y, b.x + max(40.0, b.width), b.y + max(20.0, b.height))

        font_code = _resolve_page_font(page, op.font_name, op.font_weight, op.font_style)
        color_rgb = hex_to_rgb_float(op.font_color)

        align_code = 0
        if op.alignment == "center":
            align_code = 1
        elif op.alignment == "right":
            align_code = 2

        rot = getattr(op, "rotation", 0.0) or 0.0
        if abs(rot) >= 0.2:
            piv = fitz.Point(rect.x0 + rect.width / 2.0, rect.y0 + rect.height / 2.0)
            baseline_y = rect.y0 + max(op.font_size * 0.88, rect.height * 0.72)
            insert_softened_text(
                page,
                fitz.Point(rect.x0, baseline_y),
                op.text,
                fontsize=op.font_size,
                fontname=font_code,
                color=color_rgb,
                blur=0.0,
                rotation=rot,
                pivot=piv,
            )
        else:
            page.insert_textbox(
                rect,
                op.text,
                fontsize=op.font_size,
                fontname=font_code,
                color=color_rgb,
                align=align_code,
            )

        doc.save(output_path, garbage=3, deflate=True)
        doc.close()
        PDFEditorService._clear_page_cache(output_path, op.page_number)
        return {"status": "success", "text": op.text}

    @staticmethod
    def add_shape_element(pdf_path: str, output_path: str, op: AddShapeOperation) -> Dict[str, Any]:
        """Draws a selectable/removable vector shape annotation on the document."""
        doc = fitz.open(pdf_path)
        page_idx = op.page_number - 1
        page = doc[page_idx]

        b = op.bbox
        rect = fitz.Rect(b.x, b.y, b.x + max(4.0, b.width), b.y + max(2.0, b.height))

        stroke_rgb = hex_to_rgb_float(op.stroke_color) if op.stroke_color else (1.0, 0.42, 0.0)
        fill_rgb = hex_to_rgb_float(op.fill_color) if op.fill_color else None

        if op.shape_type == "circle":
            annot = page.add_circle_annot(rect)
            colors = {"stroke": stroke_rgb}
            if fill_rgb:
                colors["fill"] = fill_rgb
            annot.set_colors(**colors)
            annot.set_border(width=op.stroke_width)
            annot.set_opacity(op.opacity)
            annot.update()
        elif op.shape_type in ("line", "arrow"):
            p1 = fitz.Point(b.x, b.y)
            p2 = fitz.Point(b.x + max(6.0, b.width), b.y + b.height)
            annot = page.add_line_annot(p1, p2)
            annot.set_colors(stroke=stroke_rgb)
            annot.set_border(width=op.stroke_width)
            annot.set_opacity(op.opacity)
            annot.update()
        else:  # rect
            annot = page.add_rect_annot(rect)
            colors = {"stroke": stroke_rgb}
            if fill_rgb:
                colors["fill"] = fill_rgb
            annot.set_colors(**colors)
            annot.set_border(width=op.stroke_width)
            annot.set_opacity(op.opacity)
            annot.update()

        ar = annot.rect
        annot_meta = {
            "id": f"annot_{op.page_number}_{annot.xref}",
            "annot_type": op.shape_type,
            "xref": int(annot.xref),
            "bbox": {"x": float(ar.x0), "y": float(ar.y0), "width": float(ar.width), "height": float(ar.height)},
        }

        doc.save(output_path, garbage=3, deflate=True)
        doc.close()
        PDFEditorService._clear_page_cache(output_path, op.page_number)
        return {"status": "success", "shape_type": op.shape_type, "annotation": annot_meta}

    @staticmethod
    def add_image_element(pdf_path: str, output_path: str, op: AddImageOperation) -> Dict[str, Any]:
        """Inserts an image into target rectangle."""
        doc = fitz.open(pdf_path)
        page_idx = op.page_number - 1
        page = doc[page_idx]

        b = op.bbox
        rect = fitz.Rect(b.x, b.y, b.x + b.width, b.y + b.height)

        # Decode base64
        raw_b64 = op.image_base64
        if "," in raw_b64:
            raw_b64 = raw_b64.split(",")[1]

        img_bytes = base64.b64decode(raw_b64)
        xref = page.insert_image(rect, stream=img_bytes)

        doc.save(output_path, garbage=3, deflate=True)
        doc.close()
        PDFEditorService._clear_page_cache(output_path, op.page_number)
        return {"status": "success", "bbox": b.model_dump(), "xref": int(xref or 0)}

    @staticmethod
    def remove_image_element(pdf_path: str, output_path: str, op: RemoveImageOperation) -> Dict[str, Any]:
        """Cleanly removes a placed QR code, signature, stamp, or embedded image without harming background scans."""
        doc = fitz.open(pdf_path)
        page = doc[op.page_number - 1]
        page_area = max(1.0, page.rect.width * page.rect.height)
        removed_xrefs = []

        target_rect = None
        if op.bbox is not None:
            b = op.bbox
            target_rect = fitz.Rect(b.x, b.y, b.x + b.width, b.y + b.height)

        page_imgs = {x[0]: (x[2], x[3]) for x in page.get_images(full=True)}

        def _is_safe_overlay_xref(xref_val: int) -> bool:
            dims = page_imgs.get(xref_val)
            if not dims or (dims[0] <= 2 and dims[1] <= 2):
                return False
            for r in page.get_image_rects(xref_val):
                if (r.width * r.height) >= page_area * 0.72:
                    return False
            return True

        if op.xref and _is_safe_overlay_xref(op.xref):
            page.delete_image(op.xref)
            removed_xrefs.append(op.xref)
        elif target_rect is not None:
            for xref_val in list(page_imgs.keys()):
                if not _is_safe_overlay_xref(xref_val):
                    continue
                for r in page.get_image_rects(xref_val):
                    if r.intersects(target_rect):
                        page.delete_image(xref_val)
                        removed_xrefs.append(xref_val)
                        break

        # Fallback only when no embedded overlay image matched (e.g. flattened bitmap inside scan)
        if not removed_xrefs and target_rect is not None:
            app_info = _sample_region_appearance(page, target_rect)
            has_bg = app_info["has_bg_image"]
            page.add_redact_annot(target_rect, fill=None if has_bg else (1, 1, 1))
            page.apply_redactions(images=fitz.PDF_REDACT_IMAGE_NONE)
            if has_bg:
                _insert_photo_blended_text_patch(
                    page=page,
                    target_rect=target_rect,
                    text="",
                    bg_rgb=app_info["bg_rgb"],
                    ink_rgb=app_info["ink_rgb"],
                    grain_std=app_info["grain_std"],
                    font_name="Helvetica",
                    font_weight="normal",
                    font_style="normal",
                    font_size=10.0,
                    ink_left_pt=target_rect.x0,
                    ink_top_pt=target_rect.y0,
                )

        doc.save(output_path, garbage=3, deflate=True)
        doc.close()
        PDFEditorService._clear_page_cache(output_path, op.page_number)
        return {"status": "success", "removed_xrefs": removed_xrefs}

    @staticmethod
    def add_annotation_element(pdf_path: str, output_path: str, op: AddAnnotationOperation) -> Dict[str, Any]:
        """Adds native PDF highlight, underline, strikeout, or sticky note annotation."""
        doc = fitz.open(pdf_path)
        page = doc[op.page_number - 1]
        b = op.bbox
        rect = fitz.Rect(b.x, b.y, b.x + max(4.0, b.width), b.y + max(4.0, b.height))
        color_rgb = hex_to_rgb_float(op.color)

        if op.annot_type == "highlight":
            annot = page.add_highlight_annot(rect)
            annot.set_colors(stroke=color_rgb)
            annot.set_opacity(0.45)
            annot.update()
        elif op.annot_type == "underline":
            annot = page.add_underline_annot(rect)
            annot.set_colors(stroke=color_rgb)
            annot.update()
        elif op.annot_type == "strikeout":
            annot = page.add_strikeout_annot(rect)
            annot.set_colors(stroke=color_rgb)
            annot.update()
        else:  # sticky note
            annot = page.add_text_annot(fitz.Point(b.x, b.y), op.contents or "Note")
            annot.set_colors(stroke=color_rgb)
            annot.update()

        ar = annot.rect
        annot_meta = {
            "id": f"annot_{op.page_number}_{annot.xref}",
            "annot_type": op.annot_type,
            "xref": int(annot.xref),
            "bbox": {"x": float(ar.x0), "y": float(ar.y0), "width": float(ar.width), "height": float(ar.height)},
            "contents": op.contents,
        }

        doc.save(output_path, garbage=3, deflate=True)
        doc.close()
        PDFEditorService._clear_page_cache(output_path, op.page_number)
        return {"status": "success", "annot_type": op.annot_type, "annotation": annot_meta}

    @staticmethod
    def add_ink_element(pdf_path: str, output_path: str, op: AddInkOperation) -> Dict[str, Any]:
        """Adds selectable/removable freehand ink annotation strokes onto the PDF page."""
        doc = fitz.open(pdf_path)
        page = doc[op.page_number - 1]
        color_rgb = hex_to_rgb_float(op.color)

        valid_strokes = [[(p[0], p[1]) for p in stroke] for stroke in op.strokes if len(stroke) >= 2]
        annot_meta = None
        if valid_strokes:
            annot = page.add_ink_annot(valid_strokes)
            annot.set_colors(stroke=color_rgb)
            annot.set_border(width=op.width)
            annot.set_opacity(op.opacity)
            annot.update()
            ar = annot.rect
            annot_meta = {
                "id": f"annot_{op.page_number}_{annot.xref}",
                "annot_type": "ink",
                "xref": int(annot.xref),
                "bbox": {"x": float(ar.x0), "y": float(ar.y0), "width": float(ar.width), "height": float(ar.height)},
            }

        doc.save(output_path, garbage=3, deflate=True)
        doc.close()
        PDFEditorService._clear_page_cache(output_path, op.page_number)
        return {"status": "success", "strokes": len(valid_strokes), "annotation": annot_meta}

    @staticmethod
    def remove_annotation_element(pdf_path: str, output_path: str, op: RemoveAnnotationOperation) -> Dict[str, Any]:
        """Cleanly removes a highlight, underline, sticky note, shape, or freehand drawing annotation."""
        doc = fitz.open(pdf_path)
        page = doc[op.page_number - 1]
        removed = []
        target_rect = None
        if op.bbox is not None:
            b = op.bbox
            target_rect = fitz.Rect(b.x - 4, b.y - 4, b.x + b.width + 4, b.y + b.height + 4)

        for annot in list(page.annots() or []):
            if op.xref and annot.xref == op.xref:
                page.delete_annot(annot)
                removed.append(int(op.xref))
                break
            if target_rect is not None and annot.rect.intersects(target_rect):
                removed.append(int(annot.xref))
                page.delete_annot(annot)
                break

        doc.save(output_path, garbage=3, deflate=True)
        doc.close()
        PDFEditorService._clear_page_cache(output_path, op.page_number)
        return {"status": "success", "removed_xrefs": removed}

    @staticmethod
    def add_watermark_all_pages(pdf_path: str, output_path: str, op: AddWatermarkOperation) -> Dict[str, Any]:
        """Applies a configurable text watermark (position, size, opacity, rotation) to one or all pages."""
        doc = fitz.open(pdf_path)
        color_rgb = hex_to_rgb_float(op.color)
        angle = float(getattr(op, "angle", -45.0) or 0.0)
        font_size = max(8.0, float(getattr(op, "font_size", 44.0) or 44.0))
        target_page = getattr(op, "page_number", None)
        bbox = getattr(op, "bbox", None)

        for page_idx, page in enumerate(doc):
            if target_page is not None and (page_idx + 1) != target_page:
                continue
            w, h = page.rect.width, page.rect.height
            tw = fitz.get_text_length(op.text, fontname="hebo", fontsize=font_size)
            if bbox is not None:
                cx = bbox.x + bbox.width / 2.0
                cy = bbox.y + bbox.height / 2.0
            else:
                cx = w / 2.0
                cy = h / 2.0
            pt = fitz.Point(cx - tw / 2.0, cy + font_size * 0.35)
            piv = fitz.Point(cx, cy)
            morph_arg = (piv, fitz.Matrix(-angle)) if abs(angle) >= 0.15 else None
            page.insert_text(
                pt,
                op.text,
                fontsize=font_size,
                fontname="hebo",
                color=color_rgb,
                fill_opacity=op.opacity,
                morph=morph_arg,
            )
            PDFEditorService._clear_page_cache(output_path, page_idx + 1)

        doc.save(output_path, garbage=3, deflate=True)
        doc.close()
        return {"status": "success", "watermark": op.text}

    @staticmethod
    def delete_element(pdf_path: str, output_path: str, op: DeleteElementOperation) -> Dict[str, Any]:
        """Cleanly removes text/content inside target bounding box (supports both native and scanned/photo pages)."""
        doc = fitz.open(pdf_path)
        page = doc[op.page_number - 1]
        b = op.bbox
        rect = fitz.Rect(b.x - 1, b.y - 1, b.x + b.width + 1, b.y + b.height + 1)
        app_info = _sample_region_appearance(page, rect)
        has_bg_image = app_info["has_bg_image"]
        page.add_redact_annot(rect, fill=None if has_bg_image else ((1, 1, 1) if op.fill_white else None))
        page.apply_redactions(images=fitz.PDF_REDACT_IMAGE_NONE)
        if has_bg_image and op.fill_white:
            _insert_photo_blended_text_patch(
                page=page,
                target_rect=rect,
                text="",
                bg_rgb=app_info["bg_rgb"],
                ink_rgb=app_info["ink_rgb"],
                grain_std=app_info["grain_std"],
                font_name="Helvetica",
                font_weight="normal",
                font_style="normal",
                font_size=10.0,
                ink_left_pt=rect.x0,
                ink_top_pt=rect.y0,
            )
        doc.save(output_path, garbage=3, deflate=True)
        doc.close()
        PDFEditorService._clear_page_cache(output_path, op.page_number)
        return {"status": "success"}

    @staticmethod
    def _clear_page_cache(pdf_path: str, page_number: int):
        """Cleans rendered previews so the canvas immediately reflects changes."""
        doc_filename = os.path.basename(pdf_path)
        # Extract doc_id if present
        doc_id = doc_filename.split("_step_")[0].split("_")[0] if "_" in doc_filename else ""
        patterns = [
            f"*{doc_id}*p_{page_number}_*.png" if doc_id else f"*_p_{page_number}_*.png",
            f"*_page_{page_number}_*.png",
        ]
        for pattern in patterns:
            for f in RENDER_DIR.glob(pattern):
                try:
                    f.unlink(missing_ok=True)
                except OSError:
                    pass
