"""Kano Agent Bridge — ComfyUI Live Canvas Extension.

Zero external Python dependencies. Serves local loopback-only canvas bridge config
and exposes web/kano_agent_canvas.js via ComfyUI WEB_DIRECTORY.
"""

from __future__ import annotations

import json
from pathlib import Path
from urllib.parse import urlparse

WEB_DIRECTORY = "./web"
NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

_EXT_DIR = Path(__file__).resolve().parent
_CONFIG_PATH = _EXT_DIR / "bridge_config.json"
_ALLOWED_HOSTS = {"127.0.0.1", "localhost", "::1"}


def _is_loopback_host(host_header: str) -> bool:
    if not host_header:
        return False
    raw = host_header.strip().lower()
    if raw.startswith("["):
        end = raw.find("]")
        if end == -1:
            return False
        hostname = raw[1:end]
    else:
        hostname = raw.split(":", 1)[0]
    return hostname in _ALLOWED_HOSTS


def _is_loopback_origin(origin_header: str) -> bool:
    if not origin_header:
        return True
    try:
        parsed = urlparse(origin_header)
    except Exception:
        return False
    return parsed.scheme in {"http", "https"} and (parsed.hostname or "").lower() in _ALLOWED_HOSTS


def _register_routes() -> None:
    try:
        from aiohttp import web
        from server import PromptServer
    except Exception:
        return

    server = getattr(PromptServer, "instance", None)
    if server is None or getattr(server, "routes", None) is None:
        return

    @server.routes.get("/kano-agent-bridge/config")
    async def kano_agent_bridge_config(request: web.Request) -> web.Response:
        host = request.headers.get("Host", "")
        if not _is_loopback_host(host):
            return web.json_response({"error": "HOST_FORBIDDEN"}, status=403)

        sec_fetch_site = request.headers.get("Sec-Fetch-Site", "").strip().lower()
        if sec_fetch_site and sec_fetch_site not in {"same-origin", "none"}:
            return web.json_response({"error": "ORIGIN_FORBIDDEN"}, status=403)

        origin = request.headers.get("Origin", "").strip()
        if origin and not _is_loopback_origin(origin):
            return web.json_response({"error": "ORIGIN_FORBIDDEN"}, status=403)

        if not _CONFIG_PATH.is_file():
            return web.json_response({"configured": False}, status=404)

        try:
            data = json.loads(_CONFIG_PATH.read_text(encoding="utf-8"))
        except Exception:
            return web.json_response({"error": "INVALID_CONFIG"}, status=500)

        payload = {
            "configured": True,
            "bridgeUrl": str(data.get("bridgeUrl", "")),
            "canvasToken": str(data.get("canvasToken", "")),
            "version": str(data.get("version", "0.1.0")),
        }
        return web.json_response(
            payload,
            headers={"Cache-Control": "no-store", "Vary": "Origin, Host"},
        )


_register_routes()
