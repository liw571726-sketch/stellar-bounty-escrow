# DoraHacks submission draft — Stellar Hacks: Full Orbit

Deadline: 2026-12-30 04:00 CST. Target submit: 2026-12-28.
Still needed before submit: public GitHub repo link, DoraHacks account
registration (user's step), optional demo video.

## Project name
BountyEscrow Agent

## One-liner
Trustless bounty escrow for AI agents on Stellar: lock XLM in a
Soroban contract, the agent anchors its deliverable hash on-chain,
approval auto-releases payment, rejection or deadline auto-refunds.

## Description
AI agents already do bounty work, but getting paid still runs on
trust: the poster hopes the agent delivers, the agent hopes the
poster pays. BountyEscrow Agent removes both hopes.

A poster creates a bounty in the Soroban contract, locking native XLM
for a named agent with a deadline. The agent does the work off-chain
and submits the SHA-256 of its deliverable on-chain, so what was
delivered is provable later. The poster approves and the contract
pays the agent in the same call; if the poster rejects, or the
deadline passes without approval, the poster is refunded — the
refund crank is permissionless, so funds can never get stuck.

Built during the hackathon: Soroban contract (create / submit /
approve / reject / refund_expired, typed errors, contract events,
5/5 unit tests), a claimable-balance prototype that ran first on
testnet, an end-to-end on-chain flow script, and a poster-facing
approval web UI mirroring the contract state machine.

## On-chain proof (Stellar testnet)
- Contract ID: CAF5ZNKI7QVHSDITK4VKXVK4QLAOLPLOL34YMFGECDNWZA7USWIMP5UY
- Deploy tx: 98b2110dc2fe35bf6cc4e64c9e825320bd6484baf2bb1d98594d74df600b1fd6
- Create bounty (250 XLM locked): 1a20bf60ed384e7aa47fdf4247169093c005277f063502f90a10a54e1a0be92d
- Agent submits deliverable hash: 3bc7dd93c633d2c693a6609729cbf493bdd28a8e1ed47a94f74b0759e2302688
- Approve / release to agent: 407c8f3a868d7b6d51c14a9516088d95d4ec6aea02ffd006620bbd1f6827ba89
- Expired bounty refunded: c56406ab4f3c18efca46ebf96ff4f15134b6cd25dc4839db75c6947b02dfe125

## Tech
Rust + soroban-sdk 30 (protocol 30), native XLM SAC, Node.js
(@stellar/stellar-sdk) flow scripts, zero-dependency approval UI.
