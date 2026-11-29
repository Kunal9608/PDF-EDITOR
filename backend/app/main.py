import os
from fastapi import FastAPI, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from backend.app.core.config import settings
from backend.app.api import stateless, ai, office

app = FastAPI(
    title=settings.APP_NAME,
    version=settings.VERSION,
    description="ORBIT PDF — Zero-Database Privacy-First PDF Editing Studio",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_security_headers(request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return response

# Stateless Zero-DB PDF Processing, Unified Office & AI Routers
app.include_router(stateless.router, prefix=settings.API_PREFIX)
app.include_router(office.router, prefix=settings.API_PREFIX)
app.include_router(ai.router, prefix=settings.API_PREFIX)

@app.get("/api/health")
def health_check():
    return {
        "status": "healthy",
        "app_name": settings.APP_NAME,
        "version": settings.VERSION,
        "privacy_mode": settings.PRIVACY_MODE,
    }

@app.get("/favicon.ico", include_in_schema=False)
def favicon():
    return Response(status_code=204)

# Mount Pure HTML5 Frontend with cache-busting headers
FRONTEND_HTML = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "frontend_html"))
if os.path.isdir(FRONTEND_HTML):
    app.mount("/", StaticFiles(directory=FRONTEND_HTML, html=True), name="frontend")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("backend.app.main:app", host="127.0.0.1", port=8000, reload=True)
