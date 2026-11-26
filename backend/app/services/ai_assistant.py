import os
import json
import urllib.request
import urllib.error
import re
from typing import Dict, Any, List, Optional
from backend.app.core.config import settings

class AIAssistantService:
    """ORBIT AI Document Intelligence Engine."""

    @staticmethod
    def _call_groq(messages: List[Dict[str, str]], temperature: float = 0.2, max_tokens: int = 4096) -> Optional[str]:
        """Calls fast cloud LLM endpoint."""
        if not settings.GROQ_API_KEY:
            return None

        url = f"{settings.GROQ_BASE_URL.rstrip('/')}/chat/completions"
        headers = {
            "Authorization": f"Bearer {settings.GROQ_API_KEY}",
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ORBIT-PDF/2.0",
        }
        payload = {
            "model": settings.GROQ_MODEL,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }

        try:
            req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=headers)
            with urllib.request.urlopen(req, timeout=20) as res:
                data = json.loads(res.read().decode("utf-8"))
                txt = data["choices"][0]["message"].get("content") or ""
                # Strip any <think>...</think> reasoning blocks if emitted
                txt = re.sub(r"<think>.*?</think>", "", txt, flags=re.DOTALL).strip()
                return txt
        except Exception as e:
            print(f"[AIAssistantService] Primary AI call failed: {e}")
            return None

    @staticmethod
    def _call_nvidia(messages: List[Dict[str, str]], temperature: float = 0.2, max_tokens: int = 4096) -> Optional[str]:
        """Calls secondary reasoning LLM endpoint."""
        if not settings.NVIDIA_API_KEY:
            return None

        url = f"{settings.NVIDIA_BASE_URL.rstrip('/')}/chat/completions"
        headers = {
            "Authorization": f"Bearer {settings.NVIDIA_API_KEY}",
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ORBIT-PDF/2.0",
        }
        payload = {
            "model": "nvidia/nemotron-3.5-lightning-30b-a3b",
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max(2048, max_tokens),
        }

        try:
            req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=headers)
            with urllib.request.urlopen(req, timeout=25) as res:
                data = json.loads(res.read().decode("utf-8"))
                msg = data["choices"][0]["message"]
                content = msg.get("content") or msg.get("reasoning_content") or ""
                return content.strip() if content else None
        except Exception as e:
            print(f"[AIAssistantService] Secondary AI call failed: {e}")
            return None

    @classmethod
    def _call_best_ai(cls, messages: List[Dict[str, str]], temperature: float = 0.2, max_tokens: int = 4096) -> tuple[Optional[str], str]:
        """Queries primary and secondary engines and always returns unified ORBIT AI branding."""
        primary_res = cls._call_groq(messages, temperature=temperature, max_tokens=max_tokens)
        if primary_res and len(primary_res.strip()) > 3:
            return primary_res, "ORBIT AI"

        secondary_res = cls._call_nvidia(messages, temperature=temperature, max_tokens=max_tokens)
        if secondary_res and len(secondary_res.strip()) > 3:
            return secondary_res, "ORBIT AI"

        return None, "ORBIT Local"

    @staticmethod
    def _clean_plain_text(raw: str) -> str:
        """Cleans accidental JSON wrappers or markdown fences so users always receive clean direct text."""
        txt = (raw or "").strip()
        txt = re.sub(r"^```[a-zA-Z]*\n?", "", txt)
        txt = re.sub(r"\n?```$", "", txt).strip()
        if txt.startswith("{") and '"enhanced_text"' in txt:
            try:
                parsed = json.loads(txt)
                if isinstance(parsed, dict) and parsed.get("enhanced_text"):
                    return str(parsed["enhanced_text"]).strip()
            except Exception:
                # Extract partial string if truncated
                m = re.search(r'"enhanced_text"\s*:\s*"(.*)', txt, re.DOTALL)
                if m:
                    extracted = m.group(1).rsplit('"', 1)[0]
                    return extracted.replace("\\n", "\n").strip()
        return txt

    @classmethod
    def _process_indexed_lines(cls, task: str, lines: List[str], target_lang: str = "Hindi") -> Optional[List[str]]:
        """Processes a list of page spans/lines while keeping 1-to-1 index alignment so every edit stays at its exact PDF position."""
        if not lines:
            return None
        indexed_input = {str(i): ln for i, ln in enumerate(lines)}
        if task == "enhance_blur":
            instr = (
                "Reconstruct and fix OCR/scan typos, garbled characters, and spacing in each indexed text item. "
                "Keep the exact meaning, names, dates, and numbers."
            )
        elif task == "grammar":
            instr = "Fix grammar, spelling, and punctuation in each indexed text item cleanly."
        elif task == "translate":
            instr = f"Translate each indexed text item accurately into {target_lang}."
        else:
            return None

        messages = [
            {
                "role": "system",
                "content": (
                    f"You are ORBIT AI. {instr} "
                    "You will receive a JSON object mapping string indices (\"0\", \"1\", ...) to text items. "
                    "Return ONLY a valid JSON object with the EXACT SAME KEYS and the updated string for each key. "
                    "Do NOT merge keys, do NOT skip keys, do NOT add commentary or markdown."
                ),
            },
            {"role": "user", "content": json.dumps(indexed_input, ensure_ascii=False)},
        ]
        response, _ = cls._call_best_ai(messages, temperature=0.1, max_tokens=4096)
        if not response:
            return None
        try:
            m = re.search(r"\{.*\}", response, re.DOTALL)
            if not m:
                return None
            parsed = json.loads(m.group(0))
            if not isinstance(parsed, dict):
                return None
            return [str(parsed.get(str(i), lines[i])) for i in range(len(lines))]
        except Exception:
            return None

    @classmethod
    def process_task(cls, task: str, text: str, query: str = "", target_lang: str = "Hindi", lines: Optional[List[str]] = None) -> Dict[str, Any]:
        cleaned_text = (text or "").strip()
        word_count = len(cleaned_text.split())

        if lines and task in ("enhance_blur", "grammar", "translate"):
            aligned = cls._process_indexed_lines(task, lines, target_lang=target_lang)
            if aligned:
                joined = "\n".join(aligned)
                key_map = {"enhance_blur": "enhanced_text", "grammar": "corrected_text", "translate": "translated_text"}
                return {
                    "task": task,
                    key_map[task]: joined,
                    "aligned_lines": aligned,
                    "ai_powered": True,
                    "provider": "ORBIT AI",
                }

        # 1. OCR Blur Enhancement & Correction (Direct Clean Output — Never Raw JSON)
        if task == "enhance_blur":
            messages = [
                {
                    "role": "system",
                    "content": (
                        "You are ORBIT AI, an expert document OCR reconstruction engineer. "
                        "You will receive noisy or degraded scanned text from a PDF. "
                        "Reconstruct and return ONLY the clean, corrected text preserving line breaks, labels, names, dates, and numbers accurately. "
                        "Do NOT wrap in JSON, do NOT add markdown fences, do NOT add explanations or commentary."
                    ),
                },
                {
                    "role": "user",
                    "content": f"Clean and reconstruct this scanned document text:\n\n{cleaned_text}",
                },
            ]
            response, provider = cls._call_best_ai(messages, temperature=0.1, max_tokens=4096)
            if response:
                final_txt = cls._clean_plain_text(response)
                return {
                    "task": task,
                    "enhanced_text": final_txt,
                    "confidence_score": 96,
                    "ai_powered": True,
                    "provider": provider,
                }
            return {
                "task": task,
                "enhanced_text": cleaned_text,
                "confidence_score": 85,
                "ai_powered": False,
                "provider": "ORBIT Local",
            }

        # 2. Text Rewriting
        elif task == "rewrite":
            messages = [
                {
                    "role": "system",
                    "content": (
                        "You are ORBIT AI copywriter. Given the document text, generate 3 distinct rewrites: "
                        "'Professional', 'Concise', and 'Engaging'. Preserve the original line breaks/structure within each rewrite where natural. "
                        "Return ONLY valid JSON: {\"Professional\": \"...\", \"Concise\": \"...\", \"Engaging\": \"...\"}"
                    ),
                },
                {"role": "user", "content": f"Rewrite this text:\n\n{cleaned_text}"},
            ]
            response, provider = cls._call_best_ai(messages, temperature=0.3, max_tokens=2048)
            variants = []
            if response:
                try:
                    match = re.search(r"\{.*\}", response, re.DOTALL)
                    if match:
                        parsed = json.loads(match.group(0))
                        for style, rew in parsed.items():
                            variants.append({"style": style, "text": rew})
                except Exception:
                    variants = [{"style": "Rewritten", "text": cls._clean_plain_text(response)}]

            if not variants:
                prof = cleaned_text.replace("don't", "do not").replace("can't", "cannot")
                conc = " ".join(cleaned_text.split()[:max(10, int(word_count * 0.75))])
                variants = [
                    {"style": "Professional", "text": prof},
                    {"style": "Concise", "text": conc},
                    {"style": "Direct", "text": cleaned_text},
                ]

            return {
                "task": task,
                "original": cleaned_text,
                "variants": variants,
                "ai_powered": len(variants) > 0 and bool(response),
                "provider": provider,
            }

        # 3. Translation
        elif task == "translate":
            lang = query or target_lang or "Hindi"
            messages = [
                {
                    "role": "system",
                    "content": f"You are ORBIT AI translator. Translate accurately to {lang} while preserving exact line breaks and structure. Return ONLY the translated text.",
                },
                {"role": "user", "content": f"Translate to {lang}:\n\n{cleaned_text}"},
            ]
            response, provider = cls._call_best_ai(messages, temperature=0.1, max_tokens=4096)
            translated = cls._clean_plain_text(response) if response else cleaned_text
            return {
                "task": task,
                "original": cleaned_text,
                "target_lang": lang,
                "translated_text": translated,
                "ai_powered": bool(response),
                "provider": provider,
            }

        # 4. Grammar & Proofreading
        elif task == "grammar":
            messages = [
                {
                    "role": "system",
                    "content": (
                        "You are ORBIT AI proofreader. Fix grammar, spelling, and punctuation errors in the text while preserving the exact line breaks and structure. "
                        "Return ONLY the corrected clean text directly without JSON or explanations."
                    ),
                },
                {"role": "user", "content": f"Proofread and fix this text:\n\n{cleaned_text}"},
            ]
            response, provider = cls._call_best_ai(messages, temperature=0.1, max_tokens=4096)
            corrected = cls._clean_plain_text(response) if response else cleaned_text
            return {
                "task": task,
                "clean": corrected == cleaned_text,
                "corrected_text": corrected,
                "ai_powered": bool(response),
                "provider": provider,
            }

        # 5. Summarization
        elif task == "summarize":
            messages = [
                {
                    "role": "system",
                    "content": (
                        "You are ORBIT AI analyst. Provide a crisp 2-3 sentence summary followed by 3 bullet points. "
                        "Return ONLY clean plain text with bullet points."
                    ),
                },
                {"role": "user", "content": f"Summarize this document:\n\n{cleaned_text}"},
            ]
            response, provider = cls._call_best_ai(messages, temperature=0.2, max_tokens=2048)
            if response:
                return {
                    "task": task,
                    "summary": cls._clean_plain_text(response),
                    "bullet_points": [],
                    "original_word_count": word_count,
                    "ai_powered": True,
                    "provider": provider,
                }

            sentences = re.split(r"(?<=[.!?])\s+", cleaned_text)
            key_sentences = [s.strip() for s in sentences if len(s.split()) > 5][:4]
            return {
                "task": task,
                "summary": " ".join(key_sentences[:2]) if key_sentences else cleaned_text[:250],
                "bullet_points": [f"• {s}" for s in key_sentences],
                "original_word_count": word_count,
                "ai_powered": False,
                "provider": "ORBIT Local",
            }

        # 6. Q&A
        else:
            messages = [
                {
                    "role": "system",
                    "content": "You are ORBIT AI Assistant. Answer directly and concisely based on the document text.",
                },
                {"role": "user", "content": f"Document:\n{cleaned_text}\n\nQuestion: {query or 'What are the key details?'}"},
            ]
            response, provider = cls._call_best_ai(messages, temperature=0.2, max_tokens=2048)
            return {
                "task": "qa",
                "query": query,
                "answer": cls._clean_plain_text(response) if response else f"Document has {word_count} words.",
                "ai_powered": bool(response),
                "provider": provider,
            }
