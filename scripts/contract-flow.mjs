// BountyEscrow Agent — Soroban contract flow on Stellar TESTNET.
// Deploys contracts/bounty-escrow (built wasm), then runs:
//   create_bounty (lock 25 XLM) -> submit (deliverable hash) -> approve
//   -> verify agent balance; then a 2nd bounty refunded after deadline.
// Fresh Friendbot-funded testnet accounts only; zero real money.
// Keys are read from ~/.stellar-bounty-testnet.json if present
// (created on first run, mode 600, never commit it).
//
// Prereq: stellar contract build   (see README)
// Run:    node scripts/contract-flow.mjs
import * as StellarSdk from "@stellar/stellar-sdk";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const RPC_URL = process.env.SOROBAN_RPC_URL || "https://soroban-testnet.stellar.org";
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const PASSPHRASE = StellarSdk.Networks.TESTNET;
const WASM_PATH = new URL(
  "../target/wasm32v1-none/release/bounty_escrow.wasm",
  import.meta.url,
).pathname;
const KEYS_PATH = join(homedir(), ".stellar-bounty-testnet.json");

const rpc = new StellarSdk.rpc.Server(RPC_URL);
const addr = (a) => StellarSdk.nativeToScVal(a, { type: "address" });

async function loadOrCreateKeys() {
  if (existsSync(KEYS_PATH)) {
    const k = JSON.parse(readFileSync(KEYS_PATH, "utf8"));
    return {
      poster: StellarSdk.Keypair.fromSecret(k.poster.sec),
      agent: StellarSdk.Keypair.fromSecret(k.agent.sec),
    };
  }
  const poster = StellarSdk.Keypair.random();
  const agent = StellarSdk.Keypair.random();
  writeFileSync(
    KEYS_PATH,
    JSON.stringify(
      {
        poster: { pub: poster.publicKey(), sec: poster.secret() },
        agent: { pub: agent.publicKey(), sec: agent.secret() },
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  for (const kp of [poster, agent]) {
    const r = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
    if (!r.ok) throw new Error(`friendbot failed for ${kp.publicKey()}: ${r.status}`);
  }
  return { poster, agent };
}

async function xlmBalance(pub) {
  const r = await fetch(`${HORIZON_URL}/accounts/${pub}`);
  const d = await r.json();
  return Number(d.balances.find((b) => b.asset_type === "native").balance);
}

// Build -> simulate/prepare -> sign auth entries + envelope -> send -> poll.
async function invoke(source, operation, label) {
  const account = await rpc.getAccount(source.publicKey());
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  const prepared = await rpc.prepareTransaction(tx);

  const op = prepared.operations[0];
  if (op.auth?.length) {
    const { sequence } = await rpc.getLatestLedger();
    op.auth = await Promise.all(
      op.auth.map((entry) =>
        StellarSdk.authorizeEntry(entry, source, sequence + 100, PASSPHRASE),
      ),
    );
  }
  prepared.sign(source);
  const sent = await rpc.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`${label}: send ERROR ${JSON.stringify(sent.errorResult)}`);
  }
  let result = await rpc.getTransaction(sent.hash);
  for (let i = 0; result.status === "NOT_FOUND" && i < 30; i++) {
    await new Promise((res) => setTimeout(res, 2000));
    result = await rpc.getTransaction(sent.hash);
  }
  if (result.status !== "SUCCESS") {
    throw new Error(`${label}: tx ${sent.hash} status ${result.status}`);
  }
  console.log(`${label}: ${sent.hash}`);
  return { hash: sent.hash, returnValue: result.returnValue };
}

const { poster, agent } = await loadOrCreateKeys();
console.log("poster", poster.publicKey());
console.log("agent ", agent.publicKey());
const agentBefore = await xlmBalance(agent.publicKey());
console.log("agent balance before:", agentBefore, "XLM");

// 1) Upload wasm + deploy contract instance.
const wasm = readFileSync(WASM_PATH);
const wasmHash = createHash("sha256").update(wasm).digest();
console.log("wasm sha256:", wasmHash.toString("hex"), `(${wasm.length} bytes)`);
await invoke(poster, StellarSdk.Operation.uploadContractWasm({ wasm }), "upload-wasm");
const deployed = await invoke(
  poster,
  StellarSdk.Operation.createCustomContract({
    wasmHash,
    address: StellarSdk.Address.fromString(poster.publicKey()),
    salt: randomBytes(32),
  }),
  "deploy-contract",
);
const contractId = StellarSdk.scValToNative(deployed.returnValue);
console.log("contract id:", contractId);
const contract = new StellarSdk.Contract(contractId);
const nativeSac = StellarSdk.Asset.native().contractId(PASSPHRASE);
console.log("native XLM SAC:", nativeSac);

// 2) Release path: lock 25 XLM -> submit hash -> approve.
const deadline = Math.floor(Date.now() / 1000) + 3600;
const created = await invoke(
  poster,
  contract.call(
    "create_bounty",
    addr(poster.publicKey()),
    addr(agent.publicKey()),
    addr(nativeSac),
    StellarSdk.nativeToScVal(25_0000000n, { type: "i128" }),
    StellarSdk.nativeToScVal(deadline, { type: "u64" }),
  ),
  "create-bounty-25xlm",
);
const bountyId = StellarSdk.scValToNative(created.returnValue);
console.log("bounty id:", bountyId.toString());

const report = "Stellar DEX long-tail anomaly scan: 3 pools flagged (demo deliverable)";
const hash = createHash("sha256").update(report).digest();
await invoke(
  agent,
  contract.call(
    "submit",
    StellarSdk.nativeToScVal(bountyId, { type: "u64" }),
    addr(agent.publicKey()),
    StellarSdk.xdr.ScVal.scvBytes(hash),
  ),
  "agent-submit-hash",
);
console.log("deliverable sha256:", hash.toString("hex"));

await invoke(
  poster,
  contract.call(
    "approve",
    StellarSdk.nativeToScVal(bountyId, { type: "u64" }),
    addr(poster.publicKey()),
  ),
  "poster-approve-release",
);
const agentAfter = await xlmBalance(agent.publicKey());
console.log("agent balance after release:", agentAfter, "XLM");
console.log("agent delta (25 XLM minus its submit fee):", (agentAfter - agentBefore).toFixed(7));

// 3) Refund path: lock 10 XLM with a short deadline, let it expire,
//    anyone cranks refund_expired, poster gets the funds back.
const posterBefore = await xlmBalance(poster.publicKey());
const shortDeadline = Math.floor(Date.now() / 1000) + 25;
const created2 = await invoke(
  poster,
  contract.call(
    "create_bounty",
    addr(poster.publicKey()),
    addr(agent.publicKey()),
    addr(nativeSac),
    StellarSdk.nativeToScVal(10_0000000n, { type: "i128" }),
    StellarSdk.nativeToScVal(shortDeadline, { type: "u64" }),
  ),
  "create-bounty-10xlm-short-deadline",
);
const bountyId2 = StellarSdk.scValToNative(created2.returnValue);
console.log("waiting 35s for deadline to pass...");
await new Promise((res) => setTimeout(res, 35000));
await invoke(
  agent, // permissionless crank: even the agent can trigger the refund
  contract.call(
    "refund_expired",
    StellarSdk.nativeToScVal(bountyId2, { type: "u64" }),
  ),
  "refund-expired",
);
const posterAfter = await xlmBalance(poster.publicKey());
console.log("poster balance before/after refund bounty:", posterBefore, "->", posterAfter);
console.log("FLOW OK: deploy -> lock -> submit -> approve -> paid; lock -> expire -> refunded");
