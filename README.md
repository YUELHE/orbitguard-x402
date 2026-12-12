# OrbitGuard-402

[![CI](https://github.com/YUELHE/orbitguard-x402/actions/workflows/ci.yml/badge.svg)](https://github.com/YUELHE/orbitguard-x402/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Stellar Network](https://img.shields.io/badge/Stellar-Testnet%20Verified-22c55e.svg)](./TESTNET_PROOFS.json)

**Cryptographic Soroban Authorization-Entry Firewall (CAP-71 V2 + V1), Decoupled `FeeBumpTransaction` x402 v2 Facilitator, Paywalled API Gateway, CLI & MCP Server for Autonomous AI Agents on Stellar.**

Built for **Stellar Hacks: Full Orbit (2026)** on **`@stellar/stellar-sdk` v17.5**, **`@x402/stellar` v2.34**, **CAP-71 V2 `SorobanAuthorizationWithAddress`**, **SEP-41 Stellar Asset Contracts (SAC)**, **SEP-43 Signers**, and **Model Context Protocol (MCP)**.

> **Live Interactive Verifier & Showcase:** `https://yuelhe.github.io/orbitguard-x402/` (queries live Stellar Testnet Soroban RPC & Horizon directly in the browser)

![OrbitGuard-402 Live Mission Control Dashboard](./docs/mission-control-live.png)

---

## Verified Live Stellar Testnet Proofs (4-Wallet Decoupled FeeBump Settlement)

Executed live on **Stellar Testnet (`stellar:testnet`)** via `npm run testnet:e2e` and saved in [`TESTNET_PROOFS.json`](./TESTNET_PROOFS.json):

| Artifact | On-Chain ID / Hash | Stellar Expert |
| :--- | :--- | :--- |
| **Native XLM SAC Contract** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | [View Contract](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| **Circle USDC Testnet SAC** | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` | [View Contract](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |
| **FeeBump x402 Tx #1** (`0.05 XLM`, `GET /api/v1/ledger/pulse`) | `f4d0c5e3dd2a289a8f9b2727ff32371a5237d34224babab5bcb11dc3465c5956` | [View Tx](https://stellar.expert/explorer/testnet/tx/f4d0c5e3dd2a289a8f9b2727ff32371a5237d34224babab5bcb11dc3465c5956) |
| **FeeBump x402 Tx #2** (`0.02 XLM`, `GET /api/v1/agent/alpha`) | `2cbc20e7daeb7139236089f51b19ad71628d04bbdd9feb085140ccb25e46cf69` | [View Tx](https://stellar.expert/explorer/testnet/tx/2cbc20e7daeb7139236089f51b19ad71628d04bbdd9feb085140ccb25e46cf69) |
| **FeeBump x402 Tx #3** (`0.10 XLM`, `POST /api/v1/xdr/audit`) | `66f3e38ebaf5f39c93c81fb2d440fe322218ed1b043a3803620a089b8b18f04b` | [View Tx](https://stellar.expert/explorer/testnet/tx/66f3e38ebaf5f39c93c81fb2d440fe322218ed1b043a3803620a089b8b18f04b) |
| **AI Agent** (`-0.17 XLM` exact, **`0` stroops gas**) | `GACKPXXAYZUDJ4CMYXHY45XQTBZNINBVXSTH73HNRQYQWXDJQN22E4ID` | [View Account](https://stellar.expert/explorer/testnet/account/GACKPXXAYZUDJ4CMYXHY45XQTBZNINBVXSTH73HNRQYQWXDJQN22E4ID) |
| **Facilitator Channel** (**`0` stroops gas**, sequence only) | `GDKGFSYXIX5AFAKRWFV75GLZC4VNX7GTMW4QB6DWOEV6HNOFU4MBEDGG` | [View Account](https://stellar.expert/explorer/testnet/account/GDKGFSYXIX5AFAKRWFV75GLZC4VNX7GTMW4QB6DWOEV6HNOFU4MBEDGG) |
| **FeeBump Sponsor** (`-0.0031587 XLM` = `31,587` stroops fees) | `GCKF7HCGXGVFC5GY3LFH7T3UW2A3GAVTEVDGJ6Q4DLV4XPJFLNBGCRBK` | [View Account](https://stellar.expert/explorer/testnet/account/GCKF7HCGXGVFC5GY3LFH7T3UW2A3GAVTEVDGJ6Q4DLV4XPJFLNBGCRBK) |
| **API Merchant** (`+0.17 XLM` exact) | `GBP6EJWTBXD5OYYPPXR4JB3ELDGMB3USRZ6S5JLRCSRGEPJZJTOM5MAD` | [View Account](https://stellar.expert/explorer/testnet/account/GBP6EJWTBXD5OYYPPXR4JB3ELDGMB3USRZ6S5JLRCSRGEPJZJTOM5MAD) |

---

## Why OrbitGuard-402 Matters

In Stellar's **x402** HTTP-native micropayment flow, autonomous AI agents pay APIs by signing Soroban authorization entries (`HashIdPreimage`) while a Facilitator wraps the signed entry and sponsors network gas.

Standard SEP-43 Ed25519 signers (e.g. `basicNodeSigner` / `createEd25519Signer`) **blindly sign any `HashIdPreimage` XDR** passed to `signAuthEntry()`. If an AI agent interacts with a compromised or misconfigured `402 Payment Required` endpoint, blind signing exposes the wallet to:

1. **Hidden nested sub-invocations** piggybacked inside a small Soroban authorization tree
2. **Over-budget or rogue price spikes** (`50 XLM` demanded for a `0.05 XLM` call)
3. **Excessively long ledger expiration TTLs** creating hours-long replay windows
4. **CAP-71 V2 address spoofing** or cross-network Mainnet signature phishing
5. **Unauthorized SEP-41 asset contracts** or non-transfer contract calls (`approve`, arbitrary host functions)

## Architecture

```text
  AI Agent / MCP Client / CLI (Claude, Cursor, Antigravity)
              │  1. GET /api/v1/ledger/pulse
              ▼
  HTTP 402 Paywall Gateway (src/gateway/paywallMiddleware.js)
              │  2. HTTP 402 + PAYMENT-REQUIRED (CAIP-2 stellar:testnet, areFeesSponsored: true)
              ▼
  @x402/stellar ExactStellarScheme (Soroban Simulation -> CAP-71 V2 Preimage)
              │  3. Raw base64 HashIdPreimage XDR
              ▼
  ┌──────────────────────────────────────────────────────────────────────┐
  │  OrbitGuard-402 Signer Firewall (src/guard/)                         │
  │  • Decodes V1 & CAP-71 V2 (SorobanAuthorizationWithAddress) XDR      │
  │  • Rule 1: Network ID check        • Rule 5: Asset SAC allowlist     │
  │  • Rule 2: Nonce replay guard      • Rule 6: Recipient policy        │
  │  • Rule 3: Zero sub-invocations    • Rule 7: Per-tx & rolling caps   │
  │  • Rule 4: SEP-41 transfer +       • Rule 8: Max ledger TTL bound    │
  │            CAP-71 address binding                                    │
  └──────────────────────────────────────────────────────────────────────┘
              │  4. Signed Auth Entry ONLY if all 8 rules pass (else DENY + Audit Log)
              ▼
  Self-Hosted FeeBump Facilitator (src/facilitator/facilitatorService.js)
              │  5. Facilitator signs sequence channel; FeeBumpSponsor pays 100% gas!
              ▼
  HTTP 200 OK + PAYMENT-RESPONSE Receipt (verifiable on stellar.expert)
```

---

## Key Components

- **CAP-71 V2 + V1 Soroban XDR Inspector (`src/guard/xdrInspector.js`)**: Decodes raw `@stellar/stellar-sdk` v17 `xdr.HashIdPreimage` (`envelopeTypeSorobanAuthorization` & 2026 CAP-71 `envelopeTypeSorobanAuthorizationWithAddress`), traverses nested `subInvocations`, and extracts SEP-41 `transfer(from, to, amount)` semantics.
- **Drop-In Guarded SEP-43 Signer (`src/guard/guardedSigner.js`)**: Wraps any `ClientStellarSigner` for `@x402/stellar`, enforces all 8 deterministic rules, disables raw full-transaction signing by default, and maintains a full audit trail.
- **Decoupled `FeeBumpTransaction` x402 v2 Facilitator (`src/facilitator/facilitatorService.js`)**: Exposes `/facilitator/supported`, `/verify`, `/settle`, and `/settlements` with `areFeesSponsored: true` and separate `feeBumpSigner` so neither the AI agent nor the sequence-channel signer spends gas.
- **4 Live x402-Protected Endpoints (`src/gateway/paywallMiddleware.js`)**:
  - `GET /api/v1/ledger/pulse` (`0.05 XLM`) — live Soroban RPC health + Horizon fee telemetry
  - `GET /api/v1/agent/alpha` (`0.02 XLM`) — live Stellar Testnet account & SAC balance inspector
  - `POST /api/v1/xdr/audit` (`0.10 XLM`) — paid Soroban `HashIdPreimage` XDR structural auditor
  - `GET /api/v1/demo/overcharge` (`50.00 XLM`) — simulated rogue endpoint for 1-click firewall testing
- **Native MCP Server (`src/mcp/server.js`) & CLI (`bin/orbitguard.mjs`)**: Pure stdio JSON-RPC 2.0 MCP server (5 tools) + standalone CLI (`npm run cli -- inspect <xdr>` / `health` / `policy`). See [`AGENTS.md`](./AGENTS.md) for AI-agent integration.
- **Interactive Mission Control UI (`public/index.html`) + Static Live Verifier (`docs/index.html`)**.

---

## How to Run

**Requirements:** Node.js `>= 22.12.0` (zero Rust/Cargo or mainnet funds required).

```bash
# 1. Clone and install
git clone https://github.com/YUELHE/orbitguard-x402.git
cd orbitguard-x402
npm install

# 2. Run full test suite (9/9 tests: CAP-71 V2 + V1, 8 firewall rules, FeeBump, 402, MCP, CLI)
npm test

# 3. Run live Stellar Testnet 4-wallet FeeBump E2E proof
#    (auto-funds Agent, Facilitator, FeeBumpSponsor & Merchant via Friendbot,
#     settles 3 real x402 calls on Testnet, verifies 0-gas Agent & Facilitator,
#     blocks 4 adversarial XDR payloads, and writes TESTNET_PROOFS.json)
npm run testnet:e2e

# 4. Launch interactive Mission Control UI + Facilitator + Paid APIs
npm start
# Open http://127.0.0.1:4020

# 5. CLI & MCP Server
npm run cli -- health
npm run cli -- policy
npm run mcp
```

## License

MIT — see [`LICENSE`](./LICENSE).
