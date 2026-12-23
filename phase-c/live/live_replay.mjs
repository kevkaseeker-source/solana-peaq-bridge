// Replay one account-based trace (gen_live.py / difftrace *.svm.jsonl, a single trace) on a live test chain
// and compare every step and the final state with the Crust reference interpreter's expectations.
//
//   node live_replay.mjs sol <program.so-id> <trace.jsonl> <receipt.json>     Solana devnet (program already deployed)
//   node live_replay.mjs evm <artifact.json> <trace.jsonl> <receipt.json>     EVM testnet (deploys a fresh contract)
//
// Env: WALLET_DIR (deployer keys, never printed), SOL_RPC, EVM_RPC, EVM_CHAIN_ID.
// Id mapping (same on both chains, deterministic, test-only): id 0 = zero; id k = key derived from k.
//   Solana: ed25519 seed [7;32] with k (u64 LE) in the first 8 bytes (as in harness/litesvm).
//   EVM:    private key keccak256("crust-live-caller:" + k); an id is bytes32(uint256(uint160(address))).
// These caller keys are public by construction: use only with worthless test tokens.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import * as web3 from '@solana/web3.js';
import { createPublicClient, createWalletClient, http, keccak256, toBytes, toHex, pad, parseEther,
         concatHex, encodeAbiParameters, defineChain } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const WALLET_DIR = process.env.WALLET_DIR || '.wallets';
const ADMIN_FUND_SOL = 0.05;
const ADMIN_FUND_EVM = '0.02';

export function readTrace(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l, (k, v, ctx) => (typeof v === 'number' && !Number.isSafeInteger(v) ? BigInt(ctx.source) : v)));
  const head = lines[0];
  if (!head.D) throw new Error('trace must start with D');
  const steps = lines.slice(1).filter((x) => !x.Q);
  const finals = lines.slice(1).filter((x) => x.Q);
  return { init: head.D, errors: head.errors, steps, final: finals[finals.length - 1] };
}

// ---------------- Solana ----------------
const SYS = web3.SystemProgram.programId;
const LOADER = new web3.PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const solKeys = new Map();
export function solKp(k) {
  if (!solKeys.has(k)) {
    const seed = Buffer.alloc(32, 7);
    seed.writeBigUInt64LE(BigInt(k), 0);
    solKeys.set(k, web3.Keypair.fromSeed(seed));
  }
  return solKeys.get(k);
}
export const solId = (k) => (k === 0 ? new web3.PublicKey(Buffer.alloc(32)) : solKp(k).publicKey);
const disc = (name) => crypto.createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);

function solEncode(typ, v) {
  if (typ === 'id') return solId(v).toBuffer();
  if (typ === 'u64') { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; }
  if (typ === 'bool') return Buffer.from([v ? 1 : 0]);
  throw new Error('type ' + typ);
}
function solDecode(typ, data, off) {
  if (typ === 'id') return [Buffer.from(data.subarray(off, off + 32)), off + 32];
  if (typ === 'u64') return [data.readBigUInt64LE(off), off + 8];
  if (typ === 'bool') return [data[off], off + 1];
  throw new Error('type ' + typ);
}
function solSame(typ, got, want) {
  if (want === null || want === undefined) return true;
  if (typ === 'id') return got.equals(solId(want).toBuffer());
  return BigInt(got) === BigInt(want);
}

async function retry429(fn) {
  for (let a = 0; ; a++) { try { return await fn(); } catch (e) { if (a >= 15 || !String(e).includes('429')) throw e; await new Promise((r) => setTimeout(r, 3000 * (a + 1))); } }
}
async function solSend(conn, ixs, signers) {
  const tx = new web3.Transaction().add(...ixs);
  const { blockhash } = await retry429(() => conn.getLatestBlockhash('confirmed'));
  tx.recentBlockhash = blockhash;
  tx.feePayer = signers[0].publicKey;
  tx.sign(...signers);
  const sig = await retry429(() => conn.sendRawTransaction(tx.serialize(), { skipPreflight: true }));
  for (let k = 0; k < 60; k++) {
    await new Promise((r) => setTimeout(r, 800));
    const v = (await retry429(() => conn.getSignatureStatuses([sig]))).value[0];
    if (v && (v.confirmationStatus === 'confirmed' || v.confirmationStatus === 'finalized')) return { sig, err: v.err };
  }
  throw new Error('not confirmed ' + sig);
}

