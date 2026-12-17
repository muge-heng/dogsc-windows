import http.server
import os
import socket
import socketserver
import sys
import threading
import time
import urllib.request
import webbrowser

PORT = 41729
HOST = "127.0.0.1"
DIST_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dist")


class ExclusiveTCPServer(socketserver.TCPServer):
    allow_reuse_address = False

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


class SpaHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIST_DIR, **kwargs)

    def log_message(self, format, *args):
        pass


def wait_for_server(url: str, timeout: float = 6.0) -> bool:
    # Bypass system HTTP/HTTPS proxies for localhost health check
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with opener.open(url, timeout=1.0) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.15)
    return False


def main():
    if not os.path.isdir(DIST_DIR):
        print("Error: dist/ folder not found. Run 'npm install && npm run build' first.")
        sys.exit(1)

    url = f"http://{HOST}:{PORT}/"
    try:
        httpd = ExclusiveTCPServer((HOST, PORT), SpaHandler)
    except OSError as exc:
        print(f"Port {PORT} is busy ({exc}). Opening existing instance at {url}")
        webbrowser.open(url)
        return

    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()

    if wait_for_server(url):
        print(f"DogSC Windows Studio running at {url}")
        print("Press Ctrl+C to stop.")
        webbrowser.open(url)
    else:
        print(f"Server started at {url}, please open it in Microsoft Edge or Chrome.")

    try:
        while True:
            time.sleep(0.5)
    except KeyboardInterrupt:
        print("\nStopping DogSC Windows Studio...")
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    main()
