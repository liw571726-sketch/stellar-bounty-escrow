// BountyEscrow Agent — Stellar testnet proof-of-flow (day-1 de-risk)
// Poster locks XLM in a claimable balance for the agent; agent delivers
// (deliverable hash in memo), poster approves, agent claims. All testnet,
// fresh accounts, zero real money, no user wallet involved.
import * as StellarSdk from "@stellar/stellar-sdk";
import { createHash } from "node:crypto";

const server = new StellarSdk.Horizon.Server("https://horizon-testnet.stellar.org");
const PASSPHRASE = StellarSdk.Networks.TESTNET;

async function fund(kp, label) {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  if (!res.ok) throw new Error(`friendbot ${label}: ${res.status}`);
  console.log(`${label} funded: ${kp.publicKey()}`);
}

async function submit(kp, buildFn, label) {
  const account = await server.loadAccount(kp.publicKey());
  const tx = buildFn(new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE, networkPassphrase: PASSPHRASE,
  })).setTimeout(120).build();
  tx.sign(kp);
  const result = await server.submitTransaction(tx);
  console.log(`${label} tx: ${result.hash}`);
  return result;
}

const poster = StellarSdk.Keypair.random();
const agent = StellarSdk.Keypair.random();
await fund(poster, "poster");
await fund(agent, "agent");

// 1) Poster locks 25 XLM bounty as claimable balance for agent (7-day window)
const deadline = Math.floor(Date.now() / 1000) + 7 * 24 * 3600;
await submit(poster, (b) => b.addOperation(StellarSdk.Operation.createClaimableBalance({
  asset: StellarSdk.Asset.native(),
  amount: "25",
  claimants: [
    new StellarSdk.Claimant(agent.publicKey(),
      StellarSdk.Claimant.predicateBeforeAbsoluteTime(String(deadline))),
    // poster can reclaim after the deadline if agent never delivers
    new StellarSdk.Claimant(poster.publicKey(),
      StellarSdk.Claimant.predicateNot(
        StellarSdk.Claimant.predicateBeforeAbsoluteTime(String(deadline)))),
  ],
})), "lock-bounty");

// find the balance id
const balances = await server.claimableBalances().sponsor(poster.publicKey()).call();
const balanceId = balances.records[0].id;
console.log(`claimable balance id: ${balanceId}`);

// 2) Agent "delivers": report hash anchored in a manageData entry
const report = "Stellar DEX long-tail anomaly scan: 3 pools flagged (demo deliverable)";
const deliverableHash = createHash("sha256").update(report).digest("hex");
await submit(agent, (b) => b.addOperation(StellarSdk.Operation.manageData({
  name: "deliverable_sha256", value: deliverableHash.slice(0, 64),
})), "agent-deliver");
console.log(`deliverable sha256: ${deliverableHash}`);

// 3) Poster approves (off-chain check in demo) -> agent claims the bounty
await submit(agent, (b) => b.addOperation(StellarSdk.Operation.claimClaimableBalance({
  balanceId,
})), "agent-claim");

const agentAccount = await server.loadAccount(agent.publicKey());
console.log("agent balances:", agentAccount.balances.map((x) => `${x.asset_type}=${x.balance}`).join(" "));
console.log("FLOW OK: lock -> deliver(hash on-chain) -> approve -> claim, all on Stellar testnet");