export async function runSol(programIdStr, traceFile) {
  const t = readTrace(traceFile);
  const conn = new web3.Connection(process.env.SOL_RPC || 'https://api.devnet.solana.com', 'confirmed');
  const admin = web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(WALLET_DIR, 'sol-deployer.json')))));
  const program = new web3.PublicKey(programIdStr);
  const [state] = web3.PublicKey.findProgramAddressSync([Buffer.from('state')], program);
  const [pdata] = web3.PublicKey.findProgramAddressSync([program.toBuffer()], LOADER);
  const receipt = { chain: 'solana-devnet', program: program.toBase58(), state: state.toBase58(), steps: [] };

  // Fund the trace callers (ids 1..5) from the deployer.
  const callers = [...new Set(t.steps.map((s) => s.C))];
  const fund = [];
  for (const c of callers) {
    const bal = await conn.getBalance(solKp(c).publicKey);
    if (bal < 0.02 * web3.LAMPORTS_PER_SOL)
      fund.push(web3.SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: solKp(c).publicKey, lamports: ADMIN_FUND_SOL * web3.LAMPORTS_PER_SOL }));
  }
  if (fund.length) { const r = await solSend(conn, fund, [admin]); if (r.err) throw new Error('funding failed ' + JSON.stringify(r.err)); receipt.funding = r.sig; }

  if (await conn.getAccountInfo(state)) throw new Error('state already initialized: this program instance was used before');
  const data = Buffer.concat([disc('initialize'), ...t.init.map(([ty, v]) => solEncode(ty, v))]);
  const init = await solSend(conn, [new web3.TransactionInstruction({ programId: program, data, keys: [
    { pubkey: admin.publicKey, isSigner: true, isWritable: true }, { pubkey: state, isSigner: false, isWritable: true },
    { pubkey: program, isSigner: false, isWritable: false }, { pubkey: pdata, isSigner: false, isWritable: false },
    { pubkey: SYS, isSigner: false, isWritable: false }] })], [admin]);
  if (init.err) throw new Error('initialize failed ' + JSON.stringify(init.err));
  receipt.initialize = init.sig;

  let fails = 0;
  for (const [i, s] of t.steps.entries()) {
    const kp = solKp(s.C);
    const parts = [disc(s.a), ...s.args.map(([ty, v]) => solEncode(ty, v))];
    const keys = [{ pubkey: kp.publicKey, isSigner: true, isWritable: true }, { pubkey: state, isSigner: false, isWritable: true }];
    for (const [name, k] of s.hints) {
      parts.push(solEncode('id', k));
      const [pda] = web3.PublicKey.findProgramAddressSync([Buffer.from(name), solId(k).toBuffer()], program);
      keys.push({ pubkey: pda, isSigner: false, isWritable: true });
    }
    keys.push({ pubkey: SYS, isSigner: false, isWritable: false });
    const r = await solSend(conn, [new web3.TransactionInstruction({ programId: program, keys, data: Buffer.concat(parts) })], [kp]);
    const code = r.err?.InstructionError?.[1]?.Custom;
    const got = r.err === null ? 'ok' : code !== undefined && code >= 6000 ? t.errors[code - 6000] : JSON.stringify(r.err);
    const want = s.e ?? 'ok';
    const pass = got === want;
    if (!pass) fails++;
    receipt.steps.push({ i, caller: s.C, action: s.a, want, got, pass, tx: r.sig });
    console.log(`${pass ? 'PASS' : 'FAIL'} ${i} ${s.a} want=${want} got=${got}`);
  }

  // Final state: state account and every listed map entry.
  const st = await conn.getAccountInfo(state);
  let off = 8, stateOk = true;
  for (const [name, typ, want] of t.final.Q) { let g; [g, off] = solDecode(typ, st.data, off); if (!solSame(typ, g, want)) { stateOk = false; console.log('state mismatch', name); } }
  for (const [name, k, fields] of t.final.maps) {
    const [pda] = web3.PublicKey.findProgramAddressSync([Buffer.from(name), solId(k).toBuffer()], program);
    const acc = await conn.getAccountInfo(pda);
    if (!acc || acc.data.length === 0) { if (fields.some(([, v]) => Number(v) !== 0)) { stateOk = false; console.log('missing', name, k); } continue; }
    let o = 8;
    for (const [typ, want] of fields) { let g; [g, o] = solDecode(typ, acc.data, o); if (!solSame(typ, g, want)) { stateOk = false; console.log('map mismatch', name, k); } }
  }
  receipt.final_state_matches = stateOk;
  receipt.failed_steps = fails;
  return receipt;
}

