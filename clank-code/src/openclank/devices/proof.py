"""Verify Gribble v1 signatures against the exact received bytes."""

import base64
import hashlib
import json
import re

from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

ORIGIN = "https://openclank.dev"
MAX_BODY = 128 * 1024


def decode(value):
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,160}", value):
        raise ValueError("Invalid proof encoding")
    raw = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    if base64.urlsafe_b64encode(raw).decode().rstrip("=") != value:
        raise ValueError("Noncanonical proof encoding")
    return raw


def _object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate JSON key")
    return result


def _reject_number(_):
    raise ValueError("Only integer numbers are supported")


def parse_body(raw):
    try:
        body = json.loads(raw.decode(), object_pairs_hook=_object, parse_float=_reject_number,
                          parse_constant=_reject_number)
        if not isinstance(body, dict):
            raise ValueError("Expected an object")
        json.dumps(body, ensure_ascii=False).encode()  # Reject unpaired UTF-16 surrogates.
        return body
    except RecursionError as exc:
        raise ValueError("JSON nesting limit exceeded") from exc


def verify(path, raw, headers, now, *, origin=ORIGIN):
    def header(name):
        values = headers.getlist("x-gribble-" + name)
        if len(values) != 1:
            raise ValueError("Expected one proof header")
        return values[0]

    key, timestamp, nonce = header("key"), header("time"), header("nonce")
    if not re.fullmatch(r"[0-9]{13}", timestamp) or abs(now - int(timestamp)) > 60_000:
        raise ValueError("Check the device clock")
    if len(decode(nonce)) != 16:
        raise ValueError("Invalid nonce")
    message = "\n".join(("gribble-v1", "POST", origin, path, timestamp, nonce,
                         hashlib.sha256(raw).hexdigest())).encode()
    der = decode(key)
    try:
        public = serialization.load_der_public_key(der)
        if not isinstance(public, ec.EllipticCurvePublicKey) or not isinstance(public.curve, ec.SECP256R1):
            raise ValueError("Expected P-256")
        if public.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo) != der:
            raise ValueError("Noncanonical public key")
        public.verify(decode(header("signature")), message, ec.ECDSA(hashes.SHA256()))
    except (InvalidSignature, UnsupportedAlgorithm) as exc:
        raise ValueError("Invalid device signature") from exc
    return key, nonce
