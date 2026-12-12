# OrbitGuard-402

**Cryptographic Soroban Authorization-Entry Firewall, Fee-Sponsored x402 v2 Facilitator, Paywalled API Gateway & MCP Server for Autonomous AI Agents on Stellar.**

Built for **Stellar Hacks: Full Orbit (2026)** on top of **`@stellar/stellar-sdk` v17**, **`@x402/stellar` v2**, **CAP-71 V2 Soroban Authorization Preimages**, **SEP-41 Stellar Asset Contracts (SAC)**, **SEP-43 Signers**, and **Model Context Protocol (MCP)**.

---

## Verified Live Stellar Testnet Proofs

All proofs below were executed live on **Stellar Testnet (`stellar:testnet`)** using `npm run testnet:e2e` and saved in [`TESTNET_PROOFS.json`](./TESTNET_PROOFS.json):

| Artifact | Value | Stellar Expert Verification |
| :--- | :--- | :--- |
| **Native XLM SAC Contract** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | [View Contract](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| **Circle USDC Testnet SAC** | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` | [View Contract](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |
| **x402 Settlement #1** (`0.05 XLM`, `GET /api/v1/ledger/pulse`) | `85b08aca16a7fcd1bb7cead1f32325f9e28ed4a96452d141ae7538d724577bb8` | [View Tx on Stellar Expert](https://stellar.expert/explorer/testnet/tx/85b08aca16a7fcd1bb7cead1f32325f9e28ed4a96452d141ae7538d724577bb8) |
| **x402 Settlement #2** (`0.02 XLM`, `GET /api/v1/agent/alpha`) | `080a36f6b3db2e705a297e62a595d80ba2e3f811c4b9411a1f78e2c8eebdd4c3` | [View Tx on Stellar Expert](https://stellar.expert/explorer/testnet/tx/080a36f6b3db2e705a297e62a595d80ba2e3f811c4b9411a1f78e2c8eebdd4c3) |
| **AI Agent Account** (paid exact `0.07 XLM`, **`0` stroops gas**) | `GDNBBXBEF5SEHQBACTZEPCG6G7BVRPFJJMRMF7MHIPMFGNEYOE2FCR7N` | [View Account](https://stellar.expert/explorer/testnet/account/GDNBBXBEF5SEHQBACTZEPCG6G7BVRPFJJMRMF7MHIPMFGNEYOE2FCR7N) |
| **Facilitator Sponsor** (sponsored `20,860 stroops` Soroban fees) | `GCIIGZWJFOEDFOOHX4R2ANTW5ORRUSSL62XN72ETXVFPEAACINGUZT7T` | [View Account](https://stellar.expert/explorer/testnet/account/GCIIGZWJFOEDFOOHX4R2ANTW5ORRUSSL62XN72ETXVFPEAACINGUZT7T) |
| **API Merchant** (received exact `0.07 XLM`) | `GBWP6IZK7RK73FR3LLB45TS5J4RWT57WATMVMPHNYOEQLDOW4RBAWGLG` | [View Account](https://stellar.expert/explorer/testnet/account/GBWP6IZK7RK73FR3LLB45TS5J4RWT57WATMVMPHNYOEQLDOW4RBAWGLG) |

---

## The Problem OrbitGuard-402 Solves

In Stellar's **x402** HTTP-native micropayment flow, autonomous AI agents pay APIs by signing Soroban authorization entries (`HashIdPreimage`) instead of full transactions, while a Facilitator wraps the signed entry and sponsors network gas.

However, standard SEP-43 Ed25519 signers (such as `basicNodeSigner` / `createEd25519Signer`) **blindly sign any `HashIdPreimage` XDR** passed to `signAuthEntry()`. If an AI agent interacts with a compromised or malicious `402 Payment Required` endpoint, blind signing exposes the agent's wallet to:

- **Hidden nested sub-invocations** piggybacked inside a small Soroban authorization tree
- **Over-budget or rogue price spikes** (`50 XLM` demanded for a `0.05 XLM` call)
- **Excessively long ledger expiration TTLs** creating hours-long signature replay windows
- **Cross-network phishing** (signing Mainnet `networkId` preimages from a Testnet agent)
- **Unauthorized SEP-41 asset contracts** or blocked recipients

## Architecture

```text
  AI Agent / MCP Client (Claude, Cursor, Antigravity)
              │  1. GET /api/v1/ledger/pulse
              ▼
  HTTP 402 Paywall Gateway (src/gateway/paywallMiddleware.js)
              │  2. HTTP 402 + PAYMENT-REQUIRED (CAIP-2 stellar:testnet, areFeesSponsored: true)
              ▼
  @x402/stellar ExactStellarScheme (Soroban Simulation)
              │  3. Raw base64 CAP-71 HashIdPreimage XDR
              ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │  OrbitGuard-402 Signer Firewall (src/guard/)                        │
  │  • Decodes V1 & CAP-71 V2 (SorobanAuthorizationWithAddress) XDR     │
  │  • Rule 1: Network ID check        • Rule 5: Asset allowlist        │
  │  • Rule 2: Nonce replay guard      • Rule 6: Recipient policy       │
  │  • Rule 3: Zero sub-invocations    • Rule 7: Per-tx & rolling caps  │
  │  • Rule 4: SEP-41 transfer +       • Rule 8: Max ledger TTL bound   │
  │            CAP-71 address binding                                   │
  └─────────────────────────────────────────────────────────────────────┘
              │  4. Signed Auth Entry ONLY if all 8 rules pass (else DENY + Audit Log)
              ▼
  Self-Hosted x402 Facilitator (src/facilitator/facilitatorService.js)
              │  5. Verifies + sponsors Soroban resource/inclusion gas -> Stellar Testnet
              ▼
  HTTP 200 OK + PAYMENT-RESPONSE Receipt (verifiable on stellar.expert)
```

---

## Key Features

- **CAP-71 V2 + V1 Soroban XDR Inspector (`src/guard/xdrInspector.js`)**: Parses raw `xdr.HashIdPreimage` (`envelopeTypeSorobanAuthorization` and 2026 CAP-71 `envelopeTypeSorobanAuthorizationWithAddress`) using `@stellar/stellar-sdk` v17, recursively traverses `subInvocations`, and extracts SEP-41 `transfer(from, to, amount)` semantics.
- **Drop-In Guarded SEP-43 Signer (`src/guard/guardedSigner.js`)**: Wraps any `ClientStellarSigner` for `@x402/stellar` with 8 deterministic firewall rules, disables raw full-transaction signing by default, and logs every `ALLOW` / `DENY` decision.
- **Self-Hosted Gasless x402 v2 Facilitator (`src/facilitator/facilitatorService.js`)**: Exposes `/facilitator/supported`, `/facilitator/verify`, `/facilitator/settle`, and `/facilitator/settlements` with full Soroban fee sponsorship (`areFeesSponsored: true`, optional `feeBumpSigner`).
- **4 Live x402-Protected Endpoints (`src/gateway/paywallMiddleware.js`)**:
  - `GET /api/v1/ledger/pulse` (`0.05 XLM`) — live Soroban RPC health + Horizon fee telemetry
  - `GET /api/v1/agent/alpha` (`0.02 XLM`) — live Stellar Testnet account & SAC balance inspector
  - `POST /api/v1/xdr/audit` (`0.10 XLM`) — paid Soroban `HashIdPreimage` XDR structural auditor
  - `GET /api/v1/demo/overcharge` (`50.00 XLM`) — simulated rogue endpoint for 1-click firewall testing
- **Native MCP Server (`src/mcp/server.js`)**: Pure stdio JSON-RPC 2.0 Model Context Protocol server exposing 5 tools (`orbitguard_fetch_402`, `orbitguard_inspect_xdr`, `orbitguard_policy_status`, `orbitguard_update_policy`, `orbitguard_receipts`). See [`AGENTS.md`](./AGENTS.md) for direct AI-agent setup.
- **Interactive Mission Control Dashboard (`public/index.html`)**: Trigger real Stellar Testnet gasless settlements, edit spending caps live, run 4 adversarial Soroban XDR firewall drills, and click straight through to `stellar.expert` receipts.

---

## How to Run

**Requirements:** Node.js `>= 22.12.0` (no local Rust/Cargo or funded mainnet wallet required).

```bash
# 1. Clone and install dependencies
git clone https://github.com/YUELHE/orbitguard-x402.git
cd orbitguard-x402
npm install

# 2. Run unit & integration tests (XDR inspector, 8 firewall rules, 402 headers, MCP JSON-RPC)
npm test

# 3. Run the live Stellar Testnet E2E proof (auto-funds 3 fresh wallets via Friendbot,
#    settles 2 real fee-sponsored Soroban SAC x402 payments on Testnet, verifies 0-gas
#    agent spend, blocks 4 adversarial XDR payloads, and outputs TESTNET_PROOFS.json)
npm run testnet:e2e

# 4. Start the interactive Mission Control UI + Facilitator + Paywalled APIs
npm start
# Open http://127.0.0.1:4020 in your browser

# 5. (Optional) Start the stdio MCP Server for AI agents
npm run mcp
```

## License

MIT — see [`LICENSE`](./LICENSE).
