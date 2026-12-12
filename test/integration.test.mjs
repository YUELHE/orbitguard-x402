import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { generateKeypairInfo, DEFAULT_XLM_SAC_ADDRESS } from "../src/config/stellar.js";
import { createOrbitGuardApp } from "../src/server.js";
import { createMcpHandler } from "../src/mcp/server.js";
import { buildSyntheticAuthPreimage } from "../src/agent/guardedFetch.js";

describe("OrbitGuard-402 Gateway, Facilitator & MCP Protocol Integration", () => {
  it("returns valid x402 v2 402 Payment Required headers and exposes Facilitator /supported", async () => {
    const wallets = {
      agent: generateKeypairInfo(),
      facilitator: generateKeypairInfo(),
      merchant: generateKeypairInfo(),
    };
    const { app, policyEngine, agentClient } = createOrbitGuardApp({ wallets });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      // 1. Facilitator /supported
      const supRes = await fetch(`${baseUrl}/facilitator/supported`);
      assert.equal(supRes.status, 200);
      const sup = await supRes.json();
      assert.ok(Array.isArray(sup.kinds) && sup.kinds.length > 0);
      assert.equal(sup.kinds[0].scheme, "exact");
      assert.equal(sup.kinds[0].network, "stellar:testnet");
      assert.equal(sup.kinds[0].extra.areFeesSponsored, true);

      // 2. Unpaid call returns HTTP 402 + valid base64 PAYMENT-REQUIRED header
      const res402 = await fetch(`${baseUrl}/api/v1/ledger/pulse`);
      assert.equal(res402.status, 402);
      const header = res402.headers.get("payment-required");
      assert.ok(header, "PAYMENT-REQUIRED header must be present");
      const decoded = decodePaymentRequiredHeader(header);
      assert.equal(decoded.x402Version, 2);
      assert.equal(decoded.accepts[0].asset, DEFAULT_XLM_SAC_ADDRESS);
      assert.equal(decoded.accepts[0].payTo, wallets.merchant.publicKey);
      assert.equal(decoded.accepts[0].amount, "500000");

      // 3. MCP JSON-RPC Server exposes all 5 tools and audits hostile XDR
      const mcp = createMcpHandler({ agentClient, policyEngine });
      const initRes = await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });
      assert.equal(initRes.result.serverInfo.name, "orbitguard-x402-mcp");

      const listRes = await mcp.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      assert.equal(listRes.result.tools.length, 5);

      const hostileXdr = buildSyntheticAuthPreimage({
        signatureExpirationLedger: 6_300_000,
        from: wallets.agent.publicKey,
        to: wallets.merchant.publicKey,
        amountStroops: 99_000_000n, // exceeds 0.5 XLM cap
      });
      const inspectRes = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "orbitguard_inspect_xdr",
          arguments: { preimageXdr: hostileXdr, currentLedger: 6_200_000 },
        },
      });
      const parsed = JSON.parse(inspectRes.result.content[0].text);
      assert.equal(parsed.policyCheck.decision, "DENY");
      assert.equal(parsed.policyCheck.rule, "PER_TX_CAP_EXCEEDED");
    } finally {
      server.close();
    }
  });
});
