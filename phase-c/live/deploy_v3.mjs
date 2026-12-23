// Deploy an sBPFv3 program with the upgradeable loader (loader-v3) over plain RPC.
// Needed because solana-cli 3.0.x cannot parse sBPFv3 ELF files, while devnet (SIMD-0500) accepts only sBPFv3.
//   node deploy_v3.mjs <program.so> <program-keypair.json>      (deployer = WALLET_DIR/sol-deployer.json, also upgrade authority)
import fs from 'node:fs';
import path from 'node:path';
import * as web3 from '@solana/web3.js';

const LOADER = new web3.PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const WALLET_DIR = process.env.WALLET_DIR || '.wallets';
const conn = new web3.Connection(process.env.SOL_RPC || 'https://api.devnet.solana.com', 'confirmed');
const load = (f) => web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f))));
const [soFile, progFile] = process.argv.slice(2);
const so = fs.readFileSync(soFile);
const payer = load(path.join(WALLET_DIR, 'sol-deployer.json'));
const prog = load(progFile);
const buffer = web3.Keypair.generate();
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const cu = web3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10000 });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function rpc(fn) {
  for (let a = 0; ; a++) { try { return await fn(); } catch (e) { if (a >= 15 || !String(e).includes('429')) throw e; await sleep(3000 * (a + 1)); } }
}
let bh = null, bhAt = 0;
async function blockhash() {
  if (!bh || Date.now() - bhAt > 20000) { bh = await rpc(() => conn.getLatestBlockhash('confirmed')); bhAt = Date.now(); }
  return bh;
}
async function send(ixs, signers) {
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      const tx = new web3.Transaction().add(cu, ...ixs);
      const { blockhash: bhash, lastValidBlockHeight } = await blockhash();
      const blockhash_ = bhash;
      tx.recentBlockhash = blockhash_; tx.feePayer = payer.publicKey; tx.sign(...signers);
      const sig = await rpc(() => conn.sendRawTransaction(tx.serialize(), { skipPreflight: true }));
      let st = null;
      for (let k = 0; k < 40 && !st; k++) {
        await sleep(800);
        const v = (await rpc(() => conn.getSignatureStatuses([sig]))).value[0];
        if (v && (v.confirmationStatus === 'confirmed' || v.confirmationStatus === 'finalized')) st = v;
      }
      if (!st) throw new Error('not confirmed ' + sig);
      if (st.err) throw new Error(JSON.stringify(st.err));
      return sig;
    } catch (e) { if (attempt === 11) throw e; await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); }
  }
}

if (await rpc(() => conn.getAccountInfo(prog.publicKey))) throw new Error('program account already exists');
const bufLen = 37 + so.length;
const s1 = await send([
  web3.SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: buffer.publicKey, space: bufLen,
    lamports: await rpc(() => conn.getMinimumBalanceForRentExemption(bufLen)), programId: LOADER }),
  new web3.TransactionInstruction({ programId: LOADER, data: u32(0), keys: [
    { pubkey: buffer.publicKey, isSigner: false, isWritable: true }, { pubkey: payer.publicKey, isSigner: false, isWritable: false }] }),
], [payer, buffer]);
console.log('buffer', buffer.publicKey.toBase58(), s1);

const CHUNK = 900;
const offsets = []; for (let o = 0; o < so.length; o += CHUNK) offsets.push(o);
for (let i = 0; i < offsets.length; i += 1) {
  await Promise.all(offsets.slice(i, i + 1).map((o) => {
    const bytes = so.subarray(o, o + CHUNK);
    return send([new web3.TransactionInstruction({ programId: LOADER, data: Buffer.concat([u32(1), u32(o), u64(bytes.length), bytes]), keys: [
      { pubkey: buffer.publicKey, isSigner: false, isWritable: true }, { pubkey: payer.publicKey, isSigner: true, isWritable: false }] })], [payer]);
  }));
  if (i % 25 === 0) console.log(`written ${i + 1}/${offsets.length}`);
}
console.log();
const onchain = (await rpc(() => conn.getAccountInfo(buffer.publicKey))).data.subarray(37);
if (!onchain.equals(so)) throw new Error('buffer content mismatch');

const [pdata] = web3.PublicKey.findProgramAddressSync([prog.publicKey.toBuffer()], LOADER);
const s2 = await send([
  web3.SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: prog.publicKey, space: 36,
    lamports: await rpc(() => conn.getMinimumBalanceForRentExemption(36)), programId: LOADER }),
  new web3.TransactionInstruction({ programId: LOADER, data: Buffer.concat([u32(2), u64(so.length)]), keys: [
    { pubkey: payer.publicKey, isSigner: true, isWritable: true }, { pubkey: pdata, isSigner: false, isWritable: true },
    { pubkey: prog.publicKey, isSigner: false, isWritable: true }, { pubkey: buffer.publicKey, isSigner: false, isWritable: true },
    { pubkey: web3.SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false }, { pubkey: web3.SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
    { pubkey: web3.SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: payer.publicKey, isSigner: true, isWritable: false }] }),
], [payer, prog]);
console.log('deployed', prog.publicKey.toBase58(), s2);
