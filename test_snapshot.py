import copy
import unittest

import bridge
from snapshot import resolve

# Synthetic values only.
ADDRESS = "0x" + "ab" * 20
OTHER = "0x" + "cd" * 20
KEY_A = bytes(range(1, 33))
KEY_B = bytes(range(33, 65))


def multibase(key, prefix=b"\xed\x01"):
    return "z" + bridge._b58encode(prefix + key)


def method(key=KEY_A, **changes):
    entry = {
        "id": "arbitrary-id",
        "method_type": "Ed25519VerificationKey2020",
        "controller": ADDRESS,
        "public_key_multibase": multibase(key),
    }
    entry.update(changes)
    return entry


def snapshot(*methods, **changes):
    value = {
        "owner": ADDRESS,
        "controller": ADDRESS,
        "did_document": {"verification_methods": list(methods)},
    }
    value.update(changes)
    return value


class ResolveTests(unittest.TestCase):
    def assert_resolves(self, value, key=KEY_A):
        self.assertEqual(
            resolve(value),
            {"solanaAddress": bridge._b58encode(key), "verified": False},
        )

    def assert_rejected(self, value, pattern=""):
        with self.assertRaisesRegex(ValueError, pattern):
            resolve(value)

    def test_single_key_without_mutation(self):
        value = snapshot(method())
        before = copy.deepcopy(value)
        self.assert_resolves(value)
        self.assertEqual(value, before)

    def test_key_with_leading_zero_bytes(self):
        key = b"\x00\x00" + KEY_A[2:]
        self.assert_resolves(snapshot(method(key)), key)

    def test_id_is_not_consulted(self):
        without_id = method()
        del without_id["id"]
        for entry in (without_id, method(id="did:peaq:x#anything"), method(id=7)):
            with self.subTest(entry=entry):
                self.assert_resolves(snapshot(entry))

    def test_identical_duplicates(self):
        self.assert_resolves(snapshot(method(), method(id="second")))

    def test_conflicting_keys(self):
        for pair in ((KEY_A, KEY_B), (KEY_B, KEY_A)):
            with self.subTest(pair=pair):
                self.assert_rejected(
                    snapshot(*(method(key) for key in pair)), "conflicting"
                )

    def test_controller_ignores_case(self):
        upper = "0x" + "AB" * 20
        for controller in (ADDRESS, upper):
            with self.subTest(controller=controller):
                self.assert_resolves(
                    snapshot(method(controller=controller), owner=upper)
                )

    def test_did_prefixed_controller_is_ignored(self):
        for address in (ADDRESS, "0x" + "AB" * 20):
            prefixed = method(KEY_B, controller="did:peaq:" + address)
            with self.subTest(address=address):
                self.assert_rejected(snapshot(prefixed), "no matching")
                self.assert_resolves(snapshot(prefixed, method()))
                self.assert_resolves(snapshot(method(), prefixed))

    def test_transfer(self):
        self.assert_rejected(snapshot(method(), owner=OTHER), "differ")
        # Both roles moved, but the document still names the old controller.
        self.assert_rejected(
            snapshot(method(), owner=OTHER, controller=OTHER), "no matching"
        )

    def test_unrelated_methods_are_ignored(self):
        unrelated = (
            method(KEY_B, method_type="EcdsaSecp256k1RecoveryMethod2020"),
            method(KEY_B, controller=OTHER),
            method(controller=OTHER, public_key_multibase="malformed"),
            method(method_type="Other", public_key_multibase=None),
        )
        self.assert_resolves(snapshot(*unrelated, method()))
        self.assert_rejected(snapshot(*unrelated), "no matching")

    def test_missing(self):
        self.assert_rejected(snapshot(), "no matching")
        self.assert_rejected(snapshot(method(), did_document={}))
        for field in ("owner", "controller", "did_document"):
            value = snapshot(method())
            del value[field]
            with self.subTest(field=field):
                self.assert_rejected(value, field)
        entry = method()
        del entry["public_key_multibase"]
        self.assert_rejected(snapshot(entry), "public_key_multibase")

    def test_invalid_addresses(self):
        bad = (
            None, 1, b"0x", "", "ab" * 20, "0X" + "ab" * 20, ADDRESS[:-1],
            ADDRESS + "a", ADDRESS + "\n", "0x" + "zz" * 20, "0x" + "00" * 20,
        )
        for address in bad:
            for field in ("owner", "controller"):
                with self.subTest(field=field, address=address):
                    self.assert_rejected(
                        snapshot(method(), **{field: address}), field
                    )

    def test_type_errors(self):
        values = [None, [], "snapshot", 1]
        values += [snapshot(did_document=bad) for bad in (None, [], "x")]
        values += [
            snapshot(did_document={"verification_methods": bad})
            for bad in (None, {}, "x", (method(),))
        ]
        values += [snapshot(method(), bad) for bad in (None, "x", [])]
        values += [snapshot(method(), method(controller=bad)) for bad in (None, 1)]
        for value in values:
            with self.subTest(value=value):
                self.assert_rejected(value)

    def test_malformed_keys(self):
        good = multibase(KEY_A)
        bad = (
            None, 1, good.encode(), "", "z", good[1:], "m" + good[1:],
            good[:-1] + "0", good + " ", "z" + "1" * 1000,
            multibase(KEY_A[:-1]), multibase(KEY_A + b"\x01"),
        )
        for key in bad:
            with self.subTest(key=key):
                self.assert_rejected(snapshot(method(public_key_multibase=key)))
                # A valid sibling must not mask a malformed matching key.
                self.assert_rejected(
                    snapshot(method(), method(public_key_multibase=key))
                )

    def test_wrong_prefix(self):
        for prefix in (b"\xec\x01", b"\xed\x02", b"\x01\xed"):
            with self.subTest(prefix=prefix):
                self.assert_rejected(
                    snapshot(method(public_key_multibase=multibase(KEY_A, prefix))),
                    "not an Ed25519 key",
                )


if __name__ == "__main__":
    unittest.main()
