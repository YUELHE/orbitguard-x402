import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import {
  DEFAULT_XLM_SAC_ADDRESS,
  STELLAR_NETWORK,
  USDC_TESTNET_ADDRESS,
  explorerAccountUrl,
  explorerContractUrl,
  explorerTxUrl,
  formatStroops,
  fundWithFriendbot,
  generateKeypairInfo,
  getNativeBalanceStroops,
} from "../src/config/stellar.js";
import { createOrbitGuardApp } from "../src/server.js";
import { verifyOnChainReceipt } from "../src/verifier/receiptVerifier.js";
import { quoteUsdAcrossStellarAssets } from "../src/pricing/sdexPricer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROOFS_PATH = path.resolve(__dirname, "..", "TESTNET_PROOFS_FULL_ORBIT.json");
const DOCS_PROOFS_PATH = path.resolve(__dirname, "..", "docs", "TESTNET_PROOFS_FULL_ORBIT.json");

/**
 * Full Orbit Submission-Window (Dec 15, 2026+) End-to-End Live Stellar Testnet Proof Runner.
 * Proves all in-window additions live on Stellar Testnet:
 *  1. Scoped Multi-Agent Session Auto-Approval (`research-agent` -> 0.05 XLM)
 *  2. Zero-Code-Change Transparent Reverse Proxy (`GET /proxy?target=...` -> 0.02 XLM)
 *  3. Human-in-the-Loop Escalation Queue (`202 Pending` -> Operator Approve -> 0.10 XLM live settlement)
 *  4. Session Kill-Switch (`revokeSession` -> `403 SESSION_REVOKED`)
 *  5. Zero-Trust On-Chain `verifyOnChainReceipt` against live Horizon + Soroban RPC for all 3 txs
 *  6. Live Stellar Horizon SDEX Multi-Asset Quote
 */
