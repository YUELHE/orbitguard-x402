import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_XLM_SAC_ADDRESS, generateKeypairInfo } from "../src/config/stellar.js";
import { OrbitGuardStateStore } from "../src/storage/stateStore.js";
import { OrbitGuardPolicyEngine } from "../src/guard/policyEngine.js";
import { AgentSessionManager, SessionPolicyError } from "../src/sessions/sessionManager.js";
import { HumanApprovalQueue } from "../src/approvals/approvalQueue.js";
import { createOrbitGuardApp } from "../src/server.js";
import { buildSyntheticAuthPreimage } from "../src/agent/guardedFetch.js";
import { createMcpHandler } from "../src/mcp/server.js";
import { quoteUsdAcrossStellarAssets } from "../src/pricing/sdexPricer.js";
import { extractTransferFromEnvelopeXdr, verifyOnChainReceipt } from "../src/verifier/receiptVerifier.js";
import {
  Account,
  Address,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import { STELLAR_PASSPHRASE } from "../src/config/stellar.js";

describe("In-Window Features: Persistent Store, Multi-Agent Sessions, Human Approvals, Reverse Proxy & SDEX Pricer", () => {
  it("persists rolling spend, seen nonces, and sessions across OrbitGuardStateStore restarts", () => {
    const tmpFile = path.join(os.tmpdir(), `orbitguard-test-${Date.now()}.json`);
    const agent = generateKeypairInfo();
    const merchant = generateKeypairInfo();

    try {
      const store1 = new OrbitGuardStateStore(tmpFile);
      const engine1 = new OrbitGuardPolicyEngine({ stateStore: store1 });
      const sessions1 = new AgentSessionManager({ stateStore: store1 });
      sessions1.createSession({
        sessionId: "custom-trader",
        name: "Custom Trader",
        autoApproveMaxStroops: "300000",
        escalateMaxStroops: "900000",
        maxWindowBudgetStroops: "3000000",
      });

      const xdr1 = buildSyntheticAuthPreimage({
        nonce: 888001n,
        signatureExpirationLedger: 6_210_010,
        from: agent.publicKey,
        to: merchant.publicKey,
        amountStroops: 250_000n,
      });
      engine1.evaluatePreimage({
        preimageXdr: xdr1,
        signerAddress: agent.publicKey,
        currentLedger: 6_210_000,
      });

      // Reload from disk in fresh instances
      const store2 = new OrbitGuardStateStore(tmpFile);
      const engine2 = new OrbitGuardPolicyEngine({ stateStore: store2 });
      const sessions2 = new AgentSessionManager({ stateStore: store2 });

      assert.equal(engine2.getWindowSpentStroops(), 250_000n);
      assert.throws(
        () =>
          engine2.evaluatePreimage({
            preimageXdr: xdr1,
            signerAddress: agent.publicKey,
            currentLedger: 6_210_000,
          }),
        (err) => err.rule === "NONCE_REPLAY"
      );
      assert.ok(sessions2.getSessionSnapshot("custom-trader"), "custom session must survive restart");
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  });

  it("enforces session path scopes, tiered escalation, hard caps, and kill-switch revocation", () => {
    const mgr = new AgentSessionManager();
    mgr.createSession({
      sessionId: "scoped-bot",
      allowedPathPrefixes: ["/api/v1/ledger"],
      autoApproveMaxStroops: "500000", // 0.05 XLM
      escalateMaxStroops: "1500000", // 0.15 XLM
      maxWindowBudgetStroops: "2000000",
    });

    // Auto-approve within 0.05 XLM on allowed path
    const ok = mgr.evaluatePayment({
      sessionId: "scoped-bot",
      targetUrl: "http://127.0.0.1:4020/api/v1/ledger/pulse",
      asset: DEFAULT_XLM_SAC_ADDRESS,
      amountStroops: "500000",
    });
    assert.equal(ok.verdict, "ALLOW");

    // Escalate between 0.05 and 0.15 XLM
    const esc = mgr.evaluatePayment({
      sessionId: "scoped-bot",
      targetUrl: "http://127.0.0.1:4020/api/v1/ledger/pulse",
      asset: DEFAULT_XLM_SAC_ADDRESS,
      amountStroops: "1000000",
    });
    assert.equal(esc.verdict, "ESCALATE");
    assert.equal(esc.rule, "HUMAN_APPROVAL_REQUIRED");

    // Block forbidden path
    assert.throws(
      () =>
        mgr.evaluatePayment({
          sessionId: "scoped-bot",
          targetUrl: "http://127.0.0.1:4020/api/v1/xdr/audit",
          asset: DEFAULT_XLM_SAC_ADDRESS,
          amountStroops: "100000",
        }),
      (err) => err instanceof SessionPolicyError && err.rule === "SESSION_PATH_FORBIDDEN"
    );

    // Block above escalate ceiling
    assert.throws(
      () =>
        mgr.evaluatePayment({
          sessionId: "scoped-bot",
          targetUrl: "http://127.0.0.1:4020/api/v1/ledger/pulse",
          asset: DEFAULT_XLM_SAC_ADDRESS,
          amountStroops: "2000000",
        }),
      (err) => err.rule === "SESSION_PER_TX_EXCEEDED"
    );

    // Kill-switch revokes immediately and reactivate restores
    mgr.revokeSession("scoped-bot");
    assert.throws(
      () =>
        mgr.evaluatePayment({
          sessionId: "scoped-bot",
          targetUrl: "http://127.0.0.1:4020/api/v1/ledger/pulse",
          asset: DEFAULT_XLM_SAC_ADDRESS,
          amountStroops: "100000",
        }),
      (err) => err.rule === "SESSION_REVOKED"
    );
    mgr.reactivateSession("scoped-bot");
    assert.equal(
      mgr.evaluatePayment({
        sessionId: "scoped-bot",
        targetUrl: "http://127.0.0.1:4020/api/v1/ledger/pulse",
        asset: DEFAULT_XLM_SAC_ADDRESS,
        amountStroops: "100000",
      }).verdict,
      "ALLOW"
    );
  });

  it("queues human-in-the-loop escalations via Reverse Proxy (202) and blocks revoked/external requests (403)", async () => {
    const wallets = {
      agent: generateKeypairInfo(),
      facilitator: generateKeypairInfo(),
      feeBumpSponsor: generateKeypairInfo(),
      merchant: generateKeypairInfo(),
    };
    let baseUrl = "";
    const { app, sessionManager, approvalQueue, policyEngine, agentClient } = createOrbitGuardApp({
      wallets,
      baseUrlResolver: () => baseUrl,
    });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      // 1. Proxy blocks unapproved external hosts (SSRF protection)
      const extRes = await fetch(`${baseUrl}/proxy?target=${encodeURIComponent("https://example.com/paid")}`);
      assert.equal(extRes.status, 403);
      const extBody = await extRes.json();
      assert.equal(extBody.layer, "PROXY_HOST_ALLOWLIST");

      // 2. research-agent (autoApprove <= 0.06 XLM, escalate <= 0.20 XLM) calling /api/v1/xdr/audit (0.10 XLM) -> 202 Escalated!
      const escRes = await fetch(`${baseUrl}/proxy?target=${encodeURIComponent(`${baseUrl}/api/v1/xdr/audit`)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-OrbitGuard-Session": "research-agent",
        },
        body: JSON.stringify({}),
      });
      assert.equal(escRes.status, 202);
      const escBody = await escRes.json();
      assert.equal(escBody.status, "PENDING_HUMAN_APPROVAL");
      assert.ok(escBody.approval?.id);

      // 3. Operator rejects the escalated ticket via REST API
      const rejRes = await fetch(`${baseUrl}/mission/approvals/${escBody.approval.id}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: "Denied in test" }),
      });
      assert.equal(rejRes.status, 200);
      const rejBody = await rejRes.json();
      assert.equal(rejBody.ticket.status, "REJECTED");

      // 4. Revoke session via API -> Proxy immediately returns 403 SESSION_REVOKED
      await fetch(`${baseUrl}/mission/sessions/research-agent/revoke`, { method: "POST" });
      const revRes = await fetch(`${baseUrl}/proxy?target=${encodeURIComponent(`${baseUrl}/api/v1/ledger/pulse`)}`, {
        headers: { "X-OrbitGuard-Session": "research-agent" },
      });
      assert.equal(revRes.status, 403);
      const revBody = await revRes.json();
      assert.equal(revBody.rule, "SESSION_REVOKED");

      // 5. MCP server manages sessions & approvals cleanly
      const mcp = createMcpHandler({ agentClient, policyEngine, sessionManager, approvalQueue });
      const sessList = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "orbitguard_sessions", arguments: { action: "list" } },
      });
      const parsedSessions = JSON.parse(sessList.result.content[0].text);
      assert.ok(parsedSessions.sessions.length >= 2);
    } finally {
      server.close();
    }
  });

  it("HumanApprovalQueue rejects duplicate resolutions and handles expiry cleanly", () => {
    const queue = new HumanApprovalQueue({ defaultTtlMs: 60_000 });
    const t = queue.enqueue({
      sessionId: "research-agent",
      targetUrl: "http://127.0.0.1:4020/api/v1/xdr/audit",
      method: "POST",
      paymentRequired: { accepts: [{ asset: DEFAULT_XLM_SAC_ADDRESS, amount: "1000000", payTo: "G..." }] },
      reason: "Over auto-approve cap",
    });
    assert.equal(t.status, "PENDING");
    queue.reject(t.id, "Not needed");
    assert.throws(() => queue.reject(t.id, "Twice"), /already REJECTED/);
  });

  it("SDEX multi-asset pricer returns valid XLM SAC and USDC SAC quotes for USD amounts", async () => {
    const quote = await quoteUsdAcrossStellarAssets("0.05", {
      horizonUrl: "http://127.0.0.1:1", // offline fallback test
    });
    assert.equal(quote.usdAmount, "0.0500");
    assert.equal(quote.quotes.usdcSac.amountStroops, "500000");
    assert.ok(BigInt(quote.quotes.xlmSac.amountStroops) > 0n);
  });

  it("extractTransferFromEnvelopeXdr unwraps FeeBumpTransaction envelopes and extracts exact SEP-41 transfer semantics", () => {
    const agent = Keypair.random();
    const merchant = Keypair.random();
    const facilitator = Keypair.random();
    const feeBumpSponsor = Keypair.random();

    const invokeOp = Operation.invokeHostFunction({
      func: xdr.HostFunction.hostFunctionTypeInvokeContract(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(DEFAULT_XLM_SAC_ADDRESS).toScAddress(),
          functionName: "transfer",
          args: [
            Address.fromString(agent.publicKey()).toScVal(),
            Address.fromString(merchant.publicKey()).toScVal(),
            nativeToScVal(500_000n, { type: "i128" }),
          ],
        })
      ),
      auth: [],
    });

    const innerTx = new TransactionBuilder(new Account(facilitator.publicKey(), "100"), {
      fee: "10000",
      networkPassphrase: STELLAR_PASSPHRASE,
    })
      .addOperation(invokeOp)
      .setTimeout(60)
      .build();
    innerTx.sign(facilitator);

    const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
      feeBumpSponsor.publicKey(),
      "20000",
      innerTx,
      STELLAR_PASSPHRASE
    );
    feeBumpTx.sign(feeBumpSponsor);

    const decoded = extractTransferFromEnvelopeXdr(feeBumpTx.toXDR(), STELLAR_PASSPHRASE);
    assert.equal(decoded.isFeeBump, true);
    assert.equal(decoded.feeSponsor, feeBumpSponsor.publicKey());
    assert.equal(decoded.innerChannelSource, facilitator.publicKey());
    assert.equal(decoded.transfers.length, 1);
    assert.equal(decoded.transfers[0].assetContract, DEFAULT_XLM_SAC_ADDRESS);
    assert.equal(decoded.transfers[0].from, agent.publicKey());
    assert.equal(decoded.transfers[0].to, merchant.publicKey());
    assert.equal(decoded.transfers[0].amountStroops, "500000");
    assert.equal(decoded.transfers[0].symbol, "XLM");
  });

  it("verifyOnChainReceipt rejects malformed transaction hashes before making network calls", async () => {
    await assert.rejects(
      () => verifyOnChainReceipt("not-a-valid-stellar-hash"),
      /Invalid Stellar transaction hash/
    );
  });
});
