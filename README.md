# BountyEscrow Agent (Stellar Hacks: Full Orbit)

AI-agent bounty escrow on Stellar: a poster locks XLM for a named agent,
the agent delivers work and anchors the deliverable SHA-256 on-chain,
the poster approves to release payment — or rejects / lets the deadline
pass to get refunded. Testnet only in the demo, zero real money.

## Two implementations

### 1. Soroban contract — `contracts/bounty-escrow/` (new, 2026-12-16)

Rust contract (soroban-sdk 30.0.0, protocol 30, `wasm32v1-none`):

- `create_bounty(poster, agent, token, amount, deadline) -> id` —
  pulls `amount` of `token` (native XLM SAC
  `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` on testnet)
  from poster into escrow. `poster.require_auth()`.
- `submit(id, agent, deliverable_hash: BytesN<32>)` — named agent only,
  before deadline.
- `approve(id, poster)` — poster only, after submission; pays agent.
- `reject(id, poster)` — poster only; refunds poster.
- `refund_expired(id)` — anyone, after deadline with no approval;
  refunds poster.
- `get_bounty(id)` / `bounty_count()` views; status enum
  `Open/Submitted/Released/Refunded`; typed errors; `#[contractevent]`
  events for create/submit/release/refund.

Build & test (Rust stable + `rustup target add wasm32v1-none` +
stellar-cli ≥ 30):

```bash
cargo test                 # 5 unit tests
stellar contract build     # -> target/wasm32v1-none/release/bounty_escrow.wasm
```

Verified 2026-12-16: **5/5 unit tests pass** (release path, reject
refund, deadline refund, unauthorized callers, double-spend/bad
inputs). Wasm built: **7,967 bytes**, sha256
`b0632d1362c104e72beabf1c7594f103779fb4012da25925e61a88fd905d0fa8`,
7 exported functions.

Run the full on-chain flow (deploy + lock 25 XLM → submit → approve →
verify agent balance, then lock 10 XLM → expire → refund; fresh
Friendbot testnet accounts, keys in `~/.stellar-bounty-testnet.json`):

```bash
npm install
node scripts/contract-flow.mjs
```

**Status (2026-12-16): deployed to testnet and the full flow ran
on-chain** — see "Deployed on Stellar testnet" below for the contract
ID and tx hashes. Note: that first run locked 250 XLM (release path)
and 100 XLM (refund path); the script constants have since been
corrected to the intended 25 / 10 XLM for future runs.

### 2. Claimable-balance demo — `demo.mjs` (Day 1, already on-chain)

Poster locks XLM in a Stellar claimable balance; agent anchors the
deliverable hash via `manageData`; poster approves → agent claims; no
delivery by deadline → poster reclaims (`predicateNot` claimant).

Run: `npm install && npm run demo`

Day-1 status (2026-12-15): first live flow RUN 2026-12-15 22:41 CST —
lock `706f5296…ca9`, deliver `c51bf6cc…248`, claim `29ddf1b5…254`;
agent ended at 10,024.99998 XLM. Accounts: poster `GD6VUOAI...GGII`,
agent `GDKMR57U...HBUZC`.

## Approval web UI — `ui/`

```bash
node ui/server.mjs   # http://localhost:8787
```

Poster-facing approval surface (create → submit → approve/reject/
refund) mirroring the contract state machine locally for demo/judging;
verified end-to-end locally 2026-12-16 (create 25 → submit → approve,
agent +25). On-chain execution stays in the scripts above.

## Roadmap

1. ✅ Claimable-balance flow live on testnet (2026-12-15)
2. ✅ Soroban contract written + unit-tested + wasm built (2026-12-16)
3. ✅ Deploy contract to testnet + run `scripts/contract-flow.mjs`,
   contract ID and tx hashes recorded below (2026-12-16)
4. Agent service (auto-deliver on bounty creation)
5. DoraHacks submission by 2026-12-28 (deadline 2026-12-30 04:00 CST)


## Deployed on Stellar testnet (2026-12-16)
- Contract ID: CAF5ZNKI7QVHSDITK4VKXVK4QLAOLPLOL34YMFGECDNWZA7USWIMP5UY
- deploy tx 98b2110dc2fe35bf6cc4e64c9e825320bd6484baf2bb1d98594d74df600b1fd6
- create 250 XLM 1a20bf60ed384e7aa47fdf4247169093c005277f063502f90a10a54e1a0be92d; submit 3bc7dd93c633d2c693a6609729cbf493bdd28a8e1ed47a94f74b0759e2302688; approve/release 407c8f3a868d7b6d51c14a9516088d95d4ec6aea02ffd006620bbd1f6827ba89 (agent 10000 -> 10249.998 XLM)
- expire/refund c56406ab4f3c18efca46ebf96ff4f15134b6cd25dc4839db75c6947b02dfe125
