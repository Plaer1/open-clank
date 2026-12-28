# src/middleware.py
# Shared middleware, decorators, and request helpers

import os
import secrets
from collections.abc import Mapping

from fastapi import HTTPException, Request
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response
from starlette.routing import get_route_path


# Per-process token that lets the in-app tool layer hit admin-gated
# routes via HTTP loopback (the agent's tool calls don't carry the
# admin user's session cookie). Set once at import; tools read the
# same value from this module. Never persisted or exposed externally.
INTERNAL_TOOL_TOKEN = os.environ.get("OPEN_CLANK_INTERNAL_TOKEN") or secrets.token_hex(32)
INTERNAL_TOOL_HEADER = "X-Odysseus-Internal-Token"
INTERNAL_TOOL_OWNER_HEADER = "X-Open-Clank-Owner"
INTERNAL_TOOL_WORKSPACE_HEADER = "X-Open-Clank-Workspace"
# Reserved pseudo-username on authenticated in-process tool-loopback requests.
INTERNAL_TOOL_USER = "internal-tool"


def get_application_route_path(scope: Mapping[str, object]) -> str:
    """Return the application-relative path used by Starlette routing.

    Uvicorn prefixes ``scope["path"]`` with a configured ASGI ``root_path``;
    Starlette removes that prefix before matching routes. Middleware policy
    must use the same path form or a deployment prefix can change which
    policy applies to an otherwise unchanged application route.
    """
    return get_route_path(scope)


def with_asgi_root_path(scope: Mapping[str, object], path: str) -> str:
    """Prefix an application path for a client-facing redirect target."""
    root_path = scope.get("root_path", "")
    if not isinstance(root_path, str) or not root_path:
        return path
    return f"{root_path.rstrip('/')}{path}"


def path_is_route_or_child(path: str, prefix: str) -> bool:
    """Return whether ``path`` is exactly ``prefix`` or below that route."""
    return path == prefix or path.startswith(prefix + "/")


def is_cors_preflight(method: str, headers) -> bool:
    """True for a genuine CORS preflight: an OPTIONS request carrying the
    Access-Control-Request-Method header. Such requests are credential-less by
    design and must reach CORSMiddleware to be answered -- gating them on auth
    401s the preflight and breaks every cross-origin browser/WebView client.
    Pure so it can be unit-tested without standing up the app."""
    return method == "OPTIONS" and "access-control-request-method" in headers


def require_admin(request: Request):
    """Require the established administrator role of the verified account."""
    auth_mgr = getattr(request.app.state, "auth_manager", None)
    if auth_mgr is None:
        raise HTTPException(503, "Authentication unavailable")
    user = getattr(request.state, "current_user", None)
    if user == INTERNAL_TOOL_USER:
        from src.auth_helpers import effective_user
        user = effective_user(request) if getattr(request.state, "internal_tool_authenticated", False) else None
    if not getattr(request.state, "authenticated", False) or not user or user not in auth_mgr.users:
        raise HTTPException(403, "Admin only")
    try:
        permitted = auth_mgr.is_admin(user)
    except Exception as exc:
        raise HTTPException(503, "Privilege authority unavailable") from exc
    if permitted is not True:
        raise HTTPException(403, "Admin only")


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """Add standard security headers to all responses."""

    async def dispatch(self, request: Request, call_next) -> Response:
        # Generate a per-request nonce for inline scripts
        nonce = secrets.token_hex(16)
        request.state.csp_nonce = nonce

        response = await call_next(request)
        path = request.url.path
        # Files content declares a stricter media policy. Multiple CSP headers
        # are enforced by intersection, retaining both the app default and the
        # resource sandbox without broadening any allowed source.
        resource_csp = (
            response.headers.get("Content-Security-Policy")
            if path.startswith("/api/files-v1/content/") else None
        )

        # Tool render endpoints
        is_tool_render = path.startswith("/api/tools/") and path.endswith("/render")
        # Document library PDF preview endpoint
        is_document_pdf_preview = path.startswith("/api/document/") and path.endswith("/render-pdf")
        # Visual report pages are self-contained HTML — need inline scripts + external images
        is_report = path.startswith("/api/research/report/")
        route_name = str(getattr(request.scope.get("route"), "name", "") or "")
        content_type = str(response.headers.get("content-type") or "").lower()
        is_app_shell_html = content_type.startswith("text/html") and (
            route_name == "serve_index"
            or route_name == "serve_settings"
            or route_name.startswith("serve_shell_")
        )

        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(self), geolocation=()"

        # Proxy middleware may establish ``request.url.scheme`` after applying
        # its configured trust boundary. A directly supplied forwarded header
        # has no such authority, so it cannot change transport policy here.
        if request.url.scheme == "https":
            response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"

        if is_report:
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; "
                "script-src 'self' 'unsafe-inline'; "
                "style-src 'self' 'unsafe-inline'; "
                "font-src 'self'; "
                "img-src 'self' data: blob: https:; "
                "connect-src 'self'; "
                "frame-ancestors 'none'"
            )
        elif is_tool_render:
            # Skip framing headers for tools.
            pass
        elif is_document_pdf_preview:
            response.headers["X-Frame-Options"] = "SAMEORIGIN"
            response.headers["Content-Security-Policy"] = (
                "default-src 'none'; "
                "frame-ancestors 'self'"
            )
        else:
            response.headers["X-Frame-Options"] = "DENY"
            # NOTE: `style-src 'unsafe-inline'` is intentionally retained.
            # `static/index.html` and `static/login.html` ship inline <style>
            # blocks, and several JS modules build runtime `style=""` attrs.
            # Migrating to nonce-only requires templating the HTML files +
            # auditing every JS-set style attribute. Since inline styles
            # don't execute script, the residual risk is visual-only.
            frame_source = "frame-src 'self' http://*.artifacts.localhost:*; " if is_app_shell_html else "frame-src 'self'; "
            # Editor intents and the Copal fallback also return serve_index.
            editor_shell = content_type.startswith("text/html") and route_name in {"serve_editor_entry", "serve_copal_alias"}
            wasm_source = " 'wasm-unsafe-eval'" if is_app_shell_html or editor_shell else ""
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; "
                f"script-src 'self' 'nonce-{nonce}' https://cdn.jsdelivr.net{wasm_source}; "
                "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
                "font-src 'self' https://cdn.jsdelivr.net; "
                "img-src 'self' data: blob: https:; "
                "media-src 'self' blob:; "
                "connect-src 'self'; "
                + frame_source
                + "frame-ancestors 'none'"
            )
        if resource_csp and resource_csp != response.headers.get("Content-Security-Policy"):
            response.headers.append("Content-Security-Policy", resource_csp)
        return response
