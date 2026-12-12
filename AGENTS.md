# AGENTS.md — OrbitGuard-402

This repository is engineered to be natively usable and verifiable by both human judges and autonomous AI coding/payment agents.

## Project Summary

**OrbitGuard-402** is a cryptographic **Soroban Authorization-Entry Firewall**, **Fee-Sponsored x402 v2 Facilitator**, **HTTP `402 Payment Required` Paywalled API Gateway**, and **Model Context Protocol (MCP) Server** built on **Stellar (`@stellar/stellar-sdk` v17 + `@x402/stellar` v2)**.

It solves the core safety problem of agentic commerce on Stellar: standard SEP-43 Ed25519 signers blindly sign any `HashIdPreimage` XDR handed to them. `OrbitGuard-402` decodes the raw `xdr.HashIdPreimage` (`envelopeTypeSorobanAuthorization`) **before** signing and enforces 8 deterministic firewall rules:

1. **Network ID Verification** (`NETWORK_ID_MISMATCH`) — prevents cross-network signature phishing.
2. **Nonce Replay Protection** (`NONCE_REPLAY`) — rejects duplicate Soroban authorization nonces.
3. **Zero Hidden Sub-Invocations** (`HIDDEN_SUB_INVOCATION`) — inspects the full `SorobanAuthorizedInvocation` tree and blocks piggybacked contract drains.
4. **Strict SEP-41 `transfer(from, to, amount)` Enforcement** (`NON_TRANSFER_INVOCATION`) — blocks arbitrary contract calls.
5. **Payer Binding** (`PAYER_MISMATCH`) — guarantees `from === signer.address`.
6. **Asset Contract Allowlist** (`UNAPPROVED_ASSET`) — restricts signing to approved SEP-41 contracts (Native XLM SAC, Circle USDC SAC, etc.).
7. **Recipient Allowlist / Blocklist** (`BLOCKED_RECIPIENT` / `UNAPPROVED_RECIPIENT`).
8. **Per-Tx Cap, Rolling Window Budget Cap & Ledger Expiration TTL Bound** (`PER_TX_CAP_EXCEEDED`, `WINDOW_BUDGET_EXCEEDED`, `ALREADY_EXPIRED_AUTH`, `EXPIRATION_TTL_TOO_LONG`).

## Quick Commands (For Humans & AI Agents)

```bash
# 1. Install dependencies (Node.js >= 22.12 required)
npm install

# 2. Run unit & integration test suite (no network keys needed)
npm test

# 3. Run full live Stellar Testnet E2E proof (auto-funds 3 fresh wallets via Friendbot,
#    executes real fee-sponsored Soroban SAC x402 settlements, verifies 0-gas agent spend,
#    runs 4 firewall attack blocks, and writes TESTNET_PROOFS.json)
npm run testnet:e2e

# 4. Launch interactive Mission Control Web UI + Facilitator + Paid APIs on http://127.0.0.1:4020
npm start

# 5. Launch stdio Model Context Protocol (MCP) Server for Claude / Antigravity / Cursor
npm run mcp

# 6. Run standalone CLI for Soroban RPC health, active policy, or raw XDR auditing
npm run cli -- health
npm run cli -- policy
npm run cli -- inspect <base64-preimage-xdr>
```

## MCP Server Configuration

Add to any MCP client (`claude_desktop_config.json`, Cursor, Antigravity):

```json
{
  "mcpServers": {
    "orbitguard-x402": {
      "command": "node",
      "args": ["src/mcp/server.js"],
      "env": {
        "STELLAR_NETWORK": "stellar:testnet",
        "AUTO_FUND_TESTNET": "true",
        "MAX_PER_TX_STROOPS": "5000000",
        "MAX_WINDOW_BUDGET_STROOPS": "25000000"
      }
    }
  }
}
```

### Exposed MCP Tools
- `orbitguard_policy_status` — inspect active spending policy, remaining rolling budget, and allow/deny counters.
- `orbitguard_update_policy` — dynamically update per-tx caps, rolling budget caps, max ledger TTL, and recipient allowlists/blocklists.
- `orbitguard_inspect_xdr` — decode and dry-run audit any base64 Soroban `HashIdPreimage` XDR without signing.
- `orbitguard_fetch_402` — autonomously call an HTTP `402 Payment Required` endpoint on Stellar with firewall protection and gasless Facilitator settlement.
- `orbitguard_receipts` — retrieve verified on-chain Stellar receipts (with `stellar.expert` URLs) and firewall audit entries.

## Repository Map

- `src/guard/xdrInspector.js` — pure `@stellar/stellar-sdk` v17 `HashIdPreimage` XDR decoder & sub-invocation tree counter.
- `src/guard/policyEngine.js` — deterministic 8-rule spending firewall & audit trail.
- `src/guard/guardedSigner.js` — drop-in SEP-43 `ClientStellarSigner` wrapper for `@x402/stellar`.
- `src/facilitator/facilitatorService.js` — x402 v2 Fee-Sponsored Facilitator (`/facilitator/supported`, `/verify`, `/settle`).
- `src/gateway/paywallMiddleware.js` — HTTP `402 Payment Required` middleware & 4 live Stellar endpoints.
- `src/agent/guardedFetch.js` — autonomous x402 HTTP fetch client (`x402Client` + `x402HTTPClient` + `ExactStellarScheme`).
- `src/mcp/server.js` — stdio JSON-RPC 2.0 MCP server.
- `src/server.js` & `public/index.html` — Mission Control dashboard & control API.
- `scripts/run_testnet_e2e.mjs` — reproducible live Stellar Testnet verification script.
- `TESTNET_PROOFS.json` — verified live Stellar Testnet contract IDs, accounts, and transaction hashes.
