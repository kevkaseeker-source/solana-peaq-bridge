"""Check that every live `approve` result from Phase C matches the proved gate.

The nine gate inputs are recomputed from each trace (deal state, clock, arbiter,
signature flag, deal/chain/contract binding). Each recorded outcome on Solana
devnet and peaq agung must equal `eligible(...)` from the omni build.
Usage: CRUST_DIR=/path/to/Crust python -B compare_live.py
"""
import hashlib, json, os, sys
from collections import Counter
from pathlib import Path

here = Path(__file__).resolve().parent
sys.path.insert(0, os.environ.get("CRUST_DIR", str(here.parent.parent / "crust-crosscheck")))
from compiler.ast_nodes import Module
from compiler.interp import call
from compiler.spec import check_spec, parse_spec_source

live = here.parent / "phase-c" / "live"
RUNS = [("sol_n3_devnet", "solana"), ("n3_agung", "ethereum"), ("bridge", "ethereum")]

for label, model in RUNS:
    src = (here / "omni" / model / "message.crust").read_text(encoding="utf-8")
    mod = Module(items=check_spec(parse_spec_source(src)).helpers)
    receipt = json.loads((live / "receipts" / f"{label}_receipt.json").read_bytes())
    raw = (live / "traces" / receipt["trace"]).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == receipt["trace_sha256"]
    init, *actions, _query = map(json.loads, raw.splitlines())
    arbiter, chain, contract = [x[1] for x in init["D"]]
    opened, used, deadline = set(), set(), {}
    now, counts = 0, Counter()
    for action, step in zip(actions, receipt["steps"], strict=True):
        a, ok = action["a"], step["got"] == "ok"
        assert a == step["action"]
        args = [x[1] for x in action["args"]]
        if a == "approve":
            i, j, c, k, signer, sig = args
            flags = (i in deadline, i in used, i in opened, now <= deadline.get(i, 0),
                     signer == arbiter, bool(sig), i == j, c == chain, k == contract)
            assert call(mod, "eligible", *flags) == ok, (label, step["i"])
            counts[step["got"]] += 1
            if ok:
                used.add(i)
                opened.discard(i)
        elif ok and a == "open_deal":
            opened.add(args[0])
            deadline[args[0]] = args[3]
        elif ok and a in ("release", "reclaim"):
            opened.discard(args[0])
        elif ok and a == "advance_time":
            now += args[0]
    print(f"{label}: chain {chain}, {sum(counts.values())} approve steps match the proved gate {dict(counts)}")
