"""Optional UnifiedPush hints for distributors accepting Web Push without VAPID."""
import http.client
import logging
import os
import re
import socket
import ssl
import threading
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from src.url_safety import check_outbound_url
from .proof import decode

_log = logging.getLogger(__name__)
_HINT = b"wake"


def _encrypt(p256dh, auth):
    """RFC 8291 §§3–4. One fixed hint, fresh sender key and salt per message."""
    recipient = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), p256dh)
    sender = ec.generate_private_key(ec.SECP256R1())
    public = sender.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    secret = sender.exchange(ec.ECDH(), recipient)
    info = b"WebPush: info\0" + p256dh + public
    ikm = HKDF(hashes.SHA256(), 32, auth, info).derive(secret)
    salt = os.urandom(16)
    key = HKDF(hashes.SHA256(), 16, salt, b"Content-Encoding: aes128gcm\0").derive(ikm)
    nonce = HKDF(hashes.SHA256(), 12, salt, b"Content-Encoding: nonce\0").derive(ikm)
    header = salt + (4096).to_bytes(4, "big") + bytes([len(public)]) + public
    return header + AESGCM(key).encrypt(nonce, _HINT + b"\x02", None)


class UnifiedPush:
    def __init__(self, origin):
        parsed = urlsplit(origin)
        if (not re.fullmatch(r"https://[a-zA-Z0-9.-]+(?::[0-9]{1,5})?", origin)
                or not parsed.hostname or parsed.port == 0):
            raise ValueError("Expected HTTPS distributor origin")
        self.origin = origin
        self.host = parsed.hostname
        self.port = parsed.port or 443
        self._slots = threading.BoundedSemaphore(4)

    @classmethod
    def from_env(cls):
        origin = os.environ.get("OPENCLANK_UNIFIEDPUSH_ORIGIN")
        if origin:
            try:
                return cls(origin)
            except ValueError:
                _log.warning("Invalid OPENCLANK_UNIFIEDPUSH_ORIGIN, Android wake disabled")
        return None

    def _target(self, endpoint):
        if (not isinstance(endpoint, str) or len(endpoint) > 4096
                or not endpoint.startswith(self.origin + "/")
                or re.search(r"[^!-~]|[#\\]", endpoint)):
            raise ValueError("Unexpected distributor")
        target = endpoint[len(self.origin):]
        if target.startswith("//"):
            raise ValueError("Ambiguous path")
        return target

    def subscription(self, endpoint, p256dh, auth):
        self._target(endpoint)
        key = decode(p256dh)
        secret = decode(auth)
        if len(secret) != 16 or len(key) != 65:
            raise ValueError("Invalid subscription keys")
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), key)
        return endpoint, key, secret

    def submit(self, subscription, current, expired):
        # Don't block admission or build an unbounded backlog during distributor outages.
        if not self._slots.acquire(blocking=False):
            return

        def run():
            try:
                if self._post(*subscription, current) in (404, 410):
                    expired()
            except Exception:
                # Exceptions may include the secret endpoint. Foreground pull remains available.
                _log.warning("Android wake unavailable, waiting for foreground pull")
            finally:
                self._slots.release()

        try:
            threading.Thread(target=run, daemon=True, name="alarm-wake").start()
        except RuntimeError:
            self._slots.release()

    def _post(self, endpoint, key, auth, current):
        target = self._target(endpoint)
        ips = [entry[4][0] for entry in socket.getaddrinfo(self.host, self.port, type=socket.SOCK_STREAM)]
        safe, _ = check_outbound_url(self.origin, block_private=True, resolver=lambda _: ips)
        if not safe:
            raise ValueError("Unsafe distributor address")
        # Connect only to the vetted address. Keep SNI, certificate and Host tied to the admin origin.
        context = ssl.create_default_context()
        connection = http.client.HTTPSConnection(self.host, self.port, timeout=4, context=context)
        connection.set_debuglevel(0)
        try:
            with socket.create_connection((ips[0], self.port), timeout=4) as sock:
                connection.sock = context.wrap_socket(sock, server_hostname=self.host)
                if not current():
                    return None
                connection.request("POST", target, body=_encrypt(key, auth), headers={
                    "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
                    "TTL": "30", "Urgency": "high", "Connection": "close"})
                with connection.getresponse() as response:
                    return response.status
        finally:
            connection.close()
