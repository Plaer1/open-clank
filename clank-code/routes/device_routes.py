"""Authenticated device manager and separate signed Gribble v1 requests."""
import re
import secrets

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from src.auth_helpers import effective_user, require_privilege
from src.openclank.devices import proof
from src.openclank.devices.registry import DeviceError, configure_registry, denied


def device_origin(request):
    hosts = request.headers.getlist("host")
    if request.url.scheme != "https" or len(hosts) != 1 or not hosts[0].isascii():
        raise denied()
    host = hosts[0].lower().removesuffix(":443")
    labels = host.split(".")
    if (len(host) > 253 or labels[-2:] != ["openclank", "dev"]
            or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
                   for label in labels[:-2])):
        raise denied()
    return "https://" + host


def _target(request):
    if request.method != "POST" or request.url.query:
        raise denied()
    return device_origin(request)


def web_account(request, auth_manager, *, screen=False):
    origin = device_origin(request) if screen else _target(request)
    origins = request.headers.getlist("origin")
    if (screen and (request.method != "GET" or request.url.query)
            or origins != [origin] and not (screen and not origins and request.headers.get("sec-fetch-site") == "same-origin")
            or request.headers.get("sec-fetch-site", "same-origin") != "same-origin"
            or not getattr(request.state, "authenticated", False)
            or getattr(request.state, "api_token", False)
            or getattr(request.state, "internal_tool_authenticated", False)):
        raise denied()
    owner = effective_user(request)
    require_privilege(request, "can_use_browser")
    account = auth_manager.account_id(owner)
    if not account or auth_manager.is_account_lifecycle_fenced(owner):
        raise denied()
    return owner, account


async def _body(request):
    content = request.headers.getlist("content-type")
    if len(content) != 1 or content[0].split(";")[0].strip().lower() != "application/json":
        raise DeviceError(415, "failed", "Expected application/json.")
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > proof.MAX_BODY:
            raise DeviceError(413, "failed", "Device request exceeds 128 KiB.")
        raw.extend(chunk)
    try:
        return bytes(raw), proof.parse_body(raw)
    except ValueError as exc:
        raise DeviceError(400, "failed", "Expected a UTF-8 JSON object with unique keys and integer numbers.") from exc


async def signed_request(request, registry):
    origin = _target(request)
    if (any(k in request.headers for k in ("origin", "cookie", "authorization", "proxy-authorization"))
            or request.scope.get("raw_path", request.url.path.encode()) != request.url.path.encode()):
        raise denied()
    raw, body = await _body(request)
    try:
        key, nonce = proof.verify(request.url.path, raw, request.headers, registry.now(), origin=origin)
    except ValueError as exc:
        raise DeviceError(401, "denied", "Check the device proof and system clock.") from exc
    await run_in_threadpool(registry.consume_nonce, key, nonce)
    return key, body


def _token(data, name):
    value = data.get(name)
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", value):
        raise DeviceError(422, "failed", f"Invalid {name}.")
    return value


def _fields(data, *fields):
    if set(data) != set(fields):
        raise DeviceError(422, "failed", "Unexpected or missing device fields.")


async def native_request(request, registry):
    key, data = await signed_request(request, registry)
    binding, session = _token(data, "binding"), _token(data, "session")
    del data["binding"], data["session"]

    def identify():
        with registry.connect(write=True) as db:
            record = registry.get_binding(binding, session=session, key=key, db=db, origin=device_origin(request))
            db.execute("UPDATE device_binding SET seen=? WHERE binding=?", (registry.now(), binding))
            return record
    return await run_in_threadpool(identify), data


def _response(body):
    return JSONResponse(body, headers={"Cache-Control": "no-store", "X-Frame-Options": "DENY"})


