# One Crust source, native Solana and peaq testnet code; Lean checks the rule, not bytecode

*Experimental research with Crust. The repository keeps its earlier name, solana-peaq-bridge; it does not move assets between chains.*

**Can two implementations read the same peaq-style identity record and agree on a Solana address?** This Phase A prototype gives developers and coding agents an offline example to reproduce, two Python input profiles, and six model statements they can check with Crust and Lean.

The bridge translates data only. It never contacts a blockchain, signs a transaction or moves assets. A successful result always includes `"verified": false`. Decoding a public key cannot establish who controls it or whether the record is current.

**Phase C (live check):** one Crust contract source compiled to Anchor and Solidity gives the reference results on Solana devnet and on peaq agung, including a replay-safe attestation relayed from Solana to peaq. See [phase-c/](phase-c/README.md).

**Phase D (proved rule):** Crust's cross-chain compiler (`crust omni`) proves N3's approval rule in Lean for five chain models (25/25), and every live approval from Phase C matches it. See [phase-d/](phase-d/README.md).

## Try the adapter

Clone this repository and run the commands from its root. The adapter uses only the Python standard library (Python 3.11+, tested with 3.14.3). Use synthetic data only.

```sh
python -I -B demo.py
python -B -m unittest bridge test_snapshot
```

The demo runs six checks and times five batches of 1,000 in-memory translations. The second command runs 16 tests, two shared with the demo. Together they cover **20 distinct tests**. The timing measures local parsing and conversion only.

### Reproduce one result

In a POSIX shell, run `python3 -I -B demo.py --stdin < example.json`. In PowerShell, run `Get-Content -Raw example.json | python -I -B demo.py --stdin`.

Expected JSON, formatted for readability:

```json
{
  "subject": "did:peaq:lab",
  "controller": "did:peaq:alice",
  "solanaAddress": "4zvwRjXUKGfvwnParsHAS3HuSVzV5cA4McphgmoCtajS",
  "verified": false
}
```

For a negative test, change only `lab#solana` to `lab#other` in a copy of the input. The same command should return `{"error": "E_METHOD_ID"}` and exit with status 2.

[Fixed synthetic input](https://github.com/kevkaseeker-source/solana-peaq-bridge/blob/2f0811cade753151ead571a36bf04481cc22d565/example.json) · Git blob `d3011d5543a720f9dde0c20af30b74fed9db0f9f`

## How the two profiles differ

```mermaid
flowchart LR
    A["Synthetic JSON"] --> B["Check one #solana method"]
    C["Historical SDK-style snapshot"] --> D["Match owner and controllers"]
    D --> E["Require one distinct matching key"]
    B --> F["Decode Ed25519 key"]
    E --> F
    F --> G["Candidate Solana address"]
```

| Input | Python entry point | Selection rule |
| --- | --- | --- |
| [Synthetic JSON](example.json) | [`bridge.translate(raw)`](bridge.py) | Exactly one method with the subject's `#solana` fragment and matching controller. |
| [Reconstructed SDK fields](test_snapshot.py) | [`snapshot.resolve(state)`](snapshot.py) | Owner and document controller must agree. Select Ed25519 methods controlled by that owner. Identical duplicates are allowed. Conflicting keys are rejected. No fragment is required. |

The distinction matters during a handover. If the owner changes but the document controller still names the previous owner, the snapshot resolver refuses to return an address. It cannot detect a change that occurs after the snapshot was read.

## What Crust and Lean check

The Python adapter runs independently. The [handover model](handover.crust) expresses the selection rule using three Boolean inputs:

```text
fn eligible(control: bool, found: bool, conflict: bool) -> bool {
    control && found && conflict == false
}
```

| Specification | Scope | Local Lean result |
| --- | --- | --- |
| [format.crust](format.crust) | Required flags, Ed25519 codec 237 and a 32-byte payload, including 31- and 33-byte rejection examples | 3/3 |
| [handover.crust](handover.crust) | All eight Boolean combinations, plus an acceptance example and a conflict rejection example | 3/3 |

These proofs assume the flags and decoded fields are supplied correctly. They do not prove that the Python parser computes them correctly, that the input came from peaq, or that a deployed program will pay a particular address.

### Regenerate and verify the proof receipts

Use Linux or WSL with Git, Python 3 and Lean 4.36.0 on `PATH`. The local run used Python 3.12.3 and [this Crust revision](https://github.com/Solizardking/Crust/tree/8d54cbc2f4c997fa12c64f4763bc33dc2ef2a259). Review the [evaluation terms](https://github.com/Solizardking/Crust/blob/main/EVALUATION-LICENSE.md) before obtaining Crust. The checkout requires network access. The proof steps run locally.

From this repository's root, in Bash:

```bash
(
  set -eu
  work=$(mktemp -d)
  echo "Local files in $work"
  git clone --quiet https://github.com/Solizardking/Crust.git "$work/Crust"
  git -C "$work/Crust" checkout --quiet --detach 8d54cbc2f4c997fa12c64f4763bc33dc2ef2a259
  lean --version
  for spec in format handover; do
    python3 "$work/Crust/crust" prove "$spec.crust" --out "$work/$spec.json"
    python3 "$work/Crust/crust" verify "$work/$spec.json"
  done
)
```

Each run should report three proved obligations and a successful receipt verification. The JSON receipts stay in the printed temporary directory. The synthetic JSON example exercises the Python adapter separately. It is not an input to the proofs.

## Phase A comparison

We replayed reconstructed SDK test objects from the [September 2026 reference](https://gitlab.com/kevkaseeker/robopay-peaq-findings/-/tree/24c87d9bda4fd0c25896204d091aa0bc64ff188e) through the historical resolver and the snapshot adapter.

| Inputs | Matching outcomes | Explanation |
| --- | --- | --- |
| Original fixtures | 18/22 | The new adapter rejected four placeholder owner labels accepted by the historical code. |
| Same fixtures with consistently mapped hexadecimal test addresses | 22/22 | Five matching address results and 17 matching refusals. |

The comparison counted matching refusals regardless of error wording. The historical comparison harness and data remain outside this repository. The public commands above reproduce the adapter tests and model checks only.

## Research scope and permission

On 23 December 2026 (Berlin time), 8Bit confirmed in writing to Kevin Ehrentraut via X that he could use Crust under the [Crust Evaluation License](https://github.com/Solizardking/Crust/blob/1f26cd82cbea90116e5e2e5085d366efa83c770b/EVALUATION-LICENSE.md). Sections 2 and 4 describe the evaluation and publication terms relied on here. The private correspondence is not reproduced. This project makes no claim to a separate commercial license or permission to redistribute Crust.

This is independent research. No endorsement by Crust, Solana or peaq is implied. Crust is obtained separately under its [evaluation terms](https://github.com/Solizardking/Crust/blob/main/EVALUATION-LICENSE.md). No third-party compiler is included. `phase-c/generated/` and `phase-d/omni/` contain output that a local Crust backend generated from this project's own contracts and rules, published under section 4 of the evaluation terms; parts of Crust that appear in that output remain 8Bit's.
