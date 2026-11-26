from fastapi import APIRouter
from backend.app.core.schemas import AIAssistantRequest
from backend.app.services.ai_assistant import AIAssistantService

router = APIRouter(prefix="/ai", tags=["AI Assistant"])

@router.post("/assist")
def ai_assist(req: AIAssistantRequest):
    res = AIAssistantService.process_task(
        task=req.task,
        text=req.text or "",
        query=req.query or "",
        target_lang=req.target_lang or "Hindi",
        lines=req.lines,
    )
    return res

@router.post("/enhance-blur")
def enhance_blur(req: AIAssistantRequest):
    """Specialized endpoint to reconstruct and sharpen blurred OCR text using Groq Qwen 3.8."""
    return AIAssistantService.process_task(
        task="enhance_blur",
        text=req.text or "",
        query=req.query or "",
    )
