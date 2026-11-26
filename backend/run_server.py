import os
import sys
import webbrowser
import threading
import time
import uvicorn

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

def open_browser():
    time.sleep(1.2)
    webbrowser.open("http://127.0.0.1:8000")

def main():
    print("=" * 72)
    print("   ORBIT PDF — Intelligent PDF Editing & Document Management Studio")
    print("   Theme: Dark & Orange | Every Element. Fully Editable.")
    print("   URL: http://127.0.0.1:8000")
    print("=" * 72)

    threading.Thread(target=open_browser, daemon=True).start()
    uvicorn.run("backend.app.main:app", host="127.0.0.1", port=8000, reload=False)

if __name__ == "__main__":
    main()
