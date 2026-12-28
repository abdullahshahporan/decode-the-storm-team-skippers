#!/usr/bin/env python3
"""Serve the replay desk on this computer only. Standard library, no network access needed."""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import re
import sys
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

DESK = Path(__file__).resolve().parent
REPLAY_ROOTS = {"evidence": DESK.parent / "evidence" / "replays", "sample": DESK / "sample"}
TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
}
MAX_REPLAY = 32 * 1024 * 1024


def static_files() -> dict[str, Path]:
    """Every file the page may load. Anything else in desk/ stays private."""
    files = {"/": DESK / "index.html", "/index.html": DESK / "index.html", "/desk.css": DESK / "desk.css"}
    for folder in ("js", "vendor"):
        for path in (DESK / folder).rglob("*.js"):
            if path.resolve().is_relative_to(DESK):
                files["/" + path.relative_to(DESK).as_posix()] = path
    return files


def _head(path: Path) -> dict[str, object]:
    """Read name and score from the first bytes. The frames come last, so no full parse is needed."""
    with path.open("rb") as handle:
        text = handle.read(16384).decode("utf-8", "replace")
    out: dict[str, object] = {}
    for key in ("scenario_id", "scenario_name", "team_name", "biome"):
        found = re.search(rf'"{key}"\s*:\s*("(?:[^"\\]|\\.)*")', text)
        out[key] = json.loads(found.group(1)) if found else None
    score = re.search(r'"total_score"\s*:\s*(-?\d+(?:\.\d+)?)', text)
    out["final_score"] = float(score.group(1)) if score else None
    return out


def replay_files() -> dict[str, Path]:
    """URL to file for each replay found now. Requests are looked up here, never joined to a path."""
    found: dict[str, Path] = {}
    for name, root in REPLAY_ROOTS.items():
        if not root.is_dir():
            continue
        for path in sorted(root.rglob("*.json")):
            if path.is_file() and path.resolve().is_relative_to(root.resolve()) and path.stat().st_size <= MAX_REPLAY:
                found[f"/replays/{name}/{path.relative_to(root).as_posix()}"] = path
    return found


def replay_list() -> list[dict[str, object]]:
    items = []
    for url, path in replay_files().items():
        try:
            head = _head(path)
        except (OSError, ValueError):
            continue
        if not head["scenario_id"]:
            continue
        source = url.split("/")[2]
        root = REPLAY_ROOTS[source]
        parent = path.parent.relative_to(root).as_posix()
        items.append({
            "url": url,
            "source": source,
            "variant": parent if parent != "." else path.stem,
            "file": path.name,
            "bytes": path.stat().st_size,
            "modified": int(path.stat().st_mtime),
            **head,
        })
    return items


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False  # on Windows, reuse would let two servers share one port


class Handler(BaseHTTPRequestHandler):
    server_version = "ReplayDesk"
    protocol_version = "HTTP/1.1"

    def do_GET(self) -> None:
        # Refuse other host names so a web page cannot reach this server through DNS tricks.
        host = self.headers.get("Host", "").rsplit(":", 1)[0]
        if host not in ("127.0.0.1", "localhost"):
            self._send(403, b"Forbidden", "text/plain")
            return
        path = unquote(urlsplit(self.path).path)
        if path == "/api/replays":
            self._send(200, json.dumps(replay_list()).encode(), "application/json")
            return
        if path == "/favicon.ico":
            self._send(204, b"", "image/x-icon")
            return
        file = replay_files().get(path) if path.startswith("/replays/") else static_files().get(path)
        if file is None:
            self._send(404, b"Not found", "text/plain")
            return
        try:
            body = file.read_bytes()
        except OSError:
            self._send(404, b"Not found", "text/plain")
            return
        self._send(200, body, TYPES.get(file.suffix, "application/json"))

    def _send(self, status: int, body: bytes, kind: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        if kind.startswith("text/html"):
            found = re.search(rb'<script type="importmap">(.*?)</script>', body, re.S)
            digest = base64.b64encode(hashlib.sha256(found.group(1)).digest()).decode() if found else ""
            self.send_header(
                "Content-Security-Policy",
                f"default-src 'self'; script-src 'self' 'sha256-{digest}'; img-src 'self' data: blob:; "
                "object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
            )
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args: object) -> None:
        pass


def main() -> int:
    parser = argparse.ArgumentParser(description="Open the replay desk in a browser.")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-open", action="store_true", help="do not open the browser")
    args = parser.parse_args()
    try:
        server = Server(("127.0.0.1", args.port), Handler)
    except OSError as error:
        print(f"Port {args.port} is not available ({error}). Try --port {args.port + 1}.", file=sys.stderr)
        return 1
    url = f"http://127.0.0.1:{server.server_port}/"
    print(f"Replay desk: {url}  ({len(replay_files())} replays found, Ctrl+C to stop)", flush=True)
    if not args.no_open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