def setup_device_routes(*, registry, auth_manager, account_request_barrier):
    from src.openclank.devices.capture import Captures
    from src.openclank.devices.delivery import COMMAND_SCHEMAS
    captures = Captures(registry)
    router = APIRouter(prefix="/api/devices")
    registry.auth_manager = auth_manager
    configure_registry(registry)

    def account_action(path, owner, account, data, origin):
        if path == "/list":
            _fields(data)
            devices = registry.list_devices(account, origin=origin)
            return {"devices": [dict(device, account=owner) for device in devices]}
        if path == "/revoke":
            _fields(data, "binding")
            return registry.revoke(_token(data, "binding"), account=account, origin=origin)
        if path == "/pair/start":
            _fields(data)
            return registry.start(owner, account, origin=origin)
        if path == "/pair/confirm":
            _fields(data, "id", "challenge")
            return registry.pairing(account, _token(data, "id"), origin=origin, challenge=_token(data, "challenge"))
        _fields(data, "id")
        return registry.pairing(account, _token(data, "id"), origin=origin, cancel=path == "/pair/cancel")

    async def manage(request: Request):
        owner, account = web_account(request, auth_manager)
        _, data = await _body(request)
        async with account_request_barrier.admitted(owner):
            if web_account(request, auth_manager) != (owner, account):
                raise denied()
            path = request.scope["route"].path.removeprefix("/api/devices")
            return _response(await run_in_threadpool(account_action, path, owner, account, data, device_origin(request)))

    for operation in ("/list", "/revoke", "/pair/start", "/pair/status", "/pair/confirm", "/pair/cancel"):
        router.add_api_route(operation, manage, methods=["POST"])

    @router.post("/phone-files")
    async def phone_files(request: Request):
        from src.openclank.devices.delivery import PHONE_FILES, configured_delivery
        owner, account = web_account(request, auth_manager)
        origin = device_origin(request)
        _, data = await _body(request)
        _fields(data, "binding", "policy", "method", "params")
        binding = _token(data, "binding")
        if not isinstance(data["method"], str) or data["method"] not in PHONE_FILES:
            raise denied()
        try:
            credential = request.app.state.capture_original_credential(request, owner, account)
        except ValueError:
            raise denied() from None

        def current():
            return credential() and web_account(request, auth_manager) == (owner, account)

        async with account_request_barrier.admitted(owner):
            reply = await configured_delivery().invoke(
                binding=binding, account=account, origin=origin, policy=data["policy"],
                method=data["method"], params=data["params"], current=current,
                request_id=secrets.token_hex(16), timeout_s=20)
            if reply["state"] != "succeeded":
                raise DeviceError(409, "failed", (reply.get("error") or {}).get("message")
                                  or "Open the paired app and check folder access on your phone.")
            return _response(reply["result"])

    @router.post("/v1/claim")
    async def claim(request: Request):
        await run_in_threadpool(registry.limit, "claim", 60)
        key, data = await signed_request(request, registry)
        _fields(data, "code", "label", "platform")
        label = data["label"]
        if (not isinstance(label, str) or not label.strip() or not label.isprintable()
                or len(label) > 80 or data["platform"] not in ("android", "android-companion")):
            raise DeviceError(422, "failed", "Use a printable device label and a supported platform.")
        return _response(await run_in_threadpool(registry.claim, key, _token(data, "code"), label, data["platform"], origin=device_origin(request)))

    @router.post("/v1/confirm")
    async def confirm(request: Request):
        key, data = await signed_request(request, registry)
        _fields(data, "binding", "challenge")
        return _response(await run_in_threadpool(registry.confirm, key, _token(data, "binding"),
                                                _token(data, "challenge"), origin=device_origin(request)))

    @router.post("/v1/hello")
    async def hello(request: Request):
        key, data = await signed_request(request, registry)
        _fields(data, "binding", "policy", "browser", "alarms", "capabilities")
        _token(data, "binding")
        caps = data["capabilities"]
        if (type(data["policy"]) is not int or not 1 <= data["policy"] < 2**53
                or type(data["browser"]) is not bool or type(data["alarms"]) is not bool
                or not isinstance(caps, list) or len(caps) > len(COMMAND_SCHEMAS)
                or any(not isinstance(c, str) or c not in COMMAND_SCHEMAS for c in caps)
                or len(set(caps)) != len(caps)):
            raise DeviceError(422, "unsupported", "Check the policy revision, grants and advertised methods.")
        return _response(await run_in_threadpool(registry.hello, key, origin=device_origin(request), **data))

    @router.post("/v1/capture")
    async def capture(request: Request):
        device, data = await native_request(request, registry)
        _fields(data, "operation", "image")
        async with account_request_barrier.admitted(device["owner"]):
            return _response(await captures.upload(device, **data))

    @router.get("/{binding}/screen")
    @router.post("/explain")
    async def read_capture(request: Request):
        screen = request.method == "GET"
        owner, account = web_account(request, auth_manager, screen=screen)
        origin = device_origin(request)
        try:
            credential = request.app.state.capture_original_credential(request, owner, account)
        except ValueError:
            raise denied() from None
        if not screen:
            _, data = await _body(request)
            _fields(data, "ticket")
            ticket = _token(data, "ticket")
        async with account_request_barrier.admitted(owner):
            if not credential():
                raise denied()
            if screen:
                image = await captures.screen(_token(request.path_params, "binding"), owner, account, origin)
                response = Response(image, status_code=200 if image else 204, media_type="image/jpeg", headers={
                    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                    "Cross-Origin-Resource-Policy": "same-origin", "X-Frame-Options": "DENY"})
            else:
                response = _response(await captures.explain(ticket, owner, account, origin,
                                                            getattr(request.state, "cookie_created", 0)))
            if not credential() or web_account(request, auth_manager, screen=screen) != (owner, account):
                raise denied()
            return response

    @router.post("/v1/appearance")
    async def appearance(request: Request):
        from routes.prefs_routes import _load_for_user, _project_login_theme
        device, data = await native_request(request, registry)
        _fields(data)
        if device["platform"] != "android-companion":
            raise denied()

        def read_theme():
            current = registry.get_binding(device["binding"], account=device["account"],
                                           session=device["session"], origin=device["origin"])
            prefs = _load_for_user(current["owner"])
            public = _project_login_theme(prefs.get("theme")) or {}
            return {k: public[k] for k in ("name", "colors", "pattern", "effectSize",
                                          "effectIntensity", "effectColor") if k in public}

        async with account_request_barrier.admitted(device["owner"]):
            return _response(await run_in_threadpool(read_theme))

    @router.post("/v1/revoke")
    async def revoke(request: Request):
        device, data = await native_request(request, registry)
        _fields(data)
        return _response(await run_in_threadpool(registry.revoke, device["binding"], session=device["session"], origin=device["origin"]))

    return router
