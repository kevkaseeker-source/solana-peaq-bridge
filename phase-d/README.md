# Phase D: proved approval rule, checked against the live runs

**Does the code that ran live in Phase C follow a rule that is proved correct?** For the approval step of N3 it does. Crust's cross-chain compiler (`crust omni`) turns one rule into five Lean models. Lean proves the safety statements in all five. Every live `approve` result from Phase C matches the proved rule.

| Check | Result |
| --- | --- |
| Lean proofs (Lean 4.36.0, 5 chain models × 5 statements) | 25/25 proved, only standard axioms |
| Truth table of the rule in each model | 512/512 inputs × 5 models |
| Live `approve` results on Solana devnet | 11/11 match the proved rule |
| Live `approve` results on peaq agung (`eth_call`) | 10/10 match |
| Bridge demo approvals on peaq agung | 3/3 match (accepted once, replay and wrong chain rejected) |

Negative control: if `replay_denied` in the Ethereum model is changed to claim that a used attestation is accepted, Lean rejects exactly that statement and proves the other four.

## What is proved

`approval_gate.crust` writes N3's `approve` rule as a function of nine yes/no inputs: the deal exists, is not used, is open, the deadline has not passed, the signer is the arbiter, the signature flag is set, and deal id, chain id and contract id match. `crust omni` (Crust commit `957d99a`) compiles it to Lean models for Solana, Ethereum, Bitcoin, Zcash and Cardano. peaq is EVM-compatible, so the Ethereum model is the relevant one for peaq. `omni/` holds the generated files, their hashes (`omnichain.json`) and the Lean receipts.

The five statements, in each model:

- `exact_gate`: the rule accepts only if all nine conditions hold.
- `replay_denied`: a used attestation is always rejected.
- `wrong_destination_denied`: an attestation bound to another chain is always rejected.
- `wrong_contract_denied`: an attestation bound to another contract is always rejected.
- `valid_accepted`: a fully valid attestation is accepted.

## How the live runs were compared

`compare_live.py` replays the Phase C traces and receipts. Before each `approve` step it recomputes the nine inputs from the trace: which deals exist, are open or used, the model clock, the arbiter and the ids bound in the attestation. It then checks that the outcome recorded live (accepted, or the error code) equals the proved rule. The trace hashes are checked against the receipts first.

## Reproduce

Needs a Crust checkout at commit `957d99a` and, for the proofs, Lean 4.36.0 (`elan toolchain install leanprover/lean4:v4.36.0`).

```sh
cd phase-d
export CRUST_DIR=/path/to/Crust
python -B check_proofs.py                       # hashes + truth table
python -B check_proofs.py "$(elan which lean)"  # also re-runs the 25 Lean proofs (about 5 minutes)
python -B compare_live.py                       # live results vs. the proved rule
```

To rebuild `omni/` from the source: `python -m crustcli omni phase-d/approval_gate.crust --out-dir <dir>`. The output is byte-identical to `omni/`.

## Limits

- The proofs are about a model with yes/no inputs. They do not prove that the generated Anchor or Solidity code computes those inputs correctly. That link is shown by tests (Phase C and the 3,000-trace differential test), not by proof.
- `compare_live.py` is a third implementation of the input logic, written in Python. It agrees with both chains on every live step, but it is not itself proved.
- The live traces exercise the cross-chain branches only a few times: replay once each on Solana, peaq and in the bridge demo, wrong chain once, wrong deal id once, wrong contract never. The proofs cover every combination; the live data does not.
- The Lean models are "model-level" as Crust labels them: evidence about the model, not about deployed bytecode. The message is still relayed by a script, not by a verified cross-chain transport.

`omni/` is output that Crust generated from this project's own rule, published under section 4 of Crust's evaluation terms. Parts of Crust that appear in that output remain 8Bit's.
