"""
Community Stock Market Clicker — launcher.

Run:  python run.py
Then open http://127.0.0.1:5000 in your browser.
"""

import os
import sys
import threading
import webbrowser

# Put the server package on the import path so its flat imports resolve.
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "server"))

from app import app, bootstrap  # noqa: E402


def _open_browser(url):
    """Wait briefly for the server to bind, then open the default browser.

    Runs in a background thread so it never blocks the server. Set the env var
    BSE_NO_BROWSER=1 to disable (used for headless / server deployments)."""
    if os.environ.get("BSE_NO_BROWSER") == "1":
        return
    import time
    time.sleep(1.2)
    try:
        webbrowser.open(url)
    except Exception:
        pass


def main():
    bootstrap()
    port = int(os.environ.get("PORT", "5000"))
    url = f"http://127.0.0.1:{port}"
    print("=" * 56)
    print("  Bean Street Exchange is live!")
    print(f"  Open  ->  {url}")
    print("  (your browser should open automatically)")
    print("  Stop  ->  Ctrl+C")
    print("=" * 56)
    # Flask's reloader would spawn this twice; debug is off so we're safe.
    threading.Thread(target=_open_browser, args=(url,), daemon=True).start()
    app.run(host="127.0.0.1", port=port, debug=False)


if __name__ == "__main__":
    main()
