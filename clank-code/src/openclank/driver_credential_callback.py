"""Bounded credential callback contract for the retained engine driver.

The codec, one-shot broker, private UDS listener, and generation-bound
registration live here. A registration still has to be attached to a real
runtime actor before activation; this module never logs, persists, or returns
a credential-derived diagnostic.
"""

from __future__ import annotations

import base64
import asyncio
import ctypes
import hashlib
import hmac
import inspect
import json
import logging
import os
import re
import secrets
import socket
import stat
import struct
import sys
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Mapping


# Base64url expands the value before the fixed 64 KiB callback frame cap; keep
# enough headroom for the response metadata and JSON envelope.
MAX_CREDENTIAL_BYTES = 46 * 1024
MAX_CALLBACK_FRAME_BYTES = 64 * 1024
MAX_ACTOR_RESULT_BYTES = 188 * 1024
MAX_ACTOR_RESULT_FRAME_BYTES = 256 * 1024
MAX_WORKFLOW_SNAPSHOT_BYTES = 5 * 1024 * 1024
MAX_WORKFLOW_SNAPSHOT_FRAME_BYTES = 7 * 1024 * 1024
MAX_BROWSER_RESULT_BYTES = 49 * 1024 * 1024
MAX_BROWSER_RESULT_FRAME_BYTES = 66 * 1024 * 1024
_HEX32 = re.compile(r"^[0-9a-f]{32}$")
_HEX64 = re.compile(r"^[0-9a-f]{64}$")
_TEXT = re.compile(r"^(?!.*\x00).{1,128}$", re.DOTALL)
_OPERATION = re.compile(r"^[a-z0-9_.:-]{1,128}$")
_PROVIDER_OPERATIONS = frozenset({"provider.http"})
_OAUTH_REQUEST_FIELDS = {
    "provider.oauth.begin": frozenset(),
    "provider.oauth.dispatch": {"credential_revision"},
    "provider.oauth.guarded_wire": {"credential_revision"},
    "provider.oauth.tool_continue": {"credential_revision"},
    "provider.oauth.o08_continue": {"credential_revision"},
    "provider.oauth.refresh.acquire": {"credential_revision"},
    "provider.oauth.refresh.renew": {"credential_revision", "refresh_lease_id"},
    "provider.oauth.refresh.abort": {"credential_revision", "refresh_lease_id"},
    "provider.oauth.refresh.commit": {"credential_revision", "refresh_lease_id", "refresh_credential"},
}
_OAUTH_FIELDS = frozenset().union(*_OAUTH_REQUEST_FIELDS.values())


