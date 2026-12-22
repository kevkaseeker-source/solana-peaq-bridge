"""Offline synthetic profile. Run without options for tests, demo and timing."""
import argparse
import json
from pathlib import Path
import statistics
import sys
import timeit
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import bridge


class BoundaryTests(unittest.TestCase):
    def test_sizes_and_codec(self):
        for prefix, size in [(237, 33), (236, 32), (237, 31)]:
            doc = json.loads(EXAMPLE)
            key = bytes([prefix, 1]) + bytes(size)
            doc["verificationMethod"][0]["publicKeyMultibase"] = "z" + bridge._b58encode(key)
            with self.assertRaises(bridge.TranslateError):
                bridge.translate(json.dumps(doc))

    def test_nested_duplicate(self):
        with self.assertRaisesRegex(bridge.TranslateError, "E_DUPLICATE_KEY"):
            bridge.translate(EXAMPLE.replace('"type":', '"type":"x","type":'))

    def test_ambiguous(self):
        doc = json.loads(EXAMPLE)
        doc["verificationMethod"] *= 2
        with self.assertRaisesRegex(bridge.TranslateError, "E_METHOD_COUNT"):
            bridge.translate(json.dumps(doc))

    def test_foreign_fragment(self):
        with self.assertRaisesRegex(bridge.TranslateError, "E_METHOD_ID"):
            bridge.translate(EXAMPLE.replace("lab#solana", "other#solana"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stdin", action="store_true", help="Translate one synthetic JSON object")
    args = parser.parse_args()
    if args.stdin:
        try:
            print(json.dumps(bridge.translate(sys.stdin.buffer.read(8193).decode("utf-8"))))
        except (bridge.TranslateError, UnicodeDecodeError) as error:
            print(json.dumps({"error": "E_UTF8" if isinstance(error, UnicodeDecodeError) else str(error)}))
            sys.exit(2)
    else:
        EXAMPLE = (HERE / "example.json").read_text(encoding="utf-8")
        tests = unittest.TestSuite(unittest.defaultTestLoader.loadTestsFromTestCase(cls)
                                   for cls in (bridge.TranslateTests, BoundaryTests))
        if not unittest.TextTestRunner().run(tests).wasSuccessful():
            sys.exit(1)
        times = timeit.repeat(lambda: bridge.translate(EXAMPLE), number=1000, repeat=5)
        print(json.dumps({"profile": "synthetic-v1", "result": bridge.translate(EXAMPLE),
                          "median_us_per_translation_5x1000": round(statistics.median(times)*1000, 2)}, indent=2))
