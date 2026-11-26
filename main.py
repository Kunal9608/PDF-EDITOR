import os
import sys
import time
import threading
import webbrowser
from dotenv import load_dotenv

# Ensure the project root directory is at the top of sys.path
ROOT_DIR = os.path.abspath(os.path.dirname(__file__))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

load_dotenv(os.path.join(ROOT_DIR, ".env"))
load_dotenv()

import uvicorn

HOST = os.getenv("HOST", "127.0.0.1")
PORT = int(os.getenv("PORT", "8000"))

def open_browser(url: str, delay: float = 1.2):
    time.sleep(delay)
    try:
        webbrowser.open(url)
    except Exception as e:
        print(f"[!] Could not automatically open browser: {e}")

def main():
    server_url = f"http://{HOST}:{PORT}"
    print("=" * 74)
    print("   🪐 ORBIT PDF — Intelligent PDF Editing & Document Management Studio")
    print("   Tagline: 'Every Element. Fully Editable.'")
    print("   Theme  : Dark & Orange (#0B0B0D / #FF6A00)")
    print(f"   Server : {server_url}")
    print("=" * 74)
    print(f"   Starting server and opening browser at {server_url} ...")
    print("   Press Ctrl+C to stop.\n")

    # Automatically open the browser
    threading.Thread(target=open_browser, args=(server_url, 1.2), daemon=True).start()

    # Run Uvicorn ASGI server
    uvicorn.run(
        "backend.app.main:app",
        host=HOST,
        port=PORT,
        reload=False,
        log_level="info",
    )

if __name__ == "__main__":
    main()
