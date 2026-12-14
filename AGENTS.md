# AGENTS.md — OrbitGuard-402

This repository is designed for both human reviewers and autonomous AI coding/payment agents on **Stellar (`stellar:testnet` / `stellar:pubnet`)**.

## Baseline vs. Official Submission-Window Additions (`Stellar Hacks: Full Orbit`)

- **Pre-Submission Baseline (`v0.1.0-pre-hackathon-baseline`, Dec 12, 2026 — commits `d78e26f`..`4f4693a`)**:
  - Core CAP-71 V2 + V1 Soroban XDR Inspector (`src/guard/xdrInspector.js`), 8-rule Policy Engine (`src/guard/policyEngine.js`), Guarded SEP-43 Signer (`src/guard/guardedSigner.js`), basic FeeBump x402 Facilitator, 4 paid APIs, 5-tool MCP server, and initial Mission Control UI.
- **Built Strictly During Official Submission Window (`Dec 15, 2026+`, commits after `v0.1.0-pre-hackathon-baseline`)**:
  1. **Atomic Persistent State Store (`src/storage/stateStore.js`)**: persists rolling spend windows, seen Soroban nonces (cross-restart replay defense), multi-agent sessions, approval tickets, receipts, and audit logs.
  2. **Multi-Agent Scoped Session Policies & Kill-Switch (`src/sessions/sessionManager.js`)**: least-privilege per-agent path prefixes, auto-approve ceilings, escalation tiers, rolling session budgets, and instant revocation.
  3. **Human-in-the-Loop Escalation Approval Queue (`src/approvals/approvalQueue.js`)**: borderline payments pause with `0` signatures created (`HTTP 202 PENDING_HUMAN_APPROVAL`) until an operator clicks Approve & Settle or Reject.
  4. **Zero-Code-Change Guarded x402 Reverse Proxy (`src/proxy/x402ReverseProxy.js`)**: language-agnostic `/proxy?target=<url>` endpoint so any `curl`, Python, Go, or Rust AI agent can safely pay Stellar x402 APIs without importing `@x402/stellar`.
  5. **Zero-Trust On-Chain Stellar Receipt & FeeBump Verifier (`src/verifier/receiptVerifier.js`)**: independently queries live Stellar Horizon & Soroban RPC to cryptographically verify `FeeBumpTransaction` gas sponsorship and exact SEP-41 SAC `transfer(from, to, amount)` settlement.
  6. **Live SDEX Multi-Asset Pricer (`src/pricing/sdexPricer.js`)**: quotes USD-priced endpoints across Native XLM SAC and Circle USDC SAC using live Horizon `/order_book`.
  7. **Expanded 8-Tool MCP Server, Extended CLI (`verify-tx`, `quote`), Mission Control v2 UI, 14+ Automated Tests, and Fresh Dec 15+ On-Chain Testnet Proofs (`TESTNET_PROOFS_FULL_ORBIT.json`)**.

## Quick Commands (For Humans & AI Agents)

```bash
# 1. Install (Node.js >= 22.12.0; zero Rust/Cargo or mainnet funds required)
npm install

# 2. Run all 14 unit & integration tests
npm test

# 3. Run the Dec 15+ Full Orbit live Stellar Testnet E2E proof:
#    - Auto-funds 4 fresh Testnet wallets (Agent, Facilitator, FeeBumpSponsor, Merchant)
#    - Settles live Session Auto-Approve + Reverse Proxy + Human-Approved Escalation txs
#    - Tests instant Session Kill-Switch (HTTP 403 SESSION_REVOKED)
#    - Verifies all 3 live FeeBump txs against live Horizon + Soroban RPC
npm run full-orbit:e2e

# 4. Launch Mission Control v2 + Reverse Proxy + Paid APIs on http://127.0.0.1:4020
npm start

# 5. Standalone CLI commands
npm run cli -- health
npm run cli -- policy
npm run cli -- quote 0.05
npm run cli -- verify-tx <64-hex-tx-hash> --require-feebump
npm run cli -- inspect <base64-preimage-xdr>

# 6. Stdio MCP Server (8 tools)
npm run mcp
```

## Zero-Code Reverse Proxy Example (Works from `curl` / Python / Any Language)

```bash
# Auto-approved under research-agent (0.02 XLM <= 0.06 XLM cap) -> HTTP 200 + X-OrbitGuard-Tx-Hash
curl -i -H "X-OrbitGuard-Session: research-agent" \
  "http://127.0.0.1:4020/proxy?target=http%3A%2F%2F127.0.0.1%3A4020%2Fapi%2Fv1%2Fagent%2Falpha"

# Escalated to Human Approval (0.10 XLM > 0.06 XLM cap) -> HTTP 202 PENDING_HUMAN_APPROVAL
curl -i -X POST -H "Content-Type: application/json" -H "X-OrbitGuard-Session: research-agent" \
  -d '{}' "http://127.0.0.1:4020/proxy?target=http%3A%2F%2F127.0.0.1%3A4020%2Fapi%2Fv1%2Fxdr%2Faudit"
```

## MCP Server Configuration (8 Exposed Tools)

```json
{
  "mcpServers": {
    "orbitguard-x402": {
      "command": "node",
      "args": ["src/mcp/server.js"],
      "env": {
        "STELLAR_NETWORK": "stellar:testnet",
        "AUTO_FUND_TESTNET": "true"
      }
    }
  }
}
```

Tools: `orbitguard_policy_status`, `orbitguard_update_policy`, `orbitguard_inspect_xdr`, `orbitguard_fetch_402`, `orbitguard_receipts`, `orbitguard_sessions`, `orbitguard_approvals`, `orbitguard_verify_tx`.
