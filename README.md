# OrbitGuard-402

[![CI](https://github.com/YUELHE/orbitguard-x402/actions/workflows/ci.yml/badge.svg)](https://github.com/YUELHE/orbitguard-x402/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Stellar Network](https://img.shields.io/badge/Stellar-Testnet%20Verified-22c55e.svg)](./TESTNET_PROOFS_FULL_ORBIT.json)

**Zero-Code x402 Reverse Proxy, Multi-Agent Session Firewall & Human-in-the-Loop Escalation Control Plane for Autonomous AI Agents on Stellar — powered by CAP-71 V2 Soroban XDR Inspection, Decoupled `FeeBumpTransaction` Gas Sponsorship, Zero-Trust On-Chain Receipt Verification, CLI & 8-Tool MCP Server.**

Built for **Stellar Hacks: Full Orbit (2026)** on **`@stellar/stellar-sdk` v17.5**, **`@x402/stellar` v2.34**, **CAP-71 V2 `SorobanAuthorizationWithAddress`**, **SEP-41 Stellar Asset Contracts (SAC)**, **SEP-43 Signers**, **Stellar Horizon SDEX**, and **Model Context Protocol (MCP)**.

> **Live Interactive Verifier & Showcase:** `https://yuelhe.github.io/orbitguard-x402/` (verifies live Stellar Testnet `FeeBumpTransaction` hashes & `TESTNET_PROOFS_FULL_ORBIT.json` directly in the browser via Horizon & Soroban RPC)

![OrbitGuard-402 Mission Control v2 Live Dashboard](./docs/mission-control-live.png)

---

## Pre-Submission Baseline vs. Official Submission-Window Work (Full Orbit Rule 4 Disclosure)

In strict compliance with **Stellar Hacks: Full Orbit Rule 4** (*"Only work done during the submission period is scored"* — `2026-12-15 00:00 UTC+8` to `2026-12-30 04:00 UTC+8`), our pre-window prototype from December 12 is cleanly tagged as **`v0.1.0-pre-hackathon-baseline`**, and every major system added after the submission window opened is recorded in fresh, unedited commits after `2026-12-15 00:00 UTC+8`:

| Phase | Git Reference | Delivered Capabilities |
| :--- | :--- | :--- |
| **Pre-Submission Baseline** *(Dec 12, 2026 — not scored)* | Tag [`v0.1.0-pre-hackathon-baseline`](https://github.com/YUELHE/orbitguard-x402/releases/tag/v0.1.0-pre-hackathon-baseline) | Core CAP-71 V2 + V1 Soroban `HashIdPreimage` XDR inspector, 8-rule in-memory signer firewall, basic FeeBump Facilitator, 4 demo 402 routes, 5-tool MCP server, 9 tests, Dec 12 baseline proofs (`TESTNET_PROOFS.json`). |
| **Official Submission-Window Build** *(Dec 15, 2026+ — scored work)* | Commits after `v0.1.0-pre-hackathon-baseline` on `main` | 1. **Multi-Agent Scoped Session Manager & Instant Kill-Switch** (`src/sessions/sessionManager.js`) — least-privilege path allowlists, per-session budgets, tiered auto-approve vs. escalate thresholds, instant `revoke`/`reactivate`.<br>2. **Human-in-the-Loop Escalation Approval Queue** (`src/approvals/approvalQueue.js`) — pauses borderline payments at `HTTP 202 PENDING_HUMAN_APPROVAL` with **0 cryptographic signatures created** until an operator approves & settles live on-chain or rejects.<br>3. **Zero-Code-Change Transparent Guarded x402 Reverse Proxy** (`src/proxy/x402ReverseProxy.js`) — lets `curl`, Python, Go, Rust, or any AI agent pay Stellar 402 APIs via `/proxy?target=<url>` + `X-OrbitGuard-Session` with SSRF host allowlist and **zero SDK changes**.<br>4. **Zero-Trust On-Chain Stellar Receipt & FeeBump Verifier** (`src/verifier/receiptVerifier.js`) — independently queries live Horizon + Soroban RPC, decodes raw `FeeBumpTransaction` envelope XDR, verifies decoupled gas sponsorship & exact SEP-41 `transfer(from, to, amount)` across REST, CLI (`verify-tx`), MCP (`orbitguard_verify_tx`), and browser showcase.<br>5. **Atomic Persistent JSON-WAL State Store** (`src/storage/stateStore.js`) — persists rolling spend windows, Soroban nonces (anti-replay across restarts), sessions, approvals, receipts, and audit logs.<br>6. **Live Horizon SDEX Multi-Asset Pricer** (`src/pricing/sdexPricer.js`) & **Automatic Ledger Clock-Skew Compensation** (`src/facilitator/facilitatorService.js`) — quotes USD across XLM SAC & USDC SAC from live Stellar DEX orderbooks and eliminates host-clock `txTooLate` failures.<br>7. **Mission Control v2 UI, 8-Tool MCP Server, Extended CLI & 16 Automated Tests** (`npm test`) + fresh Dec 15 live Testnet proofs (`npm run full-orbit:e2e` -> `TESTNET_PROOFS_FULL_ORBIT.json`). |

---

## Verified In-Window Live Stellar Testnet Proofs (Dec 15, 2026)

Executed live on **Stellar Testnet (`stellar:testnet`)** inside the official submission window via `npm run full-orbit:e2e` and archived in [`TESTNET_PROOFS_FULL_ORBIT.json`](./TESTNET_PROOFS_FULL_ORBIT.json). Every transaction passed **8/8 independent zero-trust Horizon + Soroban RPC verification checks**:

| In-Window Flow | On-Chain ID / Hash (UTC Ledger Time) | Stellar Expert |
| :--- | :--- | :--- |
| **Native XLM SAC Contract** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | [View Contract](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| **Circle USDC Testnet SAC** | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` | [View Contract](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |
| **Tx #1 — Scoped Session Auto-Approve** (`research-agent`, `0.05 XLM`, Ledger `#6257366`, `2026-12-15T04:54:43Z`) | `4ae2fafca628ec30eff0a3b30738c6df41d606b6a2a8c47378b0822154cdfc56` | [View Tx](https://stellar.expert/explorer/testnet/tx/4ae2fafca628ec30eff0a3b30738c6df41d606b6a2a8c47378b0822154cdfc56) |
| **Tx #2 — Zero-Code Reverse Proxy `/proxy`** (`0.02 XLM`, Ledger `#6257368`, `2026-12-15T04:54:53Z`) | `3b02b8c857d879ab308f6ae5781b7a502296bcae0daca2909a7c5bd7173cf4de` | [View Tx](https://stellar.expert/explorer/testnet/tx/3b02b8c857d879ab308f6ae5781b7a502296bcae0daca2909a7c5bd7173cf4de) |
| **Tx #3 — Human-in-the-Loop Escalation** (`202 Pending -> Approve`, `0.10 XLM`, Ledger `#6257370`, `2026-12-15T04:55:03Z`) | `f758da2ceef518b7935ed50d3713f4e7abd6be7e0c4512d1eacd70e86230e097` | [View Tx](https://stellar.expert/explorer/testnet/tx/f758da2ceef518b7935ed50d3713f4e7abd6be7e0c4512d1eacd70e86230e097) |
| **AI Agent Wallet** (`-0.17 XLM` exact, **`0` stroops gas**) | `GCLSPMVWD5NJ7PI2RN46EUZVCTRKNEACMK76BZN2HIRVISCOZGW4U565` | [View Account](https://stellar.expert/explorer/testnet/account/GCLSPMVWD5NJ7PI2RN46EUZVCTRKNEACMK76BZN2HIRVISCOZGW4U565) |
| **Facilitator Sequence Channel** (**`0` stroops gas**, sequence only) | `GDH65JUAGLGKWFK6HQKPGKKA37FSB3GWYEPFTRDPW6EEFE4T36CKHQUT` | [View Account](https://stellar.expert/explorer/testnet/account/GDH65JUAGLGKWFK6HQKPGKKA37FSB3GWYEPFTRDPW6EEFE4T36CKHQUT) |
| **FeeBump Sponsor** (`-0.0031635 XLM` = `31,635` stroops total fees) | `GD5YI52QKN2CQJUBFQE36PU4GVKHAJWWY4XIXLRS7TBBI2BIBTE4XTUN` | [View Account](https://stellar.expert/explorer/testnet/account/GD5YI52QKN2CQJUBFQE36PU4GVKHAJWWY4XIXLRS7TBBI2BIBTE4XTUN) |
| **API Merchant** (`+0.17 XLM` exact) | `GAGIZBICDQK2IBYKPYK6TETDILHIJNN5LJMT2EY5VCW32DFMNOIM7NKE` | [View Account](https://stellar.expert/explorer/testnet/account/GAGIZBICDQK2IBYKPYK6TETDILHIJNN5LJMT2EY5VCW32DFMNOIM7NKE) |

*Additional in-window runtime proofs verified in the same live run:*
- **Instant Kill-Switch**: Revoking `research-agent` immediately blocks `/proxy` calls with `HTTP 403 SESSION_REVOKED` before any Soroban auth entry is constructed.
- **Live Horizon SDEX Quote**: `\$0.05 USD -> 0.4409171 XLM | 0.05 USDC` (`stellar-horizon-sdex-mid`, `bestBid: 0.108`, `bestAsk: 0.1188`).
- **Pre-window Dec 12 baseline proofs** remain archived transparently in [`TESTNET_PROOFS.json`](./TESTNET_PROOFS.json).

---

## Why OrbitGuard-402 Matters

In Stellar's **x402** HTTP-native micropayment flow, autonomous AI agents pay APIs by signing Soroban authorization entries (`HashIdPreimage`) while a Facilitator wraps the signed entry and sponsors network gas.

Deploying real autonomous agents hits **three** critical barriers:
1. **Blind Signing Risk**: Standard SEP-43 Ed25519 signers blindly sign any `HashIdPreimage` XDR passed to `signAuthEntry()`, exposing wallets to hidden nested sub-invocations, rogue `50 XLM` price spikes, long ledger TTL replay windows, CAP-71 V2 address spoofing, and cross-network Mainnet phishing.
2. **Missing Governance & Kill-Switches**: Real agent fleets need per-agent least-privilege path scopes, tiered human approval (`HTTP 202`) for borderline spends, persistent replay/budget storage across restarts, and an instant emergency kill-switch.
3. **Integration & Verification Friction**: Python/Go/Rust/CLI agents shouldn't have to embed Stellar XDR libraries just to consume an x402 API, and merchants/auditors need zero-trust cryptographic verification of on-chain `FeeBumpTransaction` receipts.

## Two-Layer Defense-in-Depth Architecture

```text
  Any AI Agent / curl / Python / MCP Client (Claude, Cursor, Antigravity)
              │  Zero-Code Call: GET /proxy?target=<paid-api>  [X-OrbitGuard-Session: research-agent]
              ▼
  ┌──────────────────────────────────────────────────────────────────────┐
  │  LAYER 1: Multi-Agent Governance & Proxy (In-Window Dec 15+)         │
  │  • SSRF Host Allowlist (src/proxy/x402ReverseProxy.js)               │
  │  • Session Scope, Kill-Switch & Tiered Caps (src/sessions/)          │
  │  • Borderline Spend -> HTTP 202 Human Approval Queue (0 signatures!) │
  │  • Persistent Atomic JSON-WAL Store (src/storage/stateStore.js)      │
  └──────────────────────────────────────────────────────────────────────┘
              │  Auto-Approved OR Human-Approved Ticket
              ▼
  ┌──────────────────────────────────────────────────────────────────────┐
  │  LAYER 2: Cryptographic Soroban XDR Firewall (src/guard/)            │
  │  • Decodes V1 & CAP-71 V2 (SorobanAuthorizationWithAddress) XDR      │
  │  • Rule 1: Network ID check        • Rule 5: Asset SAC allowlist     │
  │  • Rule 2: Persistent Nonce guard  • Rule 6: Recipient policy        │
  │  • Rule 3: Zero sub-invocations    • Rule 7: Per-tx & rolling caps   │
  │  • Rule 4: SEP-41 transfer +       • Rule 8: Max ledger TTL bound    │
  │            CAP-71 address binding                                    │
  └──────────────────────────────────────────────────────────────────────┘
              │  Signed Auth Entry ONLY if Layer 1 + all 8 XDR rules pass
              ▼
  Self-Hosted FeeBump Facilitator + Clock-Skew Sync (src/facilitator/)
              │  Facilitator signs sequence channel; FeeBumpSponsor pays 100% gas
              ▼
  HTTP 200 OK + X-OrbitGuard-Tx-Hash -> Zero-Trust Verifier (src/verifier/)
```

---

## Quick Start (Judges, Developers & AI Agents)

**Requirements:** Node.js `>= 22.12.0` (zero Rust/Cargo or mainnet funds required).

```bash
# 1. Clone and install
git clone https://github.com/YUELHE/orbitguard-x402.git
cd orbitguard-x402
npm install

# 2. Run full automated test suite (16/16 tests: CAP-71 V2+V1, 8 firewall rules,
#    persistent WAL store, sessions, kill-switch, human approval 202 queue,
#    reverse proxy SSRF guard, FeeBump envelope decoder, SDEX pricer, MCP & CLI)
npm test

# 3. Run the Full Orbit In-Window Live Stellar Testnet E2E suite
#    (auto-funds 4 fresh wallets via Friendbot, proves Scoped Session Auto-Approve,
#     Zero-Code /proxy, Human-in-the-Loop 202 -> Approve, Kill-Switch 403,
#     8/8 Zero-Trust Horizon+RPC verification on all 3 FeeBump txs, & live SDEX quote)
npm run full-orbit:e2e

# 4. Launch Mission Control v2 + Guarded Reverse Proxy + FeeBump Facilitator
npm start
# Open http://127.0.0.1:4020

# 5. Zero-Code-Change Reverse Proxy from plain curl (no Stellar SDK needed!)
curl -i -H "X-OrbitGuard-Session: research-agent" \
  "http://127.0.0.1:4020/proxy?target=http%3A%2F%2F127.0.0.1%3A4020%2Fapi%2Fv1%2Fagent%2Falpha"

# 6. Zero-Trust On-Chain Receipt Verification & Live SDEX Quotes via CLI
npm run cli -- verify-tx 4ae2fafca628ec30eff0a3b30738c6df41d606b6a2a8c47378b0822154cdfc56 --require-feebump
npm run cli -- quote 0.05

# 7. Run 8-Tool Stdio MCP Server (see AGENTS.md for tool schemas)
npm run mcp
```

## License

MIT — see [`LICENSE`](./LICENSE).
