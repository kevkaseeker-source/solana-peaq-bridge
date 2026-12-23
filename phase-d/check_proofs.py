"""Check the omni build of approval_gate.crust.

Usage (from this folder, Crust checkout at 957d99a):
  CRUST_DIR=/path/to/Crust python -B check_proofs.py              # hashes + 512-input truth table
  CRUST_DIR=/path/to/Crust python -B check_proofs.py /path/to/lean # also re-run all 25 Lean proofs
"""
import hashlib, itertools, json, os, sys
from pathlib import Path

here = Path(__file__).resolve().parent
sys.path.insert(0, os.environ.get("CRUST_DIR", str(here.parent.parent / "crust-crosscheck")))
from compiler.ast_nodes import Module
from compiler.interp import call
from compiler.spec import check_spec, parse_spec_source

base = here / "omni"
meta = json.loads((base / "omnichain.json").read_text())
assert not meta["native_bytecode"] and not meta["network_enabled"]
assert meta["source_sha256"] == hashlib.sha256((here / "approval_gate.crust").read_bytes()).hexdigest()
VALID = (True, False, True, True, True, True, True, True, True)

for chain, files in meta["targets"].items():
    for name, digest in files.items():
        assert hashlib.sha256((base / chain / name).read_bytes()).hexdigest() == digest, (chain, name)
    src = (base / chain / "message.crust").read_text(encoding="utf-8")
    mod = Module(items=check_spec(parse_spec_source(src)).helpers)
    for args in itertools.product([False, True], repeat=9):
        assert call(mod, "eligible", *args) == (args == VALID)
    print(chain, "hashes OK, 512 gate inputs OK", flush=True)

if len(sys.argv) > 1:
    from concurrent.futures import ThreadPoolExecutor
    from chains.omni import replay_proofs as proof
    env = {"CRUST_LEAN": sys.argv[1], "PATH": os.defpath}

    def verify(chain):
        receipt = proof.prove_spec(base / chain / "message.crust", environ=env)
        rows = receipt["obligations"]
        assert "4.36.0" in receipt["checker"]["version"] and len(rows) == 5
        for row in rows:
            assert row["status"] == "proved" and row["backend"] == "lean-local", row["attempts"]
            assert set(row["axioms"]) <= proof.ALLOWED_AXIOMS
        code, detail = proof.verify_receipt(receipt, environ=env)
        assert code == 0, detail
        (base / chain / "receipt.json").write_text(json.dumps(receipt, indent=2))
        print(chain, [r["name"] for r in rows], "proved", flush=True)
        return len(rows)

    with ThreadPoolExecutor(max_workers=4) as pool:
        print(sum(pool.map(verify, meta["targets"])), "obligations proved")