def valid_codex_oauth(value: Any) -> bool:
    if type(value) is not dict or set(value) not in (
        {"type", "access", "refresh", "expires"}, {"type", "access", "refresh", "expires", "accountId"},
    ):
        return False
    return (
        value["type"] == "oauth" and type(value["expires"]) is int and 0 <= value["expires"] <= 2**53 - 1
        and all(type(value[key]) is str and 1 <= len(value[key]) <= 16_384
                and value[key].isascii() and value[key].isprintable() and not any(c.isspace() for c in value[key])
                for key in ("access", "refresh"))
        and ("accountId" not in value or (type(value["accountId"]) is str
             and bool(re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", value["accountId"]))))
    )


class CredentialCallbackError(ValueError):
    def __init__(self, code: str, safe_message: str, retryable: bool) -> None:
        super().__init__(safe_message)
        self.code = code
        self.safe_message = safe_message
        self.retryable = retryable


def _canonical(value: Mapping[str, Any]) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _browser_result_request(request: CredentialCallbackRequest) -> bool:
    if request.operation != "tool.chat.o08" or request.o08_method != "status":
        return False
    try:
        scope = json.loads(request.o08_payload or "")
    except (TypeError, ValueError):
        return False
    return isinstance(scope, dict) and scope.get("toolName") == "browser_observe"


def _actor_registration_request(request: CredentialCallbackRequest) -> bool:
    return request.operation == "tool.chat.o08" and request.o08_method == "actor_register"


def _workflow_snapshot_request(request: CredentialCallbackRequest) -> bool:
    return request.operation == "tool.chat.o08" and request.o08_method == "workflow_snapshot"


@dataclass(frozen=True)
class CredentialCallbackRequest:
    request_id: str
    lease_id: str
    owner_subject_id: str
    runtime_id: str
    runtime_epoch: str
    runtime_generation: int
    driver_pid: int
    driver_start_token: str
    operation: str
    request_sha256: str
    body_sha256: str | None = None
    tool_result_id: str | None = None
    tool_name: str | None = None
    tool_arguments: str | None = field(default=None, repr=False)
    o08_method: str | None = None
    o08_payload: str | None = field(default=None, repr=False)
    history_payload: str | None = field(default=None, repr=False)
    skill_payload: str | None = field(default=None, repr=False)
    fallback_attempt_id: str | None = None
    ingress_sha256: str | None = None
    credential_revision: int | None = None
    refresh_lease_id: str | None = None
    refresh_credential: dict[str, Any] | None = field(default=None, repr=False)

    def unsigned(self) -> dict[str, Any]:
        return {
            "schema_version": 1,
            "request_id": self.request_id,
            "lease_id": self.lease_id,
            "owner_subject_id": self.owner_subject_id,
            "runtime_id": self.runtime_id,
            "runtime_epoch": self.runtime_epoch,
            "runtime_generation": self.runtime_generation,
            "driver_pid": self.driver_pid,
            "driver_start_token": self.driver_start_token,
            "operation": self.operation,
            **({"body_sha256": self.body_sha256} if self.body_sha256 is not None else {}),
            **({"tool_result_id": self.tool_result_id} if self.tool_result_id is not None else {}),
            **({"tool_name": self.tool_name, "tool_arguments": self.tool_arguments} if self.tool_name is not None else {}),
            **({"o08_method": self.o08_method, "o08_payload": self.o08_payload} if self.o08_method is not None else {}),
            **({"history_payload": self.history_payload} if self.history_payload is not None else {}),
            **({"skill_payload": self.skill_payload} if self.skill_payload is not None else {}),
            **({"fallback_attempt_id": self.fallback_attempt_id} if self.fallback_attempt_id is not None else {}),
            **({"ingress_sha256": self.ingress_sha256} if self.ingress_sha256 is not None else {}),
            **{key: getattr(self, key) for key in _OAUTH_FIELDS if getattr(self, key) is not None},
        }

    def to_wire(self) -> dict[str, Any]:
        return {**self.unsigned(), "request_sha256": self.request_sha256}

    def verify_hash(self) -> None:
        expected = hashlib.sha256(_canonical(self.unsigned())).hexdigest()
        if not _HEX64.fullmatch(self.request_sha256) or self.request_sha256 != expected:
            raise CredentialCallbackError("request_hash_mismatch", "credential request binding is invalid", False)

    @classmethod
    def from_wire(cls, value: Mapping[str, Any]) -> "CredentialCallbackRequest":
        expected = {
            "schema_version", "request_id", "lease_id", "owner_subject_id", "runtime_id",
            "runtime_epoch", "runtime_generation", "driver_pid", "driver_start_token",
            "operation", "request_sha256",
        }
        if (
            not isinstance(value, Mapping)
            or not expected <= set(value) <= expected | {"ingress_sha256", "body_sha256", "tool_result_id", "tool_name", "tool_arguments", "o08_method", "o08_payload", "history_payload", "skill_payload", "fallback_attempt_id"} | _OAUTH_FIELDS
            or type(value["schema_version"]) is not int
            or value["schema_version"] != 1
        ):
            raise CredentialCallbackError("malformed_request", "credential request is malformed", False)
        fields = {key: value[key] for key in expected if key != "schema_version"}
        if "ingress_sha256" in value:
            ingress = value["ingress_sha256"]
            if not isinstance(ingress, str) or not _HEX64.fullmatch(ingress):
                raise CredentialCallbackError("malformed_request", "credential request is malformed", False)
            fields["ingress_sha256"] = ingress
        if not isinstance(fields["request_id"], str) or not _HEX32.fullmatch(fields["request_id"]):
            raise CredentialCallbackError("malformed_request", "credential request is malformed", False)
        if not isinstance(fields["runtime_epoch"], str) or not _HEX32.fullmatch(fields["runtime_epoch"]):
            raise CredentialCallbackError("malformed_request", "credential request is malformed", False)
        for key in ("lease_id", "owner_subject_id", "runtime_id", "driver_start_token"):
            if not isinstance(fields[key], str) or not _TEXT.fullmatch(fields[key]):
                raise CredentialCallbackError("malformed_request", "credential request is malformed", False)
        if not isinstance(fields["operation"], str) or not _OPERATION.fullmatch(fields["operation"]):
            raise CredentialCallbackError("malformed_request", "credential request is malformed", False)
        operation = fields["operation"]
        fallback = operation == "provider.cross_model.primary_terminal"
        if fallback != ("fallback_attempt_id" in value) or (fallback and (
            "ingress_sha256" not in fields or type(value["fallback_attempt_id"]) is not str
            or not _HEX64.fullmatch(value["fallback_attempt_id"])
        )):
            raise CredentialCallbackError("malformed_request", "provider attempt binding invalid", False)
        if fallback:
            fields["fallback_attempt_id"] = value["fallback_attempt_id"]
        history = operation in {"history.native.publish", "history.native.query"}
        if history != ("history_payload" in value) or (history and (
            "ingress_sha256" not in fields or type(value["history_payload"]) is not str
            or not 1 <= len(value["history_payload"].encode("utf-8")) <= 16 * 1024
        )):
            raise CredentialCallbackError("malformed_request", "history source binding invalid", False)
        if history:
            fields["history_payload"] = value["history_payload"]
        skill = operation == "skill.native.use"
        if skill != ("skill_payload" in value) or (skill and (
            "ingress_sha256" not in fields or type(value["skill_payload"]) is not str
            or not 1 <= len(value["skill_payload"].encode("utf-8")) <= 16 * 1024
        )):
            raise CredentialCallbackError("malformed_request", "skill source binding invalid", False)
        if skill:
            fields["skill_payload"] = value["skill_payload"]
        o08 = operation in ("tool.chat.o08", "provider.http.o08_continue", "provider.oauth.o08_continue")
        o08_methods = ("admit", "invoke", "status", "settle", "actor_register", "actor_retire", "optional_question",
                       "gcf", "memory", "workflow_snapshot", "checkpoint_register") if operation == "tool.chat.o08" else ("continue",)
        if o08 != ("o08_method" in value or "o08_payload" in value) or (o08 and (
            "ingress_sha256" not in fields or value.get("o08_method") not in o08_methods
            or type(value.get("o08_payload")) is not str
            or not 1 <= len(value["o08_payload"].encode("utf-8")) <= 16 * 1024
        )):
            raise CredentialCallbackError("malformed_request", "tool receipt request binding invalid", False)
        if o08:
            fields.update(o08_method=value["o08_method"], o08_payload=value["o08_payload"])
        is_tool = operation == "tool.chat.invoke"
        has_tool_fields = "tool_name" in value or "tool_arguments" in value
        if is_tool != has_tool_fields or (is_tool and (
            not isinstance(value.get("tool_name"), str) or not re.fullmatch(r"[a-z_]{1,64}", value["tool_name"])
            or not isinstance(value.get("tool_arguments"), str) or len(value["tool_arguments"].encode("utf-8")) > 16 * 1024
            or not isinstance(value.get("tool_result_id"), str) or not _HEX32.fullmatch(value["tool_result_id"])
        )):
            raise CredentialCallbackError("malformed_request", "tool request binding invalid", False)
        if is_tool:
            fields.update(tool_name=value["tool_name"], tool_arguments=value["tool_arguments"])
        if operation == "provider.oauth.tool_continue" and "tool_result_id" not in value:
            raise CredentialCallbackError("malformed_request", "credential tool result binding invalid", False)
        if "tool_result_id" in value:
            tool_result_id = value["tool_result_id"]
            if (operation not in {"provider.http.file_read_continue", "provider.http.question_continue", "provider.http.host_tool_continue", "provider.oauth.tool_continue", "tool.chat.invoke"}
                or "ingress_sha256" not in fields or not isinstance(tool_result_id, str)
                or not re.fullmatch(r"[0-9a-f]{32}|que_[A-Za-z0-9]{1,64}", tool_result_id)):
                raise CredentialCallbackError("malformed_request", "credential tool result binding invalid", False)
            fields["tool_result_id"] = tool_result_id
        requires_body = operation in {"provider.oauth.guarded_wire", "provider.http.guarded_recall", "provider.context.admitted",
                                      "provider.http.o08_continue", "provider.oauth.o08_continue"}
        if requires_body != ("body_sha256" in value) or (requires_body and (
            "ingress_sha256" not in fields or not isinstance(value["body_sha256"], str)
            or not _HEX64.fullmatch(value["body_sha256"])
        )):
            raise CredentialCallbackError("malformed_request", "credential callback body binding is invalid", False)
        if requires_body:
            fields["body_sha256"] = value["body_sha256"]
        supplied = set(value) & _OAUTH_FIELDS
        if (supplied != _OAUTH_REQUEST_FIELDS.get(operation, frozenset())
            or (operation in _OAUTH_REQUEST_FIELDS and "ingress_sha256" not in fields)
            or ("credential_revision" in supplied and (type(value["credential_revision"]) is not int
                or not 1 <= value["credential_revision"] <= 2_147_483_647))
            or ("refresh_lease_id" in supplied and (type(value["refresh_lease_id"]) is not str
                or not re.fullmatch(r"[A-Za-z0-9_-]{43}", value["refresh_lease_id"])))
            or ("refresh_credential" in supplied and not valid_codex_oauth(value["refresh_credential"]))
        ):
            raise CredentialCallbackError("malformed_request", "credential request is malformed", False)
        fields.update({key: value[key] for key in supplied})
        if type(fields["runtime_generation"]) is not int or fields["runtime_generation"] < 0:
            raise CredentialCallbackError("malformed_request", "credential request is malformed", False)
        if type(fields["driver_pid"]) is not int or fields["driver_pid"] < 1:
            raise CredentialCallbackError("malformed_request", "credential request is malformed", False)
        if not isinstance(fields["request_sha256"], str):
            raise CredentialCallbackError("malformed_request", "credential request is malformed", False)
        request = cls(**fields)
        request.verify_hash()
        return request


def _error(request: CredentialCallbackRequest, code: str, safe_message: str, retryable: bool) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "request_id": request.request_id,
        "lease_id": request.lease_id,
        "ok": False,
        "error": {"code": code, "safe_message": safe_message, "retryable": retryable},
        "request_sha256": request.request_sha256,
    }


class CredentialCallbackBroker:
    """Resolve a credential lease at most once per request ID."""

    def __init__(self) -> None:
        self._used_request_ids: set[str] = set()

    def resolve(
        self,
        request: CredentialCallbackRequest,
        loader: Callable[[CredentialCallbackRequest], Any],
        *,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        if request.request_id in self._used_request_ids:
            return _error(request, "credential_lease_used", "credential request has already been used", False)
        self._used_request_ids.add(request.request_id)
        try:
            return self._response(request, loader(request), now=now)
        except Exception:
            return _error(request, "credential_unavailable", "credential lease is unavailable", request.operation not in _OAUTH_REQUEST_FIELDS)

    async def resolve_async(self, request: CredentialCallbackRequest, loader: Callable) -> dict[str, Any]:
        if request.request_id in self._used_request_ids:
            return _error(request, "credential_lease_used", "credential request has already been used", False)
        self._used_request_ids.add(request.request_id)
        try:
            grant = loader(request)
            if inspect.isawaitable(grant):
                grant = await grant
            return self._response(request, grant)
        except Exception as exc:
            # Report only first-party code locations. A credential exception or
            # request payload may contain secrets and must never reach a log.
            site = None
            frame = exc.__traceback__
            while frame:
                module = frame.tb_frame.f_globals.get("__name__", "")
                if module.startswith("src.openclank."):
                    site = (module, frame.tb_frame.f_code.co_name, frame.tb_lineno)
                frame = frame.tb_next
            if site:
                logging.getLogger(__name__).warning("Callback refused %s at %s.%s:%d", request.operation, *site)
            return _error(request, "credential_unavailable", "credential lease is unavailable", request.operation not in _OAUTH_REQUEST_FIELDS)

    @staticmethod
    def _response(request: CredentialCallbackRequest, grant: Any, *, now: datetime | None = None) -> dict[str, Any]:
        if grant is None or getattr(grant, "lease_id", None) != request.lease_id:
            return _error(request, "credential_unavailable", "credential lease is unavailable", True)
        credentials = getattr(grant, "credentials", None)
        if not isinstance(credentials, Mapping):
            return _error(request, "credential_unavailable", "credential lease is unavailable", True)
        encoded_json = _canonical(credentials)
        media = "images" in credentials and _browser_result_request(request)
        actor_roster = (_actor_registration_request(request) and credentials.keys() == {"accepted", "ingress"}
                        and credentials["accepted"] is True and isinstance(credentials["ingress"], dict))
        snapshot = credentials.get("snapshot") if _workflow_snapshot_request(request) else None
        workflow = (credentials.keys() == {"accepted", "snapshot"} and credentials["accepted"] is True
                    and isinstance(snapshot, dict) and snapshot.keys() == {"checkpoint", "notes", "progress"})
        limit = (MAX_BROWSER_RESULT_BYTES if media else MAX_ACTOR_RESULT_BYTES if actor_roster
                 else MAX_WORKFLOW_SNAPSHOT_BYTES if workflow else MAX_CREDENTIAL_BYTES)
        if len(encoded_json) > limit:
            return _error(request, "credential_too_large", "credential lease is unavailable", False)
        expires_at = getattr(grant, "expires_at", None)
        if not isinstance(expires_at, datetime):
            return _error(request, "credential_unavailable", "credential lease is unavailable", True)
        if expires_at.tzinfo is None:
            # ProviderStore persists and returns naive UTC timestamps.
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        timestamp = now or datetime.now(timezone.utc)
        if timestamp.tzinfo is None:
            timestamp = timestamp.replace(tzinfo=timezone.utc)
        if expires_at <= timestamp:
            return _error(request, "credential_expired", "credential lease has expired", False)
        return {
            "schema_version": 1,
            "request_id": request.request_id,
            "lease_id": request.lease_id,
            "ok": True,
            "credential_encoding": "canonical-json-utf8-base64url-nopad",
            "credential_json_base64url": base64.urlsafe_b64encode(encoded_json).decode("ascii").rstrip("="),
            "expires_unix_ms": int(expires_at.timestamp() * 1000),
            "uses_remaining": 1,
            "request_sha256": request.request_sha256,
        }


def provider_credential_loader(
    provider_store: Any,
    *,
    resolve_owner_subject: Callable[[str], str | None],
    holder_id: str,
) -> Callable[[CredentialCallbackRequest], Any]:
    """Build the narrow host loader used by an activated provider driver.

    The callback request contains an immutable account subject, while the
    provider repository is keyed by the current username.  The host supplies
    the authoritative subject→username resolver; this adapter never accepts a
    username from the driver.  The registered holder is fixed by activation,
    and the provider store performs the lease/credential-revision CAS and
    consumes the lease before returning plaintext.
    """

    holder_id = str(holder_id or "").strip()
    if not holder_id or "\x00" in holder_id:
        raise CredentialCallbackError("invalid_holder", "credential callback is unavailable", False)
    if not callable(resolve_owner_subject):
        raise CredentialCallbackError("invalid_owner_resolver", "credential callback is unavailable", False)

    def load(request: CredentialCallbackRequest) -> Any:
        if request.operation not in _PROVIDER_OPERATIONS:
            raise CredentialCallbackError(
                "unsupported_operation",
                "credential callback operation is unavailable",
                False,
            )
        owner = resolve_owner_subject(request.owner_subject_id)
        if not isinstance(owner, str) or not owner.strip():
            raise CredentialCallbackError(
                "owner_unavailable",
                "credential callback owner is unavailable",
                False,
            )
        return provider_store.consume_credential_lease(
            owner=owner,
            lease_id=request.lease_id,
            holder_id=holder_id,
        )

    return load


def _peer_identity(writer: asyncio.StreamWriter) -> tuple[int, int] | None:
    """Get the connected process PID and effective UID from the kernel."""
    sock = writer.get_extra_info("socket")
    if sock is None:
        return None
    try:
        if sys.platform == "linux":
            credentials = struct.Struct("@iII")
            raw = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, credentials.size)
            pid, uid, _ = credentials.unpack(raw)
            return pid, uid
        if sys.platform == "darwin":
            uid = ctypes.c_uint()
            gid = ctypes.c_uint()
            if ctypes.CDLL(None).getpeereid(sock.fileno(), ctypes.byref(uid), ctypes.byref(gid)) == 0:
                # Darwin SOL_LOCAL / LOCAL_PEERPID, documented in sys/un.h.
                pid, = struct.unpack("@i", sock.getsockopt(0, 2, struct.calcsize("@i")))
                return pid, uid.value
    except (OSError, AttributeError, struct.error):
        return None
    return None


def _process_start_token(pid: int) -> str | None:
    """Match the supervisor's OS birth token for this process incarnation."""
    try:
        if sys.platform == "win32":
            from .windows_driver_callback_pipe import process_start_token

            return process_start_token(pid)
        if sys.platform == "linux":
            with open(f"/proc/{pid}/stat", "rb") as process:
                # Linux field 22, after skipping the parenthesized command.
                ticks = process.read().rsplit(b") ", 1)[1].split()[19].decode("ascii")
            with open("/proc/sys/kernel/random/boot_id", encoding="ascii") as boot:
                boot_id = boot.read().strip()
            if boot_id and ticks.isdecimal():
                return f"linux:{boot_id}:{ticks}"
        if sys.platform == "darwin":
            # Darwin sys/proc_info.h: proc_bsdinfo ends with two uint64_t start fields.
            info = struct.Struct("@12I16s32s6IQQ")
            fields = ctypes.create_string_buffer(info.size)
            libproc = ctypes.CDLL("/usr/lib/libproc.dylib")
            if libproc.proc_pidinfo(pid, 3, ctypes.c_uint64(0), fields, info.size) == info.size:
                seconds, micros = info.unpack(fields.raw)[-2:]
                return f"macos:{seconds}:{micros}"
    except (OSError, ValueError, IndexError, AttributeError, struct.error):
        return None
    return None


class CredentialCallbackServer:
    """Private one-request-per-connection UDS callback server.

    Registration is intentionally explicit: the caller supplies the exact
    owner/runtime/driver identity and loader. A later Rust activation seam can
    wrap this class with the paused-child PID/start-token registration flow.
    """

    def __init__(
        self,
        socket_path: str | os.PathLike[str],
        *,
        owner_subject_id: str,
        runtime_id: str,
        runtime_epoch: str,
        runtime_generation: int,
        driver_pid: int,
        driver_start_token: str,
        loader: Callable[[CredentialCallbackRequest], Any],
        callback_nonce: str | None = None,
    ) -> None:
        self.socket_path = os.fspath(socket_path)
        self.owner_subject_id = owner_subject_id
        self.runtime_id = runtime_id
        self.runtime_epoch = runtime_epoch
        self.runtime_generation = runtime_generation
        self.driver_pid = driver_pid
        self.driver_start_token = driver_start_token
        self.loader = loader
        self._callback_nonce = callback_nonce
        self.broker = CredentialCallbackBroker()
        self._server: asyncio.AbstractServer | None = None
        self._pipe_server = None
        self._closed = False

    async def start(self) -> None:
        if sys.platform == "win32":
            from .windows_driver_callback_pipe import CredentialPipeServer

            if not self._callback_nonce:
                raise CredentialCallbackError("invalid_registration", "callback registration is invalid", False)
            self._pipe_server = CredentialPipeServer(self.socket_path, self._handle)
            return
        parent = os.path.dirname(self.socket_path)
        if not parent or len(os.fsencode(self.socket_path)) > 100:
            raise CredentialCallbackError("unsafe_callback_path", "callback endpoint is invalid", False)
        os.makedirs(parent, mode=0o700, exist_ok=True)
        os.chmod(parent, 0o700)
        try:
            mode = os.lstat(self.socket_path).st_mode
        except FileNotFoundError:
            mode = None
        if mode is not None:
            if not stat.S_ISSOCK(mode):
                raise CredentialCallbackError("callback_endpoint_exists", "callback endpoint is unavailable", False)
            os.unlink(self.socket_path)
        self._server = await asyncio.start_unix_server(self._handle, path=self.socket_path)
        os.chmod(self.socket_path, 0o600)

    async def close(self) -> None:
        self._closed = True
        if sys.platform == "win32":
            if self._pipe_server is not None:
                await self._pipe_server.close()
                self._pipe_server = None
            return
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None
        try:
            os.unlink(self.socket_path)
        except FileNotFoundError:
            pass

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            if self._closed or not self._peer_matches(writer):
                return
            if sys.platform == "win32":
                if not self._callback_nonce or _process_start_token(self.driver_pid) != self.driver_start_token:
                    return
                challenge = await reader.readexactly(32)
                proof = hmac.digest(
                    self._callback_nonce.encode("utf-8"),
                    b"openclank-windows-credential-callback-v1\x00" + challenge,
                    "sha256",
                )
                writer.write(proof)
                await writer.drain()
            header = await reader.readexactly(4)
            size = int.from_bytes(header, "big")
            if size == 0 or size > MAX_CALLBACK_FRAME_BYTES:
                return
            body = await reader.readexactly(size)
            try:
                raw = json.loads(body.decode("utf-8"))
                request = CredentialCallbackRequest.from_wire(raw)
            except (UnicodeDecodeError, json.JSONDecodeError, CredentialCallbackError):
                return
            if (
                self._closed
                or _process_start_token(self.driver_pid) != self.driver_start_token
                or request.owner_subject_id != self.owner_subject_id
                or request.runtime_id != self.runtime_id
                or request.runtime_epoch != self.runtime_epoch
                or request.runtime_generation != self.runtime_generation
                or request.driver_pid != self.driver_pid
                or request.driver_start_token != self.driver_start_token
            ):
                response = _error(request, "stale_generation", "credential request is stale", False)
            else:
                response = await self.broker.resolve_async(request, self.loader)
                if self._closed or _process_start_token(self.driver_pid) != self.driver_start_token:
                    return
            encoded = _canonical(response)
            if len(encoded) > MAX_CALLBACK_FRAME_BYTES:
                frame_limit = (MAX_BROWSER_RESULT_FRAME_BYTES if _browser_result_request(request)
                               else MAX_ACTOR_RESULT_FRAME_BYTES if _actor_registration_request(request)
                               else MAX_WORKFLOW_SNAPSHOT_FRAME_BYTES if _workflow_snapshot_request(request)
                               else MAX_CALLBACK_FRAME_BYTES)
                if len(encoded) > frame_limit or response.get("ok") is not True:
                    return
            writer.write(len(encoded).to_bytes(4, "big") + encoded)
            await writer.drain()
        except (asyncio.IncompleteReadError, ConnectionError, OSError):
            return
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass

    def _peer_matches(self, writer: asyncio.StreamWriter) -> bool:
        if sys.platform == "win32":
            from .windows_driver_callback_pipe import client_pid

            return client_pid(writer) == self.driver_pid
        return _peer_identity(writer) == (self.driver_pid, os.geteuid())


@dataclass
class DriverCallbackRegistration:
    """A generation-bound host registration ready for driver activation.

    Creation starts the private listener and returns only opaque activation
    metadata.  The registered loader is fixed to the supplied holder and
    subject resolver; callers cannot replace it after the endpoint is live.
    This object intentionally does not spawn or resume a driver.
    """

    registration_id: str
    callback_nonce: str
    callback_binding_sha256: str
    callback_endpoint: str
    owner_subject_id: str
    runtime_id: str
    runtime_epoch: str
    runtime_generation: int
    driver_pid: int
    driver_start_token: str
    _server: CredentialCallbackServer

    @classmethod
    async def create(
        cls,
        runtime_dir: str | os.PathLike[str],
        *,
        owner_subject_id: str,
        runtime_id: str,
        runtime_epoch: str,
        runtime_generation: int,
        driver_pid: int,
        driver_start_token: str,
        registration_id: str | None = None,
        provider_store: Any,
        resolve_owner_subject: Callable[[str], str | None],
        holder_id: str,
        ingress_loader: Callable[[CredentialCallbackRequest], Any] | None = None,
    ) -> "DriverCallbackRegistration":
        runtime_dir = os.fspath(runtime_dir)
        if not os.path.isabs(runtime_dir):
            raise CredentialCallbackError("unsafe_callback_path", "callback endpoint is invalid", False)
        if not isinstance(owner_subject_id, str) or not _TEXT.fullmatch(owner_subject_id):
            raise CredentialCallbackError("invalid_owner", "callback registration is invalid", False)
        if not isinstance(runtime_id, str) or not _TEXT.fullmatch(runtime_id):
            raise CredentialCallbackError("invalid_runtime", "callback registration is invalid", False)
        if not isinstance(runtime_epoch, str) or not _HEX32.fullmatch(runtime_epoch):
            raise CredentialCallbackError("invalid_runtime", "callback registration is invalid", False)
        if not isinstance(runtime_generation, int) or runtime_generation < 0:
            raise CredentialCallbackError("invalid_runtime", "callback registration is invalid", False)
        if not isinstance(driver_pid, int) or driver_pid < 1:
            raise CredentialCallbackError("invalid_driver", "callback registration is invalid", False)
        if not isinstance(driver_start_token, str) or not _TEXT.fullmatch(driver_start_token):
            raise CredentialCallbackError("invalid_driver", "callback registration is invalid", False)
        if registration_id is None:
            registration_id = secrets.token_hex(16)
        elif not isinstance(registration_id, str) or not _HEX32.fullmatch(registration_id):
            raise CredentialCallbackError("invalid_registration", "callback registration is invalid", False)
        callback_nonce = secrets.token_urlsafe(32)
        if sys.platform == "win32":
            from .windows_driver_callback_pipe import endpoint

            callback_endpoint = endpoint(registration_id)
        else:
            callback_endpoint = os.path.join(runtime_dir, f"driver-callback-{registration_id}.sock")
        binding = {
            "schema_version": 1,
            "registration_id": registration_id,
            "driver_pid": driver_pid,
            "driver_start_token": driver_start_token,
            "callback_endpoint": callback_endpoint,
            "callback_nonce": callback_nonce,
            "owner_subject_id": owner_subject_id,
            "runtime_id": runtime_id,
            "runtime_epoch": runtime_epoch,
            "runtime_generation": runtime_generation,
        }
        callback_binding_sha256 = hashlib.sha256(_canonical(binding)).hexdigest()
        loader = ingress_loader if ingress_loader is not None else provider_credential_loader(
            provider_store,
            resolve_owner_subject=resolve_owner_subject,
            holder_id=holder_id,
        )
        server = CredentialCallbackServer(
            callback_endpoint,
            owner_subject_id=owner_subject_id,
            runtime_id=runtime_id,
            runtime_epoch=runtime_epoch,
            runtime_generation=runtime_generation,
            driver_pid=driver_pid,
            driver_start_token=driver_start_token,
            loader=loader,
            callback_nonce=callback_nonce,
        )
        try:
            await server.start()
        except Exception:
            await server.close()
            raise
        return cls(
            registration_id=registration_id,
            callback_nonce=callback_nonce,
            callback_binding_sha256=callback_binding_sha256,
            callback_endpoint=callback_endpoint,
            owner_subject_id=owner_subject_id,
            runtime_id=runtime_id,
            runtime_epoch=runtime_epoch,
            runtime_generation=runtime_generation,
            driver_pid=driver_pid,
            driver_start_token=driver_start_token,
            _server=server,
        )

    def activation_payload(self) -> dict[str, Any]:
        return {
            "registration_id": self.registration_id,
            "callback_endpoint": self.callback_endpoint,
            "callback_nonce": self.callback_nonce,
            "callback_binding_sha256": self.callback_binding_sha256,
        }

    async def close(self) -> None:
        await self._server.close()


__all__ = [
    "CredentialCallbackBroker",
    "CredentialCallbackError",
    "CredentialCallbackRequest",
    "CredentialCallbackServer",
    "DriverCallbackRegistration",
    "provider_credential_loader",
]