// ---------------- EVM ----------------
const evmKeys = new Map();
export function evmAcct(k) {
  if (!evmKeys.has(k)) evmKeys.set(k, privateKeyToAccount(keccak256(toBytes(`crust-live-caller:${k}`))));
  return evmKeys.get(k);
}
export const evmId = (k) => (k === 0 ? pad('0x00', { size: 32 }) : pad(evmAcct(k).address.toLowerCase(), { size: 32 }));
const SOLT = { id: 'bytes32', u64: 'uint64', bool: 'bool' };
const evmVal = (ty, v) => (ty === 'id' ? evmId(v) : ty === 'bool' ? Boolean(v) : BigInt(v));
const selector = (sig) => keccak256(toBytes(sig)).slice(0, 10);
function evmCalldata(name, args) {
  return concatHex([selector(`${name}(${args.map(([ty]) => SOLT[ty]).join(',')})`),
    encodeAbiParameters(args.map(([ty]) => ({ type: SOLT[ty] })), args.map(([ty, v]) => evmVal(ty, v)))]);
}
function evmWordSame(typ, word, want) {
  if (want === null || want === undefined) return true;
  if (typ === 'id') return word.toLowerCase() === evmId(want).toLowerCase();
  return BigInt(word) === BigInt(want);
}

export function evmClients() {
  const chain = defineChain({ id: Number(process.env.EVM_CHAIN_ID || 9990), name: 'evm-testnet',
    nativeCurrency: { name: 'AGUNG', symbol: 'AGUNG', decimals: 18 },
    rpcUrls: { default: { http: [process.env.EVM_RPC || 'https://peaq-agung.api.onfinality.io/public'] } } });
  const pub = createPublicClient({ chain, transport: http() });
  const wallet = (account) => createWalletClient({ chain, transport: http(), account });
  const dep = JSON.parse(fs.readFileSync(path.join(WALLET_DIR, 'evm-deployer.json'))).data;
  const w = Array.isArray(dep) ? dep[0] : dep.wallets ? dep.wallets[0] : dep;
  return { chain, pub, wallet, deployer: privateKeyToAccount(w.private_key) };
}

// eth_call first (exact revert data), then the real transaction (fixed gas so failing steps land on chain too).
export async function evmStep(pub, wallet, to, caller, data, errors) {
  let got = 'ok';
  try { await pub.request({ method: 'eth_call', params: [{ from: caller.address, to, data }, 'latest'] }); }
  catch (e) {
    const rd = e?.cause?.data ?? e?.data ?? e?.details;
    const hex = typeof rd === 'string' ? (rd.match(/0x[0-9a-fA-F]{8,}/)?.[0] ?? rd) : rd?.data;
    got = errors.find((x) => selector(`${x}()`) === String(hex).slice(0, 10).toLowerCase()) ?? `revert ${String(hex).slice(0, 10)}`;
  }
  const hash = await wallet(caller).sendTransaction({ to, data, gas: 400000n });
  const rc = await pub.waitForTransactionReceipt({ hash });
  return { got, hash, status: rc.status };
}

