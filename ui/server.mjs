// BountyEscrow Agent — approval web UI (no dependencies).
// Run: node ui/server.mjs   ->  http://localhost:8787
//
// This is the poster-facing approval surface for the escrow flow:
// create bounty -> agent submits deliverable hash -> poster approves
// (release) or rejects (refund); expired bounties can be refunded.
// State here is an in-memory mirror of the Soroban contract's state
// machine (contracts/bounty-escrow) for demo/judging; on-chain
// execution is scripts/contract-flow.mjs (testnet) / demo.mjs
// (claimable-balance version, already run 2026-12-15).
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const PORT = process.env.PORT || 8787;
const page = readFileSync(new URL("./index.html", import.meta.url), "utf8");

let nextId = 0;
const bounties = [];
// Demo balances in XLM (mirror only; real balances live on testnet).
const balances = { poster: 10000, agent: 10000, escrow: 0 };

function json(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}
const state = () => ({ bounties, balances, now: Math.floor(Date.now() / 1000) });

const actions = {
  create({ amount, minutes }) {
    amount = Number(amount);
    if (!(amount > 0)) throw new Error("amount must be > 0");
    if (amount > balances.poster) throw new Error("insufficient poster balance");
    balances.poster -= amount;
    balances.escrow += amount;
    const b = {
      id: nextId++,
      amount,
      deadline: Math.floor(Date.now() / 1000) + Number(minutes || 60) * 60,
      status: "Open",
      deliverableHash: null,
      report: null,
    };
    bounties.push(b);
    return b;
  },
  submit({ id, report }) {
    const b = mustFind(id, "Open");
    if (Date.now() / 1000 > b.deadline) throw new Error("deadline passed");
    b.report = String(report || "");
    b.deliverableHash = createHash("sha256").update(b.report).digest("hex");
    b.status = "Submitted";
    return b;
  },
  approve({ id }) {
    const b = mustFind(id, "Submitted");
    b.status = "Released";
    balances.escrow -= b.amount;
    balances.agent += b.amount;
    return b;
  },
  reject({ id }) {
    const b = bounties.find((x) => x.id === Number(id));
    if (!b || !["Open", "Submitted"].includes(b.status))
      throw new Error("bounty not refundable");
    return refund(b);
  },
  refund_expired({ id }) {
    const b = bounties.find((x) => x.id === Number(id));
    if (!b || !["Open", "Submitted"].includes(b.status))
      throw new Error("bounty not refundable");
    if (Date.now() / 1000 <= b.deadline) throw new Error("deadline not reached");
    return refund(b);
  },
};
function refund(b) {
  b.status = "Refunded";
  balances.escrow -= b.amount;
  balances.poster += b.amount;
  return b;
}
function mustFind(id, status) {
  const b = bounties.find((x) => x.id === Number(id));
  if (!b) throw new Error("bounty not found");
  if (b.status !== status) throw new Error(`expected ${status}, got ${b.status}`);
  return b;
}

createServer((req, res) => {
  if (req.method === "GET" && req.url === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(page);
  }
  if (req.method === "GET" && req.url === "/api/state") return json(res, 200, state());
  const m = req.url.match(/^\/api\/(create|submit|approve|reject|refund_expired)$/);
  if (req.method === "POST" && m) {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try {
        const result = actions[m[1]](JSON.parse(body || "{}"));
        json(res, 200, { ok: true, result, ...state() });
      } catch (e) {
        json(res, 400, { ok: false, error: e.message });
      }
    });
    return;
  }
  json(res, 404, { ok: false, error: "not found" });
}).listen(PORT, () => console.log(`BountyEscrow UI: http://localhost:${PORT}`));
