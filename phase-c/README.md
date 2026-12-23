# Phase C: one Crust contract, two chains, live check

**Does one Crust contract source behave the same as an Anchor program on Solana and as a Solidity contract on peaq, on the real networks?** For three small contracts it does: every step of the test traces gives the result that Crust's reference interpreter predicts, on Solana devnet and on peaq's agung testnet.

| Contract | Solana devnet (real transactions) | peaq agung (live node, `eth_call`) |
| --- | --- | --- |
| N3 replay-safe attestation | 87/87 steps, final state matches | 84/84 steps, final state matches |
| N1 timed escrow with arbiter | not deployed | 83/83 steps, final state matches |
| N2 role-consistency gate | not deployed | 83/83 steps, final state matches |
| Bridge demo (Solana → peaq) | source approval read from devnet | 7/7 steps: accepted once, replay rejected, wrong chain id rejected, payee released |

A negative control fails as it should: if one expected result in the N3 trace is flipped, the agung replay reports exactly that step (83/84).

## What was tested

- `contracts/` holds three synthetic contracts: N1, N2 and N3. N3 is N1 plus an attestation that binds deal id, chain id and contract id and can be used once.
- `generated/` holds what a local Crust backend (`--target solidity`, `--target anchor`) produced from them at Crust commit `c681f11` on branch `local/phase-c-backends`. That backend is an unpublished change to Kevin's evaluation copy. It is not part of this repository. For a deployment the Anchor build replaces the placeholder `declare_id!` with the program id. That is the only difference to the generated file.
- `live/traces/` holds the traces. The expected result of every step and the final state come from Crust's reference interpreter for the contract layer. The random steps use the same generator as the local differential test (3 × 1,000 traces on Foundry and LiteSVM).

## How each chain was checked

**Solana devnet.** N3 program [`FiKsUTdSaQnkEodkdE54VnMcy3i226jQxZYHBCBJhJHH`](https://explorer.solana.com/address/FiKsUTdSaQnkEodkdE54VnMcy3i226jQxZYHBCBJhJHH?cluster=devnet). Every step is a real transaction, including the steps that are expected to fail. `receipts/sol_n3_devnet_receipt.json` lists each step with its signature, for example the bridge source approval [`5pcmPax1…`](https://explorer.solana.com/tx/5pcmPax1WHEPcRn9M2rFKz7eswhqqxajG8ToY3yhStNRh5Jr5Qk9BgFJgi5dXZtCyPx6qQSMJwWSvqXj1moFBxvP?cluster=devnet). Since SIMD-0500, devnet accepts only sBPFv3 programs. The program was therefore built with `cargo-build-sbf` 4.4.0 (platform-tools v1.57, `--arch v3`) and `anchor-lang` 0.32.2, the patch release for sBPFv3 (`generated/anchor/attest_n3.Cargo.toml`). The local differential test also passes on that build (1,000 traces in LiteSVM). `live/deploy_v3.mjs` deploys it over RPC, because solana-cli 3.0 cannot parse sBPFv3 files.

**peaq agung.** The faucet form on docs.peaq.xyz returned "failed to fetch" on 23 December 2026. No AGUNG could be obtained. `live/deployless.mjs` therefore sends one `eth_call` without a `to` address to the public agung node (chain id 9990). The harness `DeploylessHarness.sol` deploys five caller proxies and the generated contract inside that call. It runs every step, reads the final state and returns the results. The live agung runtime executes everything. Nothing is written on chain and there is no transaction hash. The receipts record the block number each check ran against. `live/live_replay.mjs evm` runs the same traces as real transactions once a funded wallet is available.

**Bridge demo.** `live/bridge.mjs` reads deal 50 from Solana devnet and continues only if it is approved there. It then replays the target side on agung. A payer escrows deal 50. The relay submits the approval as an attestation bound to peaq (chain id 9990), which is accepted. The same attestation sent again fails with `ERR_ATTESTATION_REPLAYED`. An attestation still bound to Solana's chain id fails with `ERR_CHAIN_MISMATCH`. The payee is then released.

## Limits

- The signature check is a boolean input (`att_signature_valid`), not cryptography. The relay is a demo script, not a bridge protocol. No messages cross chains by themselves, and no real value is held.
- The agung result is execution on the live node, not an included transaction.
- The traces show that the tested cases agree. They do not prove that the two targets are equivalent in general.
- The contracts are unaudited test code. Do not use them with real value.

## Reproduce

Needs Node 20+. For agung you also need Foundry (solc 0.8.39). Run from `live/`:

    npm install
    mkdir -p src && cp ../generated/solidity/*.sol DeploylessHarness.sol src/ && forge build
    node deployless.mjs out/attest_n3.sol/AttestN3.json out/DeploylessHarness.sol/DeploylessHarness.json traces/n3_live.jsonl n3.json
    node deployless.mjs out/escrow_n1.sol/EscrowN1.json out/DeploylessHarness.sol/DeploylessHarness.json traces/n1_live.jsonl n1.json
    node deployless.mjs out/gate_n2.sol/GateN2.json out/DeploylessHarness.sol/DeploylessHarness.json traces/n2_live.jsonl n2.json
    PEAQ_MODE=deployless HARNESS=out/DeploylessHarness.sol/DeploylessHarness.json \
      node bridge.mjs FiKsUTdSaQnkEodkdE54VnMcy3i226jQxZYHBCBJhJHH out/attest_n3.sol/AttestN3.json traces/peaq_n3.jsonl bridge.json

The agung commands and the bridge read need no wallet. The Solana replay (`node live_replay.mjs sol <program-id> traces/sol_n3.jsonl out.json`) needs a fresh deployment, because the program initializes its state once. Deployer keys go in `WALLET_DIR` (default `.wallets/`, ignored by git). Caller keys are derived from public seeds on purpose: use them only with worthless test tokens.