export async function evmFund(pub, wallet, deployer, ks) {
  const out = [];
  for (const k of ks) {
    const a = evmAcct(k).address;
    if ((await pub.getBalance({ address: a })) < parseEther('0.005')) {
      const h = await wallet(deployer).sendTransaction({ to: a, value: parseEther(ADMIN_FUND_EVM) });
      await pub.waitForTransactionReceipt({ hash: h });
      out.push(h);
    }
  }
  return out;
}

export async function evmDeploy(pub, wallet, deployer, artifactFile, init) {
  const art = JSON.parse(fs.readFileSync(artifactFile));
  const args = encodeAbiParameters(init.map(([ty]) => ({ type: SOLT[ty] })), init.map(([ty, v]) => evmVal(ty, v)));
  const hash = await wallet(deployer).sendTransaction({ data: concatHex([art.bytecode.object, args]) });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== 'success') throw new Error('deploy failed');
  return { address: rc.contractAddress, hash };
}

export async function runEvm(artifactFile, traceFile) {
  const t = readTrace(traceFile);
  const { chain, pub, wallet, deployer } = evmClients();
  const receipt = { chain: `evm-${chain.id}`, steps: [] };
  receipt.funding = await evmFund(pub, wallet, deployer, [...new Set(t.steps.map((s) => s.C))]);
  const d = await evmDeploy(pub, wallet, deployer, artifactFile, t.init);
  Object.assign(receipt, { contract: d.address, deploy: d.hash });
  let fails = 0;
  for (const [i, s] of t.steps.entries()) {
    const r = await evmStep(pub, wallet, d.address, evmAcct(s.C), evmCalldata(s.a, s.args), t.errors);
    const want = s.e ?? 'ok';
    const onchainOk = (r.status === 'success') === (want === 'ok');
    const pass = r.got === want && onchainOk;
    if (!pass) fails++;
    receipt.steps.push({ i, caller: s.C, action: s.a, note: s.note, want, got: r.got, onchain: r.status, pass, tx: r.hash });
    console.log(`${pass ? 'PASS' : 'FAIL'} ${i} ${s.a} want=${want} got=${r.got} onchain=${r.status}`);
  }
  let stateOk = true;
  for (const [name, typ, want] of t.final.Q) {
    const w = await pub.call({ to: d.address, data: selector(`${name}()`) });
    if (!evmWordSame(typ, w.data, want)) { stateOk = false; console.log('state mismatch', name); }
  }
  for (const [name, k, fields] of t.final.maps) {
    const w = await pub.call({ to: d.address, data: concatHex([selector(`${name}(bytes32)`), evmId(k)]) });
    const hex = w.data.slice(2);
    fields.forEach(([typ, want], j) => { if (!evmWordSame(typ, '0x' + hex.slice(64 * j, 64 * j + 64), want)) { stateOk = false; console.log('map mismatch', name, k); } });
  }
  receipt.final_state_matches = stateOk;
  receipt.failed_steps = fails;
  return receipt;
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const [mode, target, trace, out] = process.argv.slice(2);
  const r = mode === 'sol' ? await runSol(target, trace) : await runEvm(target, trace);
  r.trace = path.basename(trace);
  r.trace_sha256 = crypto.createHash('sha256').update(fs.readFileSync(trace)).digest('hex');
  fs.writeFileSync(out, JSON.stringify(r, null, 1));
  console.log(`${r.chain}: ${r.steps.length - r.failed_steps}/${r.steps.length} steps match, final state ${r.final_state_matches ? 'matches' : 'MISMATCH'}`);
  process.exit(r.failed_steps === 0 && r.final_state_matches ? 0 : 1);
}
