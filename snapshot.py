"""Offline resolution of a Solana address from a historical peaq DID snapshot.

The result only reports what the supplied snapshot claims. Nothing is checked
against a chain and no key possession is proven, so ``verified`` is always False.
All rejected input raises ValueError.
"""

import re

import bridge

METHOD_TYPE = "Ed25519VerificationKey2020"
ED25519_PREFIX = b"\xed\x01"
KEY_LENGTH = 32
MAX_MULTIBASE_LENGTH = 64  # A valid value is about 48 characters.

_EVM_ADDRESS = re.compile(r"0x[0-9a-fA-F]{40}")


def _evm_address(value: object, name: str) -> str:
    if not isinstance(value, str) or not _EVM_ADDRESS.fullmatch(value):
        raise ValueError(f"{name} must be a 0x-prefixed 20-byte hex address")
    if int(value, 16) == 0:
        raise ValueError(f"{name} must not be the zero address")
    return value.lower()


def _decode_key(value: object) -> bytes:
    if not isinstance(value, str) or not value.startswith("z"):
        raise ValueError("public_key_multibase must be a base58btc 'z' string")
    if len(value) > MAX_MULTIBASE_LENGTH:
        raise ValueError("public_key_multibase is too long")
    raw = bridge._b58decode(value[1:])
    if len(raw) != len(ED25519_PREFIX) + KEY_LENGTH:
        raise ValueError("public_key_multibase has the wrong length")
    if not raw.startswith(ED25519_PREFIX):
        raise ValueError("public_key_multibase is not an Ed25519 key")
    if bridge._b58encode(raw) != value[1:]:
        raise ValueError("public_key_multibase is not canonical base58btc")
    return raw[len(ED25519_PREFIX):]


def resolve(snapshot: dict) -> dict:
    """Return the single Solana address claimed by the snapshot's controller.

    A method matches only if its controller is the owner's bare EVM address,
    ignoring case; any other form, such as ``did:peaq:<address>``, is ignored.
    Method ids and fragments are never consulted.
    """
    if not isinstance(snapshot, dict):
        raise ValueError("snapshot must be a dict")
    owner = _evm_address(snapshot.get("owner"), "owner")
    controller = _evm_address(snapshot.get("controller"), "controller")
    if owner != controller:
        raise ValueError("owner and controller differ")

    document = snapshot.get("did_document")
    if not isinstance(document, dict):
        raise ValueError("did_document must be a dict")
    methods = document.get("verification_methods")
    if not isinstance(methods, list):
        raise ValueError("verification_methods must be a list")

    keys = set()
    for method in methods:
        if not isinstance(method, dict):
            raise ValueError("each verification method must be a dict")
        if method.get("method_type") != METHOD_TYPE:
            continue
        method_controller = method.get("controller")
        if not isinstance(method_controller, str):
            raise ValueError("verification method controller must be a string")
        if method_controller.lower() != owner:
            continue
        keys.add(_decode_key(method.get("public_key_multibase")))

    if not keys:
        raise ValueError("no matching Ed25519 verification method")
    if len(keys) > 1:
        raise ValueError("conflicting Ed25519 verification methods")
    return {"solanaAddress": bridge._b58encode(keys.pop()), "verified": False}
