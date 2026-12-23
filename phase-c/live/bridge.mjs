// N3 bridge demo: an approval that happened on Solana devnet is relayed to peaq agung as an attestation.
//
//   node bridge.mjs <solana-program-id> <peaq-artifact.json> <peaq_n3.jsonl> <receipt.json>
//
// 1. Read deal 50 on Solana (record Deal and used[50]); continue only if it is approved there (status 2, used).
// 2. Replay peaq_n3.jsonl on a fresh peaq contract (chain_id 9990): escrow, relayed attestation accepted,
//    the same attestation again rejected (ERR_ATTESTATION_REPLAYED), an attestation still bound to
//    Solana's chain id rejected (ERR_CHAIN_MISMATCH), release to the payee. Expected results: Crust reference.
// Limit: att_signature_valid is a boolean input, not a cryptographic signature check.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import * as web3 from '@solana/web3.js';
import { spawnSync } from 'node:child_process';
import { runEvm, solId } from './live_replay.mjs';

const [programId, artifact, trace, out] = process.argv.slice(2);
const conn = new web3.Connection(process.env.SOL_RPC || 'https://api.devnet.solana.com', 'confirmed');
const program = new web3.PublicKey(programId);
const pda = (name, k) => web3.PublicKey.findProgramAddressSync([Buffer.from(name), solId(k).toBuffer()], program)[0];
const deal = await conn.getAccountInfo(pda('deals', 50));
const used = await conn.getAccountInfo(pda('used', 50));
if (!deal || !used) throw new Error('deal 50 not found on Solana: run the Solana trace first');
const source = { exists: deal.data[8] === 1, status: Number(deal.data.readBigUInt64LE(9)), used: used.data[8] === 1,
                 deal_account: pda('deals', 50).toBase58(), used_account: pda('used', 50).toBase58() };
console.log('Solana deal 50:', source);
if (!(source.exists && source.status === 2 && source.used)) throw new Error('deal 50 is not approved on Solana');
// PEAQ_MODE=deployless: run the target side as one eth_call on the live node (no AGUNG needed, nothing written).
let r;
if (process.env.PEAQ_MODE === 'deployless') {
  const tmp = out + '.target.json';
  const p = spawnSync(process.execPath, ['deployless.mjs', artifact, process.env.HARNESS, trace, tmp], { stdio: 'inherit' });
  r = JSON.parse(fs.readFileSync(tmp)); fs.unlinkSync(tmp);
  if (p.status !== 0) r.failed_steps = r.failed_steps || 1;
} else r = await runEvm(artifact, trace);
r.source = { chain: 'solana-devnet', program: programId, ...source };
r.trace = path.basename(trace);
r.trace_sha256 = crypto.createHash('sha256').update(fs.readFileSync(trace)).digest('hex');
r.limit = 'att_signature_valid is a boolean input, not a cryptographic signature check; the relay is a demo script';
fs.writeFileSync(out, JSON.stringify(r, null, 1));
console.log(`bridge: ${r.steps.length - r.failed_steps}/${r.steps.length} steps match on ${r.chain ?? 'evm-' + r.chain_id}, final state ${r.final_state_matches ? 'matches' : 'MISMATCH'}`);
process.exit(r.failed_steps === 0 && r.final_state_matches ? 0 : 1);
