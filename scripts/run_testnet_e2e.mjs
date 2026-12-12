import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { Keypair, Networks } from "@stellar/stellar-sdk";
import {
  DEFAULT_XLM_SAC_ADDRESS,
  STELLAR_NETWORK,
  USDC_TESTNET_ADDRESS,
  createRpcServer,
  explorerAccountUrl,
  explorerContractUrl,
  explorerTxUrl,
  formatStroops,
  fundWithFriendbot,
  generateKeypairInfo,
  getNativeBalanceStroops,
} from "../src/config/stellar.js";
import { createOrbitGuardApp } from "../src/server.js";
import { buildSyntheticAuthPreimage } from "../src/agent/guardedFetch.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROOFS_PATH = path.resolve(__dirname, "..", "TESTNET_PROOFS.json");

async function main() {
  console.log("=== OrbitGuard-402: Live Stellar Testnet End-to-End Verification ===\n");

  const wallets = {
    agent: generateKeypairInfo(),
    facilitator: generateKeypairInfo(),
    merchant: generateKeypairInfo(),
  };

  console.log("1. Funding 3 fresh Stellar Testnet wallets via Friendbot...");
  const [fAgent, fFac, fMerch] = await Promise.all([
    fundWithFriendbot(wallets.agent.publicKey),
    fundWithFriendbot(wallets.facilitator.publicKey),
    fundWithFriendbot(wallets.merchant.publicKey),
  ]);
  console.log("   Agent:      ", wallets.agent.publicKey, fAgent.hash ? `(tx ${fAgent.hash.slice(0, 12)}...)` : "(ready)");
  console.log("   Facilitator:", wallets.facilitator.publicKey, fFac.hash ? `(tx ${fFac.hash.slice(0, 12)}...)` : "(ready)");
  console.log("   Merchant:   ", wallets.merchant.publicKey, fMerch.hash ? `(tx ${fMerch.hash.slice(0, 12)}...)` : "(ready)");
  console.log("   XLM SAC ID: ", DEFAULT_XLM_SAC_ADDRESS);

  let baseUrl = "";
  const { app, policyEngine, agentClient } = createOrbitGuardApp({
    wallets,
    baseUrlResolver: () => baseUrl,
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const port = server.address().port;
  baseUrl = `http://127.0.0.1:${port}`;
  console.log(`\n2. Local x402 Gateway + Facilitator bound to ${baseUrl}`);

  try {
    const agentBalBefore = await getNativeBalanceStroops(wallets.agent.publicKey);
    const facBalBefore = await getNativeBalanceStroops(wallets.facilitator.publicKey);
    const merchBalBefore = await getNativeBalanceStroops(wallets.merchant.publicKey);

    // Live On-Chain x402 Settlement #1: GET /api/v1/ledger/pulse (0.05 XLM = 500,000 stroops)
    console.log("\n3. Executing Live x402 Payment #1: GET /api/v1/ledger/pulse (0.05 XLM)...");
    const res1 = await agentClient.guardedFetch(`${baseUrl}/api/v1/ledger/pulse`);
    if (!res1.paid) {
      console.error("   Payment #1 detail:", JSON.stringify(res1, null, 2));
    }
    assert.equal(res1.paid, true, "Payment #1 should settle on Stellar Testnet");
    assert.equal(res1.status, 200);
    assert.ok(res1.receipt?.transaction, "Payment #1 must return a Testnet tx hash");
    console.log("   SETTLED Tx #1:", res1.receipt.transaction);
    console.log("   Explorer:     ", res1.receipt.explorerUrl);

    // Live On-Chain x402 Settlement #2: GET /api/v1/agent/alpha (0.02 XLM = 200,000 stroops)
    console.log("\n4. Executing Live x402 Payment #2: GET /api/v1/agent/alpha (0.02 XLM)...");
    const res2 = await agentClient.guardedFetch(`${baseUrl}/api/v1/agent/alpha`);
    assert.equal(res2.paid, true, "Payment #2 should settle on Stellar Testnet");
    assert.equal(res2.status, 200);
    assert.ok(res2.receipt?.transaction, "Payment #2 must return a Testnet tx hash");
    console.log("   SETTLED Tx #2:", res2.receipt.transaction);
    console.log("   Explorer:     ", res2.receipt.explorerUrl);

    // Verify 0-Gas Sponsorship mathematically on live Testnet balances!
    const agentBalAfter = await getNativeBalanceStroops(wallets.agent.publicKey);
    const facBalAfter = await getNativeBalanceStroops(wallets.facilitator.publicKey);
    const merchBalAfter = await getNativeBalanceStroops(wallets.merchant.publicKey);

    const agentDelta = agentBalBefore - agentBalAfter;
    const merchGain = merchBalAfter - merchBalBefore;
    const facGasPaid = facBalBefore - facBalAfter;

    console.log("\n5. Verifying Exact On-Chain Testnet Accounting (0-Gas Agent Guarantee):");
    console.log(`   Agent paid:       ${formatStroops(agentDelta)} XLM (${agentDelta} stroops) — EXACTLY 0.07 XLM, 0 gas!`);
    console.log(`   Merchant gained:  ${formatStroops(merchGain)} XLM (${merchGain} stroops)`);
    console.log(`   Facilitator gas:  ${formatStroops(facGasPaid)} XLM (${facGasPaid} stroops sponsored!)`);

    assert.equal(agentDelta, 700_000n, "Agent must pay exact 0.07 XLM (0 gas!)");
    assert.equal(merchGain, 700_000n, "Merchant must receive exact 0.07 XLM");
    assert.ok(facGasPaid > 0n, "Facilitator must have sponsored Soroban network gas");

    // Firewall Block #1: Rogue 50 XLM HTTP 402 Overcharge
    console.log("\n6. Verifying OrbitGuard Firewall Blocks Rogue 50 XLM HTTP 402 Charge...");
    const resBlockOvercharge = await agentClient.guardedFetch(`${baseUrl}/api/v1/demo/overcharge`);
    assert.equal(resBlockOvercharge.blockedByFirewall, true);
    assert.equal(resBlockOvercharge.rule, "PER_TX_CAP_EXCEEDED");
    console.log(`   BLOCKED: [${resBlockOvercharge.rule}] ${resBlockOvercharge.reason}`);

    // Firewall Block #2: Hidden Soroban Sub-Invocation Drain
    const latest = await createRpcServer().getLatestLedger();
    const attacker = Keypair.random().publicKey();
    const subInvXdr = buildSyntheticAuthPreimage({
      signatureExpirationLedger: latest.sequence + 10,
      from: wallets.agent.publicKey,
      to: wallets.merchant.publicKey,
      amountStroops: 100_000n,
      subInvocations: [
        {
          contractId: DEFAULT_XLM_SAC_ADDRESS,
          functionName: "transfer",
          from: wallets.agent.publicKey,
          to: attacker,
          amountStroops: 9_990_000_000n,
        },
      ],
    });
    let subInvRule = null;
    try {
      await agentClient.guardedSigner.signAuthEntry(subInvXdr);
    } catch (err) {
      subInvRule = err.rule;
      console.log(`   BLOCKED: [${err.rule}] ${err.message}`);
    }
    assert.equal(subInvRule, "HIDDEN_SUB_INVOCATION");

    // Firewall Block #3: Excessive Ledger TTL
    const ttlXdr = buildSyntheticAuthPreimage({
      signatureExpirationLedger: latest.sequence + 5_000,
      from: wallets.agent.publicKey,
      to: wallets.merchant.publicKey,
      amountStroops: 100_000n,
    });
    let ttlRule = null;
    try {
      await agentClient.guardedSigner.signAuthEntry(ttlXdr);
    } catch (err) {
      ttlRule = err.rule;
      console.log(`   BLOCKED: [${err.rule}] ${err.message}`);
    }
    assert.equal(ttlRule, "EXPIRATION_TTL_TOO_LONG");

    // Firewall Block #4: Cross-Network Mainnet Phishing
    const wrongNetXdr = buildSyntheticAuthPreimage({
      networkPassphrase: Networks.PUBLIC,
      signatureExpirationLedger: latest.sequence + 10,
      from: wallets.agent.publicKey,
      to: wallets.merchant.publicKey,
      amountStroops: 100_000n,
    });
    let wrongNetRule = null;
    try {
      await agentClient.guardedSigner.signAuthEntry(wrongNetXdr);
    } catch (err) {
      wrongNetRule = err.rule;
      console.log(`   BLOCKED: [${err.rule}] ${err.message}`);
    }
    assert.equal(wrongNetRule, "NETWORK_ID_MISMATCH");

    const proofs = {
      generatedAt: new Date().toISOString(),
      network: STELLAR_NETWORK,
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
        agent: {
          publicKey: wallets.agent.publicKey,
          explorerUrl: explorerAccountUrl(wallets.agent.publicKey),
        },
        facilitator: {
          publicKey: wallets.facilitator.publicKey,
          explorerUrl: explorerAccountUrl(wallets.facilitator.publicKey),
        },
        merchant: {
          publicKey: wallets.merchant.publicKey,
          explorerUrl: explorerAccountUrl(wallets.merchant.publicKey),
        },
      },
      settledTransactions: [
        {
          endpoint: "GET /api/v1/ledger/pulse",
          amountXlm: "0.05",
          amountStroops: "500000",
          txHash: res1.receipt.transaction,
          explorerUrl: explorerTxUrl(res1.receipt.transaction),
          elapsedMs: res1.elapsedMs,
        },
        {
          endpoint: "GET /api/v1/agent/alpha",
          amountXlm: "0.02",
          amountStroops: "200000",
          txHash: res2.receipt.transaction,
          explorerUrl: explorerTxUrl(res2.receipt.transaction),
          elapsedMs: res2.elapsedMs,
        },
      ],
      accountingProof: {
        agentExactSpendStroops: agentDelta.toString(),
        merchantExactGainStroops: merchGain.toString(),
        facilitatorGasSponsoredStroops: facGasPaid.toString(),
        agentGasPaidStroops: "0",
      },
      firewallBlocksVerified: [
        resBlockOvercharge.rule,
        subInvRule,
        ttlRule,
        wrongNetRule,
      ],
      policySummary: policyEngine.getPolicySnapshot(),
    };

    fs.writeFileSync(PROOFS_PATH, JSON.stringify(proofs, null, 2), "utf8");
    console.log(`\n✅ ALL LIVE STELLAR TESTNET CHECKS PASSED! Proofs saved to ${PROOFS_PATH}`);
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error("\n❌ E2E FAILED:", err);
  process.exit(1);
});
