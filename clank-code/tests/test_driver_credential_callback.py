from __future__ import annotations

import base64
import hashlib
import json
import asyncio
import os
import sys
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone

import jsonschema
import pytest

from src.openclank.driver_credential_callback import (
    CredentialCallbackBroker,
    CredentialCallbackError,
    CredentialCallbackRequest,
    CredentialCallbackServer,
    DriverCallbackRegistration,
    _process_start_token,
    provider_credential_loader,
)


ROOT = __import__("pathlib").Path(__file__).resolve().parents[1]


@dataclass(frozen=True)
class Grant:
    lease_id: str
    expires_at: datetime
    credentials: dict[str, str]


def request(request_id: str = "a" * 32) -> CredentialCallbackRequest:
    unsigned = {
        "schema_version": 1,
        "request_id": request_id,
        "lease_id": "lease-1",
        "owner_subject_id": "subject-1",
        "runtime_id": "runtime-1",
        "runtime_epoch": "b" * 32,
        "runtime_generation": 2,
        "driver_pid": 42,
        "driver_start_token": "start-1",
        "operation": "provider.http",
    }
    digest = hashlib.sha256(json.dumps(unsigned, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return CredentialCallbackRequest.from_wire({**unsigned, "request_sha256": digest})


@pytest.mark.parametrize("operation", ["provider.http.guarded_recall", "provider.context.admitted"])
def test_guarded_provider_callback_requires_both_bindings(operation):
    frame = replace(request(), operation=operation, body_sha256="a" * 64, ingress_sha256="b" * 64)
    digest = hashlib.sha256(json.dumps(frame.unsigned(), sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    wire = replace(frame, request_sha256=digest).to_wire()
    parsed = CredentialCallbackRequest.from_wire(wire)
    parsed.verify_hash()
    schema = json.loads((ROOT / "contracts/openclank/driver-credential-callback-v1.schema.json").read_text())
    jsonschema.validate(wire, schema)
    for changed in ({"operation": "provider.http"}, {"body_sha256": ""}, {"body_sha256": None}, {"ingress_sha256": None}):
        mutation = {key: val for key, val in (wire | changed).items() if val is not None}
        with pytest.raises(CredentialCallbackError):
            CredentialCallbackRequest.from_wire(mutation)
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate(mutation, schema)


def test_one_shot_response_is_canonical_and_replay_does_not_disclose():
    current = datetime(2026, 1, 1, tzinfo=timezone.utc)
    broker = CredentialCallbackBroker()
    req = request()
    response = broker.resolve(req, lambda _: Grant("lease-1", current + timedelta(seconds=10), {"token": "secret", "z": "last"}), now=current)
    assert response["ok"] is True
    decoded = json.loads(base64.urlsafe_b64decode(response["credential_json_base64url"] + "=="))
    assert decoded == {"token": "secret", "z": "last"}
    replay = broker.resolve(req, lambda _: pytest.fail("loader must not run twice"), now=current)
    assert replay["error"]["code"] == "credential_lease_used"
    expires = current + timedelta(seconds=10)
    naive_utc = broker.resolve(
        request("b" * 32), lambda _: Grant("lease-1", expires.replace(tzinfo=None), {"token": "fixture"}), now=current,
    )
    assert naive_utc["ok"] is True
    assert naive_utc["expires_unix_ms"] == int(expires.timestamp() * 1000)


def test_hash_binding_expiry_and_loader_fail_closed():
    req = request()
    malformed = req.to_wire()
    malformed["operation"] = "provider.other"
    with pytest.raises(CredentialCallbackError, match="binding"):
        CredentialCallbackRequest.from_wire(malformed)
    nul = req.to_wire()
    nul["driver_start_token"] = "bad\x00token"
    with pytest.raises(CredentialCallbackError, match="malformed"):
        CredentialCallbackRequest.from_wire(nul)
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    broker = CredentialCallbackBroker()
    expired = broker.resolve(req, lambda _: Grant("lease-1", now, {"token": "secret"}), now=now)
    assert expired["error"]["code"] == "credential_expired"
    unavailable = broker.resolve(request("e" * 32), lambda _: (_ for _ in ()).throw(RuntimeError()), now=now)
    assert unavailable["error"]["code"] == "credential_unavailable"
    oversized = broker.resolve(request("d" * 32), lambda _: Grant("lease-1", now + timedelta(seconds=1), {"token": "x" * (46 * 1024)}), now=now)
    assert oversized["error"]["code"] == "credential_too_large"


def test_large_signed_actor_roster_has_its_own_reply_bound():
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    expiry = now + timedelta(seconds=10)
    payload = {"accepted": True, "ingress": {"descriptor": "x" * 116_407}}
    actor = replace(request(), operation="tool.chat.o08", o08_method="actor_register")
    broker = CredentialCallbackBroker()
    result = broker.resolve(actor, lambda _: Grant(actor.lease_id, expiry, payload), now=now)
    assert result["ok"] is True
    schema = json.loads((ROOT / "contracts/openclank/driver-credential-callback-v1.schema.json").read_text())
    jsonschema.validate(result, schema)
    assert len(json.dumps(result).encode()) < 256 * 1024

    normal = request("b" * 32)
    denied = broker.resolve(normal, lambda _: Grant(normal.lease_id, expiry, payload), now=now)
    assert denied["error"]["code"] == "credential_too_large"
    wrong_shape = replace(actor, request_id="c" * 32)
    denied = broker.resolve(wrong_shape, lambda _: Grant(actor.lease_id, expiry, {"token": "x" * 116_407}), now=now)
    assert denied["error"]["code"] == "credential_too_large"


def test_large_workflow_snapshot_uses_only_its_authenticated_reply_scope():
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    expiry = now + timedelta(seconds=10)
    payload = {"accepted": True, "snapshot": {"checkpoint": {"state": "not_found"},
        "notes": {"state": "found", "text": "word\n" * 30_000}, "progress": {"items": [], "complete": True}}}
    snapshot = replace(request(), operation="tool.chat.o08", o08_method="workflow_snapshot")
    broker = CredentialCallbackBroker()
    result = broker.resolve(snapshot, lambda _: Grant(snapshot.lease_id, expiry, payload), now=now)
    assert result["ok"] is True
    decoded = base64.urlsafe_b64decode(result["credential_json_base64url"] + "==")
    assert json.loads(decoded) == payload

    other = replace(snapshot, request_id="b" * 32, o08_method="status")
    denied = broker.resolve(other, lambda _: Grant(other.lease_id, expiry, payload), now=now)
    assert denied["error"]["code"] == "credential_too_large"


def test_provider_loader_binds_subject_holder_and_operation():
    class Store:
        def __init__(self):
            self.calls = []

        def consume_credential_lease(self, **kwargs):
            self.calls.append(kwargs)
            return Grant(
                kwargs["lease_id"],
                datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(seconds=10),
                {"token": "opaque"},
            )

    store = Store()
    loader = provider_credential_loader(
        store,
        resolve_owner_subject=lambda subject: {"subject-1": "alice"}.get(subject),
        holder_id="driver-holder",
    )
    grant = loader(request())
    assert grant.credentials == {"token": "opaque"}
    assert store.calls == [
        {"owner": "alice", "lease_id": "lease-1", "holder_id": "driver-holder"}
    ]

    unsupported = request("c" * 32)
    unsupported = CredentialCallbackRequest(
        **{**unsupported.__dict__, "operation": "provider.refresh"},
    )
    with pytest.raises(CredentialCallbackError, match="operation"):
        loader(unsupported)

    unknown = request("b" * 32)
    unknown = CredentialCallbackRequest(
        **{**unknown.__dict__, "owner_subject_id": "subject-unknown"},
    )
    with pytest.raises(CredentialCallbackError, match="owner"):
        loader(unknown)


def test_callback_schema_accepts_request_success_and_failure():
    schema = json.loads((ROOT / "contracts/openclank/driver-credential-callback-v1.schema.json").read_text())
    for path in (
        {"schema_version": 1, "request_id": "a" * 32, "lease_id": "l", "owner_subject_id": "o", "runtime_id": "r", "runtime_epoch": "b" * 32, "runtime_generation": 0, "driver_pid": 1, "driver_start_token": "s", "operation": "provider.http", "request_sha256": "c" * 64},
        {"schema_version": 1, "request_id": "a" * 32, "lease_id": "l", "ok": True, "credential_encoding": "canonical-json-utf8-base64url-nopad", "credential_json_base64url": "e30", "expires_unix_ms": 1, "uses_remaining": 1, "request_sha256": "c" * 64},
        {"schema_version": 1, "request_id": "a" * 32, "lease_id": "l", "ok": False, "error": {"code": "credential_expired", "safe_message": "expired", "retryable": False}, "request_sha256": "c" * 64},
    ):
        jsonschema.validate(path, schema)


def test_native_provider_terminal_requires_one_exact_attempt_and_ingress():
    frame = replace(request(), operation="provider.cross_model.primary_terminal",
                    fallback_attempt_id="a" * 64, ingress_sha256="b" * 64)
    digest = hashlib.sha256(json.dumps(frame.unsigned(), sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    wire = replace(frame, request_sha256=digest).to_wire()
    schema = json.loads((ROOT / "contracts/openclank/driver-credential-callback-v1.schema.json").read_text())
    jsonschema.validate(wire, schema)
    CredentialCallbackRequest.from_wire(wire).verify_hash()
    for changes in ({"fallback_attempt_id": None}, {"ingress_sha256": None}, {"operation": "provider.http"}):
        with pytest.raises(CredentialCallbackError):
            CredentialCallbackRequest.from_wire({**wire, **changes})
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({**wire, **changes}, schema)
    with pytest.raises(CredentialCallbackError, match="binding is invalid"):
        CredentialCallbackRequest.from_wire({**wire, "fallback_attempt_id": "c" * 64})


def test_native_primary_terminal_retires_exact_attempt_once():
    from types import SimpleNamespace

    from src.openclank.native_managed_provider import NativeDispatch, NativeManagedProvider
    from src.openclank.provider_callbacks import ManagedProviderCallbackError

    async def scenario():
        broker = NativeManagedProvider.__new__(NativeManagedProvider)
        broker._closed = False
        broker._pending = {}
        calls = []

        async def record(attempt):
            calls.append(attempt)
            return True

        entry = NativeDispatch(
            "lease", "chat", "session", "root", 1, "connection/model", "closure", (1, 1, 0), None,
            {"primary_fallback_attempt": "a" * 64, "family_id": "anthropic", "adapter_id": "anthropic-messages",
             "endpoint": "https://api.anthropic.com/v1"},
            SimpleNamespace(connection_id="connection", account_id="account", actor_id="main"), lambda: True,
            record_primary_fallback_terminal=record, redeemed=True,
        )
        broker._pending[entry.ingress_id] = entry
        with pytest.raises(ManagedProviderCallbackError):
            await broker._record_primary_fallback_terminal(entry, "b" * 64)
        assert not calls
        receipt = await broker._record_primary_fallback_terminal(entry, "a" * 64)
        assert receipt.credentials == {"accepted": True}
        with pytest.raises(ManagedProviderCallbackError):
            await broker._record_primary_fallback_terminal(entry, "a" * 64)
        with pytest.raises(ManagedProviderCallbackError):
            await broker.commit(entry)
        assert calls == ["a" * 64]

    asyncio.run(scenario())


def test_private_uds_server_enforces_identity_and_one_shot(tmp_path):
    async def scenario():
        current = datetime.now(timezone.utc)
        token = _process_start_token(os.getpid())
        if token is None:
            pytest.skip("OS process birth identity unavailable")

        def signed(value):
            fields = value.unsigned()
            digest = hashlib.sha256(json.dumps(fields, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
            return CredentialCallbackRequest.from_wire({**fields, "request_sha256": digest})

        request_value = signed(replace(request("f" * 32), driver_pid=os.getpid(), driver_start_token=token))
        snapshot = {"accepted": True, "snapshot": {"checkpoint": {"state": "not_found"},
            "notes": {"state": "found", "text": "real framing check\n" * 8_000},
            "progress": {"items": [], "complete": True}}}
        callback_parent = __import__("pathlib").Path(f"/tmp/ocb-{os.getpid()}")
        callback_parent.mkdir(mode=0o700, exist_ok=True)
        socket_path = callback_parent / "callback.sock"
        try:
            socket_path.unlink()
        except FileNotFoundError:
            pass
        server = CredentialCallbackServer(
            socket_path,
            owner_subject_id=request_value.owner_subject_id,
            runtime_id=request_value.runtime_id,
            runtime_epoch=request_value.runtime_epoch,
            runtime_generation=request_value.runtime_generation,
            driver_pid=request_value.driver_pid,
            driver_start_token=request_value.driver_start_token,
            loader=lambda value: Grant("lease-1", current + timedelta(seconds=10),
                snapshot if value.o08_method == "workflow_snapshot" else {"token": "secret"}),
        )
        await server.start()
        assert socket_path.stat().st_mode & 0o777 == 0o600
        async def call(value):
            reader, writer = await asyncio.open_unix_connection(socket_path)
            body = json.dumps(value.to_wire(), separators=(",", ":")).encode()
            writer.write(len(body).to_bytes(4, "big") + body)
            await writer.drain()
            header = await reader.readexactly(4)
            payload = await reader.readexactly(int.from_bytes(header, "big"))
            writer.close()
            await writer.wait_closed()
            return json.loads(payload)
        try:
            impostor = await asyncio.create_subprocess_exec(
                sys.executable, "-c", """
import socket, sys

with socket.socket(socket.AF_UNIX) as sock:
    sock.settimeout(3)
    sock.connect(sys.argv[1])
    try:
        sock.sendall(sys.stdin.buffer.read())
        raise SystemExit(1 if sock.recv(4) else 0)
    except (BrokenPipeError, ConnectionResetError):
        pass
""", str(socket_path), stdin=asyncio.subprocess.PIPE,
            )
            body = json.dumps(request_value.to_wire(), separators=(",", ":")).encode()
            await impostor.communicate(len(body).to_bytes(4, "big") + body)
            assert impostor.returncode == 0

            result = await call(request_value)
            assert result["ok"] is True
            assert (await call(request_value))["error"]["code"] == "credential_lease_used"
            workflow = signed(replace(request_value, request_id="a" * 32, operation="tool.chat.o08",
                                      o08_method="workflow_snapshot", o08_payload="{}", ingress_sha256="b" * 64))
            result = await call(workflow)
            assert result["ok"] is True
            assert json.loads(base64.urlsafe_b64decode(result["credential_json_base64url"] + "==")) == snapshot
            stale = signed(replace(request_value, request_id="e" * 32, runtime_generation=99))
            assert (await call(stale))["error"]["code"] == "stale_generation"
            server.driver_start_token = "different-incarnation"
            stale = signed(replace(request_value, request_id="c" * 32, driver_start_token=server.driver_start_token))
            assert (await call(stale))["error"]["code"] == "stale_generation"
        finally:
            await server.close()
            assert not socket_path.exists()
            callback_parent.rmdir()
    asyncio.run(scenario())


def test_registration_starts_bound_listener_and_returns_activation_metadata(tmp_path):
    class Store:
        def consume_credential_lease(self, **kwargs):
            return Grant(
                kwargs["lease_id"],
                datetime.now(timezone.utc) + timedelta(seconds=10),
                {"token": "registration-secret"},
            )

    async def scenario():
        callback_parent = __import__("pathlib").Path(f"/tmp/oc-registration-{os.getpid()}")
        callback_parent.mkdir(mode=0o700, exist_ok=True)
        registration = await DriverCallbackRegistration.create(
            callback_parent,
            owner_subject_id="subject-1",
            runtime_id="runtime-1",
            runtime_epoch="b" * 32,
            runtime_generation=2,
            driver_pid=42,
            driver_start_token="start-1",
            registration_id="e" * 32,
            provider_store=Store(),
            resolve_owner_subject=lambda subject: {"subject-1": "alice"}.get(subject),
            holder_id="driver-holder",
        )
        try:
            activation = registration.activation_payload()
            assert set(activation) == {
                "registration_id",
                "callback_endpoint",
                "callback_nonce",
                "callback_binding_sha256",
            }
            assert activation["registration_id"] == "e" * 32
            assert len(activation["callback_nonce"]) == 43
            assert len(activation["callback_binding_sha256"]) == 64
            endpoint = __import__("pathlib").Path(activation["callback_endpoint"])
            assert endpoint.exists()
            assert endpoint.stat().st_mode & 0o777 == 0o600
        finally:
            await registration.close()
        assert not endpoint.exists()
        callback_parent.rmdir()

    asyncio.run(scenario())
