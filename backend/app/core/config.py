import os
import tempfile
from pathlib import Path
from pydantic import BaseModel
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent.parent
ROOT_DIR = BASE_DIR.parent

# Transient temp directories only (zero user files persisted on server)
TEMP_ROOT = Path(tempfile.gettempdir()) / "orbit_pdf_transient"
UPLOAD_DIR = TEMP_ROOT
EXPORT_DIR = TEMP_ROOT
RENDER_DIR = TEMP_ROOT
OCR_CACHE_DIR = TEMP_ROOT

# Load environment variables from root .env
load_dotenv(ROOT_DIR / ".env")
load_dotenv()  # fallback

class Settings(BaseModel):
    APP_NAME: str = os.getenv("APP_NAME", "ORBIT PDF")
    VERSION: str = os.getenv("APP_VERSION", "2.0.0")
    API_PREFIX: str = "/api"
    MAX_UPLOAD_SIZE_MB: int = int(os.getenv("MAX_UPLOAD_SIZE_MB", "150"))
    ALLOWED_EXTENSIONS: list[str] = [".pdf"]
    RENDER_DPI_PREVIEW: int = int(os.getenv("RENDER_DPI_PREVIEW", "150"))
    RENDER_DPI_HIGH: int = int(os.getenv("RENDER_DPI_HIGH", "300"))
    CORS_ORIGINS: list[str] = ["*"]
    PRIVACY_MODE: str = "zero-db-local-indexeddb"

    STANDARD_FONTS: dict[str, str] = {
        "Helvetica": "helv",
        "Helvetica-Bold": "hebo",
        "Helvetica-Oblique": "heit",
        "Helvetica-BoldOblique": "hebi",
        "Times-Roman": "tiro",
        "Times-Bold": "tibo",
        "Times-Italic": "tiit",
        "Times-BoldItalic": "tibi",
        "Courier": "cour",
        "Courier-Bold": "cobo",
        "Courier-Oblique": "coit",
        "Courier-BoldOblique": "cobi",
    }

    # Groq AI Document Intelligence
    GROQ_API_KEY: str = os.getenv("GROQ_API_KEY", "")
    GROQ_MODEL: str = os.getenv("GROQ_MODEL", "qwen/qwen3.8-27b")
    GROQ_BASE_URL: str = os.getenv("GROQ_BASE_URL", "https://api.groq.com/openai/v1")

    # NVIDIA AI & Neural OCR (NeMo Retriever Parse)
    NVIDIA_API_KEY: str = os.getenv("NVIDIA_API_KEY", "")
    NVIDIA_BASE_URL: str = os.getenv("NVIDIA_BASE_URL", "https://integrate.api.nvidia.com/v1")
    NVIDIA_PARSE_URL: str = os.getenv("NVIDIA_PARSE_URL", "https://ai.api.nvidia.com/v1/retrieval/nvidia/nemotron-3.5-parse/parse")
    NVIDIA_MODEL: str = os.getenv("NVIDIA_MODEL", "nemotron-3.5-parse")

settings = Settings()
