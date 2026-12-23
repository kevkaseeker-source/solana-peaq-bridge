// Replay a trace on an EVM node's live runtime without gas funds: one eth_call with no `to` runs
// DeploylessHarness (deploys caller proxies + the contract under test, runs every step and the final queries)
// against the node's current state. Nothing is written on chain; this checks execution on that node's EVM.
//
//   node deployless.mjs <contract-artifact.json> <harness-artifact.json> <trace.jsonl> <receipt.json>
// Env: EVM_RPC (default peaq agung), FROM (any address; only its nonce matters for the CREATE addresses).
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { createPublicClient, http, keccak256, toBytes, pad, concatHex, encodeAbiParameters, getContractAddress } from 'viem';
import { readTrace, evmAcct } from './live_replay.mjs';

const [artFile, harnessFile, traceFile, out] = process.argv.slice(2);
const rpc = process.env.EVM_RPC || 'https://peaq-agung.api.onfinality.io/public';
const pub = createPublicClient({ transport: http(rpc) });
const from = process.env.FROM || '0xcdB259E702d90EeB02458cd98Bb33E5B01369993';
const t = readTrace(traceFile);
const nonce = await pub.getTransactionCount({ address: from });
const harness = getContractAddress({ from, nonce: BigInt(nonce) });
const proxies = [null, 1, 2, 3, 4, 5].map((n) => (n ? getContractAddress({ from: harness, nonce: BigInt(n) }) : null));
const target = getContractAddress({ from: harness, nonce: 6n });

// Ids: callers 1..5 are the proxies; any other id k is the address derived from k (as in live_replay.mjs).
const addrOf = (k) => (k >= 1 && k <= 5 ? proxies[k] : evmAcct(k).address);
const idWord = (k) => (Number(k) === 0 ? pad('0x00', { size: 32 }) : pad(addrOf(Number(k)).toLowerCase(), { size: 32 }));
const SOLT = { id: 'bytes32', u64: 'uint64', bool: 'bool' };
const word = (ty, v) => (ty === 'id' ? idWord(v) : pad(`0x${BigInt(v).toString(16)}`, { size: 32 }));
const sel = (sig) => keccak256(toBytes(sig)).slice(0, 10);
const calldata = (name, args) => concatHex([sel(`${name}(${args.map(([ty]) => SOLT[ty]).join(',')})`), ...args.map(([ty, v]) => word(ty, v))]);

const art = JSON.parse(fs.readFileSync(artFile));
const code = concatHex([art.bytecode.object, ...t.init.map(([ty, v]) => word(ty, v))]);
const who = t.steps.map((s) => s.C);
const calls = t.steps.map((s) => calldata(s.a, s.args));
const queries = [], checks = [];
for (const [name, typ, want] of t.final.Q) { queries.push(sel(`${name}()`)); checks.push({ what: `state.${name}`, fields: [[typ, want]] }); }
for (const [name, k, fields] of t.final.maps) { queries.push(concatHex([sel(`${name}(bytes32)`), idWord(k)])); checks.push({ what: `${name}[${k}]`, fields }); }

const h = JSON.parse(fs.readFileSync(harnessFile));
const initcode = concatHex([h.bytecode.object, encodeAbiParameters(
  [{ type: 'bytes' }, { type: 'uint8[]' }, { type: 'bytes[]' }, { type: 'bytes[]' }], [code, who, calls, queries])]);
const block = await pub.getBlockNumber();
const chainId = await pub.getChainId();
const res = await pub.request({ method: 'eth_call', params: [{ from, data: initcode, gas: '0x1c9c380' }, `0x${block.toString(16)}`] });
const b = Buffer.from(res.slice(2), 'hex');
let o = 1;
const receipt = { rpc, chain_id: chainId, block: Number(block), method: 'deployless eth_call (no transaction, no state written)',
  initcode_bytes: (initcode.length - 2) / 2, steps: [], queries: [] };
let fails = 0;
const errName = (s4) => t.errors.find((x) => sel(`${x}()`) === s4) ?? s4;
for (const [i, s] of t.steps.entries()) {
  const ok = b[o] === 1; const s4 = '0x' + b.subarray(o + 1, o + 5).toString('hex'); o += 5;
  const got = ok ? 'ok' : errName(s4); const want = s.e ?? 'ok'; const pass = got === want;
  if (!pass) fails++;
  receipt.steps.push({ i, caller: s.C, action: s.a, note: s.note, want, got, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${i} ${s.a} want=${want} got=${got}`);
}
let stateOk = true;
for (const c of checks) {
  const len = b.readUInt32BE(o); const r = b.subarray(o + 4, o + 4 + len); o += 4 + len;
  const okf = c.fields.every(([typ, want], j) => {
    if (want === null || want === undefined) return true;
    const w = '0x' + r.subarray(32 * j, 32 * j + 32).toString('hex');
    return typ === 'id' ? w === idWord(want).toLowerCase() : BigInt(w) === BigInt(want);
  });
  if (!okf) { stateOk = false; console.log('state mismatch', c.what); }
  receipt.queries.push({ what: c.what, pass: okf });
}
receipt.failed_steps = fails; receipt.final_state_matches = stateOk;
receipt.trace = path.basename(traceFile);
receipt.trace_sha256 = crypto.createHash('sha256').update(fs.readFileSync(traceFile)).digest('hex');
fs.writeFileSync(out, JSON.stringify(receipt, null, 1));
console.log(`${rpc} chain ${chainId} block ${block}: ${t.steps.length - fails}/${t.steps.length} steps match, final state ${stateOk ? 'matches' : 'MISMATCH'}`);
process.exit(fails === 0 && stateOk ? 0 : 1);