async function main() {
  console.log("=== OrbitGuard-402 Full Orbit (In-Window Dec 15+) Live Stellar Testnet E2E ===\n");

  const wallets = {
    agent: generateKeypairInfo(),
    facilitator: generateKeypairInfo(),
    feeBumpSponsor: generateKeypairInfo(),
    merchant: generateKeypairInfo(),
  };

  console.log("1. Funding 4 fresh Stellar Testnet wallets via Friendbot...");
  await Promise.all([
    fundWithFriendbot(wallets.agent.publicKey),
    fundWithFriendbot(wallets.facilitator.publicKey),
    fundWithFriendbot(wallets.feeBumpSponsor.publicKey),
    fundWithFriendbot(wallets.merchant.publicKey),
  ]);
  await new Promise((r) => setTimeout(r, 2500));
  console.log("   Agent:           ", wallets.agent.publicKey);
  console.log("   Facilitator:     ", wallets.facilitator.publicKey);
  console.log("   FeeBump Sponsor: ", wallets.feeBumpSponsor.publicKey);
  console.log("   Merchant:        ", wallets.merchant.publicKey);

  let baseUrl = "";
  const { app } = createOrbitGuardApp({
    wallets,
    baseUrlResolver: () => baseUrl,
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  console.log(`\n2. Mission Control + Reverse Proxy + FeeBump Facilitator bound to ${baseUrl}`);

  try {
    const agentBalBefore = await getNativeBalanceStroops(wallets.agent.publicKey);
    const facBalBefore = await getNativeBalanceStroops(wallets.facilitator.publicKey);
    const bumpBalBefore = await getNativeBalanceStroops(wallets.feeBumpSponsor.publicKey);
    const merchBalBefore = await getNativeBalanceStroops(wallets.merchant.publicKey);

    // 1. Live Multi-Agent Scoped Session Auto-Approve (research-agent: <= 0.06 XLM auto-approves)
    console.log("\n3. [Session Auto-Approve] research-agent -> GET /api/v1/ledger/pulse (0.05 XLM)...");
    const call1Res = await fetch(`${baseUrl}/mission/agent/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpointPath: "/api/v1/ledger/pulse",
        method: "GET",
        sessionId: "research-agent",
      }),
    });
    const call1 = await call1Res.json();
    if (!call1.outcome?.paid) {
      console.error("   Call #1 debug:", JSON.stringify(call1, null, 2));
    }
    assert.equal(call1.outcome?.paid, true, "Session auto-approved payment #1 must settle");
    const tx1 = call1.outcome.receipt.transaction;
    console.log("   SETTLED Tx #1:", tx1);

    // 2. Live Zero-Code-Change Transparent Reverse Proxy (plain HTTP client -> /proxy?target=...)
    console.log("\n4. [Reverse Proxy] Plain HTTP client -> GET /proxy?target=.../api/v1/agent/alpha (0.02 XLM)...");
    const proxyRes = await fetch(
      `${baseUrl}/proxy?target=${encodeURIComponent(`${baseUrl}/api/v1/agent/alpha`)}`,
      { headers: { "X-OrbitGuard-Session": "research-agent" } }
    );
    assert.equal(proxyRes.status, 200, "Reverse proxy auto-approved call must return 200 OK");
    const tx2 = proxyRes.headers.get("x-orbitguard-tx-hash");
    assert.ok(tx2, "Reverse proxy must return X-OrbitGuard-Tx-Hash response header");
    console.log("   SETTLED Tx #2 (via /proxy):", tx2);

    // 3. Live Human-in-the-Loop Escalation Queue -> Operator Approve -> Live Testnet Settlement!
    console.log("\n5. [Human-in-the-Loop Escalation] research-agent -> POST /proxy?.../api/v1/xdr/audit (0.10 XLM > 0.06 XLM cap)...");
    const escRes = await fetch(
      `${baseUrl}/proxy?target=${encodeURIComponent(`${baseUrl}/api/v1/xdr/audit`)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-OrbitGuard-Session": "research-agent",
        },
        body: JSON.stringify({}),
      }
    );
    assert.equal(escRes.status, 202, "Over-auto-approve request must return 202 PENDING_HUMAN_APPROVAL");
    const escBody = await escRes.json();
    const approvalId = escBody.approval.id;
    console.log(`   ESCALATED -> HTTP 202 (Approval Ticket: ${approvalId}, 0 signatures created!)`);

    console.log(`   Operator clicking APPROVE on ticket ${approvalId}...`);
    const approveRes = await fetch(`${baseUrl}/mission/approvals/${approvalId}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: "Approved in Full Orbit live Testnet verification" }),
    });
    const approveBody = await approveRes.json();
    assert.equal(approveBody.ticket?.status, "APPROVED_AND_SETTLED", "Approved escalation must settle on Testnet");
    const tx3 = approveBody.result.receipt.transaction;
    console.log("   SETTLED Tx #3 (Human-Approved):", tx3);

    // 4. Instant Session Kill-Switch Verification
    console.log("\n6. [Session Kill-Switch] Revoking research-agent & testing proxy block...");
    await fetch(`${baseUrl}/mission/sessions/research-agent/revoke`, { method: "POST" });
    const killedRes = await fetch(
      `${baseUrl}/proxy?target=${encodeURIComponent(`${baseUrl}/api/v1/ledger/pulse`)}`,
      { headers: { "X-OrbitGuard-Session": "research-agent" } }
    );
    assert.equal(killedRes.status, 403, "Revoked session must be blocked with HTTP 403");
    const killedBody = await killedRes.json();
    assert.equal(killedBody.rule, "SESSION_REVOKED");
    console.log(`   BLOCKED: HTTP 403 [${killedBody.rule}]`);

    // 5. Zero-Trust On-Chain Cryptographic Receipt Verification against Live Horizon + Soroban RPC
    console.log("\n7. [Zero-Trust On-Chain Verifier] Independently verifying all 3 FeeBump txs via Horizon + Soroban RPC...");
    const expectedList = [
      { label: "Session Auto-Approve (0.05 XLM)", txHash: tx1, minAmountStroops: "500000" },
      { label: "Reverse Proxy (0.02 XLM)", txHash: tx2, minAmountStroops: "200000" },
      { label: "Human-Approved Escalation (0.10 XLM)", txHash: tx3, minAmountStroops: "1000000" },
    ];
    const verifications = [];
    for (const item of expectedList) {
      const report = await verifyOnChainReceipt(item.txHash, {
        requireFeeBump: true,
        asset: DEFAULT_XLM_SAC_ADDRESS,
        from: wallets.agent.publicKey,
        to: wallets.merchant.publicKey,
        minAmountStroops: item.minAmountStroops,
      });
      assert.equal(report.verified, true, `On-chain verification failed for ${item.label}: ${JSON.stringify(report.checks)}`);
      console.log(`   VERIFIED: ${item.label} -> ledger #${report.onChain.ledger}, isFeeBump=${report.onChain.isFeeBump}, fee=${report.onChain.feeChargedStroops} stroops`);
      verifications.push({ label: item.label, ...report });
    }

    // 6. Live SDEX Quote
    const sdexQuote = await quoteUsdAcrossStellarAssets("0.05");
    console.log(`\n8. [SDEX Multi-Asset Quote] $0.05 USD -> ${sdexQuote.quotes.xlmSac.amountFormatted} XLM | ${sdexQuote.quotes.usdcSac.amountFormatted} USDC (${sdexQuote.rateSource})`);

    // 7. Exact 4-wallet accounting proof
    const agentBalAfter = await getNativeBalanceStroops(wallets.agent.publicKey);
    const facBalAfter = await getNativeBalanceStroops(wallets.facilitator.publicKey);
    const bumpBalAfter = await getNativeBalanceStroops(wallets.feeBumpSponsor.publicKey);
    const merchBalAfter = await getNativeBalanceStroops(wallets.merchant.publicKey);

    const agentDelta = agentBalBefore - agentBalAfter;
    const facDelta = facBalBefore - facBalAfter;
    const bumpGas = bumpBalBefore - bumpBalAfter;
    const merchGain = merchBalAfter - merchBalBefore;

    assert.equal(agentDelta, 1_700_000n, "Agent must spend exact 0.17 XLM, 0 gas");
    assert.equal(facDelta, 0n, "Facilitator sequence signer must spend 0 gas");
    assert.ok(bumpGas > 0n, "FeeBumpSponsor must sponsor 100% of Soroban gas");
    assert.equal(merchGain, 1_700_000n, "Merchant must gain exact 0.17 XLM");

    const proofs = {
      generatedAt: verifications[2]?.onChain?.createdAt || new Date().toISOString(),
      submissionWindow: "2026-12-15T00:00:00+08:00 to 2026-12-30T04:00:00+08:00",
      network: STELLAR_NETWORK,
      feeSponsorshipMode: "FeeBumpTransaction (Decoupled Sponsor + Sequence Signer)",
      contracts: {
        nativeXlmSac: {
          contractId: DEFAULT_XLM_SAC_ADDRESS,
          explorerUrl: explorerContractUrl(DEFAULT_XLM_SAC_ADDRESS),
        },
        testnetUsdcSac: {
          contractId: USDC_TESTNET_ADDRESS,
          explorerUrl: explorerContractUrl(USDC_TESTNET_ADDRESS),
        },
      },
      accounts: {
        agent: { publicKey: wallets.agent.publicKey, explorerUrl: explorerAccountUrl(wallets.agent.publicKey) },
        facilitator: { publicKey: wallets.facilitator.publicKey, explorerUrl: explorerAccountUrl(wallets.facilitator.publicKey) },
        feeBumpSponsor: { publicKey: wallets.feeBumpSponsor.publicKey, explorerUrl: explorerAccountUrl(wallets.feeBumpSponsor.publicKey) },
        merchant: { publicKey: wallets.merchant.publicKey, explorerUrl: explorerAccountUrl(wallets.merchant.publicKey) },
      },
      settledTransactions: [
        {
          flow: "Multi-Agent Scoped Session Auto-Approve (research-agent)",
          endpoint: "GET /api/v1/ledger/pulse",
          amountXlm: "0.05",
          amountStroops: "500000",
          txHash: tx1,
          explorerUrl: explorerTxUrl(tx1),
          createdAt: verifications[0].onChain.createdAt,
          verifiedLedger: verifications[0].onChain.ledger,
          isFeeBump: verifications[0].onChain.isFeeBump,
        },
        {
          flow: "Zero-Code-Change Guarded Reverse Proxy (/proxy)",
          endpoint: "GET /api/v1/agent/alpha",
          amountXlm: "0.02",
          amountStroops: "200000",
          txHash: tx2,
          explorerUrl: explorerTxUrl(tx2),
          createdAt: verifications[1].onChain.createdAt,
          verifiedLedger: verifications[1].onChain.ledger,
          isFeeBump: verifications[1].onChain.isFeeBump,
        },
        {
          flow: "Human-in-the-Loop Escalation (202 Pending -> Operator Approve)",
          endpoint: "POST /api/v1/xdr/audit",
          amountXlm: "0.10",
          amountStroops: "1000000",
          approvalTicketId: approvalId,
          txHash: tx3,
          explorerUrl: explorerTxUrl(tx3),
          createdAt: verifications[2].onChain.createdAt,
          verifiedLedger: verifications[2].onChain.ledger,
          isFeeBump: verifications[2].onChain.isFeeBump,
        },
      ],
      accountingProof: {
        agentExactSpendStroops: agentDelta.toString(),
        agentGasPaidStroops: "0",
        facilitatorGasPaidStroops: facDelta.toString(),
        feeBumpSponsorGasPaidStroops: bumpGas.toString(),
        merchantExactGainStroops: merchGain.toString(),
      },
      killSwitchVerified: { sessionId: "research-agent", httpStatus: 403, rule: killedBody.rule },
      sdexQuote,
      onChainVerificationSummary: verifications.map((v) => ({
        label: v.label,
        txHash: v.txHash,
        verified: v.verified,
        checksPassed: v.checks.filter((c) => c.passed).length,
        totalChecks: v.checks.length,
      })),
    };

    fs.writeFileSync(PROOFS_PATH, JSON.stringify(proofs, null, 2), "utf8");
    fs.writeFileSync(DOCS_PROOFS_PATH, JSON.stringify(proofs, null, 2), "utf8");
    console.log(`\n✅ FULL ORBIT IN-WINDOW LIVE STELLAR TESTNET E2E PASSED 100%!`);
    console.log(`   Agent paid: ${formatStroops(agentDelta)} XLM (0 gas), FeeBumpSponsor paid: ${formatStroops(bumpGas)} XLM`);
    console.log(`   Saved to ${PROOFS_PATH}`);
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error("\n❌ FULL ORBIT E2E FAILED:", err);
  process.exit(1);
});
