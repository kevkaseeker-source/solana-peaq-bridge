"""Structural translation of synthetic peaq DID documents to Solana addresses (no proof of control)."""
import json
import re
import unittest

MAX_CHARS, MAX_DEPTH, MAX_KEY_CHARS = 2048, 3, 64
ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
INDEX = {char: value for value, char in enumerate(ALPHABET)}
DID = re.compile(r"did:peaq:[a-z0-9]{1,32}")
JSON_STRING = re.compile(r'"(?:[^"\\]|\\.)*"', re.DOTALL)


class TranslateError(ValueError):
    """Carries only a stable code, never input content."""


def _require(condition: bool, code: str) -> None:
    if not condition:
        raise TranslateError(code)


def _b58decode(text: str) -> bytes:
    number = 0
    for char in text:
        _require(char in INDEX, "E_BASE58")
        number = number * 58 + INDEX[char]
    zeros = len(text) - len(text.lstrip("1"))
    return bytes(zeros) + number.to_bytes((number.bit_length() + 7) // 8, "big")


def _b58encode(data: bytes) -> str:
    number, output = int.from_bytes(data, "big"), ""
    while number:
        number, digit = divmod(number, 58)
        output = ALPHABET[digit] + output
    return "1" * (len(data) - len(data.lstrip(b"\0"))) + output


def _unique(pairs: list) -> dict:
    result = dict(pairs)
    _require(len(result) == len(pairs), "E_DUPLICATE_KEY")
    return result


def _parse(raw: str) -> object:
    _require(isinstance(raw, str), "E_INPUT_TYPE")
    _require(len(raw) <= MAX_CHARS, "E_SIZE")
    depth = 0
    for char in JSON_STRING.sub("", raw):
        depth += (char in "{[") - (char in "}]")
        _require(depth <= MAX_DEPTH, "E_DEPTH")
    try:
        return json.loads(raw, object_pairs_hook=_unique)
    except TranslateError:
        raise
    except (ValueError, RecursionError):
        pass  # Raise outside the handler so the parser error (which holds the input) is not chained.
    raise TranslateError("E_JSON")


def _fields(value: object, *names: str) -> list:
    _require(isinstance(value, dict), "E_TYPE")
    _require(set(value) == set(names), "E_KEYS")
    return [value[name] for name in names]


def translate(raw: str) -> dict:
    subject, controller, methods = _fields(_parse(raw), "id", "controller", "verificationMethod")
    _require(isinstance(subject, str) and isinstance(controller, str), "E_TYPE")
    _require(bool(DID.fullmatch(subject) and DID.fullmatch(controller)), "E_DID")
    _require(isinstance(methods, list), "E_TYPE")
    _require(len(methods) == 1, "E_METHOD_COUNT")
    method = _fields(methods[0], "id", "controller", "type", "publicKeyMultibase")
    _require(all(isinstance(item, str) for item in method), "E_TYPE")
    method_id, method_controller, kind, key = method
    _require(method_id == subject + "#solana", "E_METHOD_ID")
    _require(method_controller == controller, "E_CONTROLLER")
    _require(kind == "Ed25519VerificationKey2020", "E_METHOD_TYPE")
    _require(key.startswith("z"), "E_MULTIBASE")
    _require(len(key) <= MAX_KEY_CHARS, "E_KEY_LENGTH")
    data = _b58decode(key[1:])
    _require(data[:2] == b"\xed\x01", "E_KEY_PREFIX")
    _require(len(data) == 34, "E_KEY_LENGTH")
    return {"subject": subject, "controller": controller,
            "solanaAddress": _b58encode(data[2:]), "verified": False}


class TranslateTests(unittest.TestCase):
    KEY = "z6MkiTBz1ymuepAQ4HEHYSF1H8quG5GLVVQR3djdX3mDooWp"  # Ed25519 public key of the all-zero seed

    def doc(self, top=None, **method):
        entry = {"id": "did:peaq:lab#solana", "controller": "did:peaq:alice",
                 "type": "Ed25519VerificationKey2020", "publicKeyMultibase": self.KEY, **method}
        return json.dumps({"id": "did:peaq:lab", "controller": "did:peaq:alice",
                           "verificationMethod": [entry], **(top or {})})

    def test_known_vectors(self):
        self.assertEqual(translate(self.doc()), {
            "subject": "did:peaq:lab", "controller": "did:peaq:alice", "verified": False,
            "solanaAddress": "4zvwRjXUKGfvwnParsHAS3HuSVzV5cA4McphgmoCtajS"})
        zero_key = "z6MkeTG3bFFSLYVU7VqhgZxqr6YzpaGrQtFMh1uvqGy1vDnP"
        self.assertEqual(translate(self.doc(publicKeyMultibase=zero_key))["solanaAddress"], "1" * 32)

    def test_rejections(self):
        short_key = "z" + _b58encode(b"\xed\x01" + bytes(31))
        cases = [(None, "E_INPUT_TYPE"), (" " * 2049, "E_SIZE"), ("[[[[]]]]", "E_DEPTH"),
                 ("{secret", "E_JSON"), ('{"id":1,"id":2}', "E_DUPLICATE_KEY"), ("[]", "E_TYPE"),
                 (self.doc({"secret": 1}), "E_KEYS"), (self.doc(secret=1), "E_KEYS"),
                 (self.doc({"id": 7}), "E_TYPE"), (self.doc({"id": "did:peaq:Lab"}), "E_DID"),
                 (self.doc({"controller": "did:peaq:" + "a" * 33}), "E_DID"),
                 (self.doc({"verificationMethod": []}), "E_METHOD_COUNT"), (self.doc(type=None), "E_TYPE"),
                 (self.doc(id="did:peaq:lab#other"), "E_METHOD_ID"), (self.doc(type="x"), "E_METHOD_TYPE"),
                 (self.doc(controller="did:peaq:bob"), "E_CONTROLLER"),
                 (self.doc(publicKeyMultibase="f00"), "E_MULTIBASE"),
                 (self.doc(publicKeyMultibase="z0OIl"), "E_BASE58"),
                 (self.doc(publicKeyMultibase="z1" + self.KEY[1:]), "E_KEY_PREFIX"),
                 (self.doc(publicKeyMultibase=short_key), "E_KEY_LENGTH")]
        for raw, code in cases:
            with self.subTest(code=code), self.assertRaises(ValueError) as caught:
                translate(raw)
            self.assertEqual(caught.exception.args, (code,))
            self.assertIsNone(caught.exception.__context__)


if __name__ == "__main__":
    unittest.main()
