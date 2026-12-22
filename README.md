# Solana–peaq Bridge

*An Experimental Interoperability Framework using Crust*

This independent Phase A prototype reads an offline peaq-style document and returns a candidate Solana address. It always reports `verified: false`. A decoded address alone cannot establish key possession or current ownership. No RPC, transaction signing, asset transfer or cross-chain messaging is involved.

## Run locally

Use Python 3.11 or newer. The adapter uses only the standard library. Tested with Python 3.14.3.

```sh
python -I -B demo.py
python -B -m unittest bridge test_snapshot
```

The demo runs six checks and times five batches of 1,000 translations of a preloaded example. The module command runs 16 tests, including two shared with the demo. To translate a synthetic input from a POSIX shell, run `python -I -B demo.py --stdin < example.json`. Use only test data.

## Two input profiles

- `bridge.translate(raw)` accepts the deliberately narrow synthetic JSON format in `example.json`. It expects one method with the exact fragment `#solana`.
- `snapshot.resolve(state)` accepts a Python dictionary shaped like selected historical SDK fields. It compares owner and controller, filters Ed25519 methods by controller, tolerates repeated identical keys and rejects conflicting keys. No fragment is required. See `test_snapshot.py` for examples.

## Phase A findings

In a separate local comparison with the [September 2026 reference](https://gitlab.com/kevkaseeker/robopay-peaq-findings/-/tree/24c87d9bda4fd0c25896204d091aa0bc64ff188e), 18 of 22 snapshot inputs produced identical addresses or matching refusals. Four historical fixtures used placeholder owner labels. Replacing them with consistently mapped hexadecimal test addresses brought agreement to 22 of 22. These are reconstructed SDK test objects. No live chain state was queried. The historical harness and fixtures are outside this repository.

## What Crust checks

The Python adapter runs independently. `format.crust` models a structural gate over decoded fields. `handover.crust` models the decision to accept a consistent controller and an unambiguous key. In the local research environment, [Crust](https://github.com/Solizardking/Crust/tree/8d54cbc2f4c997fa12c64f4763bc33dc2ef2a259) generated Lean definitions. A separate local harness joined them with the supplied obligations and proofs. Lean 4.36.0 checked all six statements. These checks cover only the abstract rules. They do not verify the Python implementation, the SDK, or deployed programs.

## Research scope and permission

On 23 December 2026 (Berlin time), 8Bit confirmed in writing to Kevin Ehrentraut via X that he could use Crust under the [Crust Evaluation License](https://github.com/Solizardking/Crust/blob/1f26cd82cbea90116e5e2e5085d366efa83c770b/EVALUATION-LICENSE.md). Sections 2 and 4 describe the evaluation and publication terms relied on here. The private correspondence is not reproduced. This project makes no claim to a separate commercial license or permission to redistribute Crust.

This is independent research. No endorsement by Crust, Solana or peaq is implied. Crust is obtained separately under its [evaluation terms](https://github.com/Solizardking/Crust/blob/main/EVALUATION-LICENSE.md). No third-party compiler or generated code is included.
