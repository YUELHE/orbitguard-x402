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
  console.log("=== OrbitGuard-402: Live Stellar Testnet FeeBump + CAP-71 E2E Verification ===\n");

  const wallets = {
    agent: generateKeypairInfo(),
    facilitator: generateKeypairInfo(),
    feeBumpSponsor: generateKeypairInfo(),
    merchant: generateKeypairInfo(),
  };

  console.log("1. Funding 4 fresh Stellar Testnet wallets via Friendbot...");
  const [fAgent, fFac, fBump, fMerch] = await Promise.all([
    fundWithFriendbot(wallets.agent.publicKey),
    fundWithFriendbot(wallets.facilitator.publicKey),
    fundWithFriendbot(wallets.feeBumpSponsor.publicKey),
    fundWithFriendbot(wallets.merchant.publicKey),
  ]);
  console.log("   Agent:           ", wallets.agent.publicKey, fAgent.hash ? `(tx ${fAgent.hash.slice(0, 12)}...)` : "(ready)");
  console.log("   Facilitator:     ", wallets.facilitator.publicKey, fFac.hash ? `(tx ${fFac.hash.slice(0, 12)}...)` : "(ready)");
  console.log("   FeeBump Sponsor: ", wallets.feeBumpSponsor.publicKey, fBump.hash ? `(tx ${fBump.hash.slice(0, 12)}...)` : "(ready)");
  console.log("   Merchant:        ", wallets.merchant.publicKey, fMerch.hash ? `(tx ${fMerch.hash.slice(0, 12)}...)` : "(ready)");
  console.log("   XLM SAC ID:      ", DEFAULT_XLM_SAC_ADDRESS);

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
  console.log(`\n2. Local x402 Gateway + FeeBump Facilitator bound to ${baseUrl}`);

  try {
    const agentBalBefore = await getNativeBalanceStroops(wallets.agent.publicKey);
    const facBalBefore = await getNativeBalanceStroops(wallets.facilitator.publicKey);
    const bumpBalBefore = await getNativeBalanceStroops(wallets.feeBumpSponsor.publicKey);
    const merchBalBefore = await getNativeBalanceStroops(wallets.merchant.publicKey);

    // Live On-Chain x402 Settlement #1: GET /api/v1/ledger/pulse (0.05 XLM = 500,000 stroops)
    console.log("\n3. Executing Live x402 FeeBump Payment #1: GET /api/v1/ledger/pulse (0.05 XLM)...");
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
    console.log("\n4. Executing Live x402 FeeBump Payment #2: GET /api/v1/agent/alpha (0.02 XLM)...");
    const res2 = await agentClient.guardedFetch(`${baseUrl}/api/v1/agent/alpha`);
    if (!res2.paid) {
      console.error("   Payment #2 detail:", JSON.stringify(res2, null, 2));
    }
    assert.equal(res2.paid, true, "Payment #2 should settle on Stellar Testnet");
    assert.equal(res2.status, 200);
    assert.ok(res2.receipt?.transaction, "Payment #2 must return a Testnet tx hash");
    console.log("   SETTLED Tx #2:", res2.receipt.transaction);
    console.log("   Explorer:     ", res2.receipt.explorerUrl);

    // Live On-Chain x402 Settlement #3: POST /api/v1/xdr/audit (0.10 XLM = 1,000,000 stroops)
    console.log("\n5. Executing Live x402 FeeBump Payment #3: POST /api/v1/xdr/audit (0.10 XLM)...");
    const latest = await createRpcServer().getLatestLedger();
    const sampleXdr = buildSyntheticAuthPreimage({
      signatureExpirationLedger: latest.sequence + 10,
      from: wallets.agent.publicKey,
      to: wallets.merchant.publicKey,
      amountStroops: 100_000n,
    });
    const res3 = await agentClient.guardedFetch(`${baseUrl}/api/v1/xdr/audit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preimageXdr: sampleXdr }),
    });
    if (!res3.paid) {
      console.error("   Payment #3 detail:", JSON.stringify(res3, null, 2));
    }
    assert.equal(res3.paid, true, "Payment #3 should settle on Stellar Testnet");
    assert.equal(res3.status, 200);
    assert.equal(res3.body?.inspection?.ok, true, "Paid XDR audit endpoint must return decoded inspection");
    console.log("   SETTLED Tx #3:", res3.receipt.transaction);
    console.log("   Explorer:     ", res3.receipt.explorerUrl);

    // Verify 0-Gas Decoupled FeeBump Sponsorship mathematically on live Testnet balances!
    const agentBalAfter = await getNativeBalanceStroops(wallets.agent.publicKey);
    const facBalAfter = await getNativeBalanceStroops(wallets.facilitator.publicKey);
    const bumpBalAfter = await getNativeBalanceStroops(wallets.feeBumpSponsor.publicKey);
    const merchBalAfter = await getNativeBalanceStroops(wallets.merchant.publicKey);

    const agentDelta = agentBalBefore - agentBalAfter;
    const facDelta = facBalBefore - facBalAfter;
    const bumpGasPaid = bumpBalBefore - bumpBalAfter;
    const merchGain = merchBalAfter - merchBalBefore;

    console.log("\n6. Verifying Exact On-Chain Testnet Accounting (0-Gas Agent + Decoupled FeeBump Sponsor):");
    console.log(`   Agent paid:           ${formatStroops(agentDelta)} XLM (${agentDelta} stroops) — EXACTLY 0.17 XLM, 0 gas!`);
    console.log(`   Facilitator paid:     ${formatStroops(facDelta)} XLM (${facDelta} stroops) — 0 gas (sequence channel only!)`);
    console.log(`   FeeBump Sponsor gas:  ${formatStroops(bumpGasPaid)} XLM (${bumpGasPaid} stroops sponsored!)`);
    console.log(`   Merchant gained:      ${formatStroops(merchGain)} XLM (${merchGain} stroops)`);

    assert.equal(agentDelta, 1_700_000n, "Agent must pay exact 0.17 XLM (0 gas!)");
    assert.equal(facDelta, 0n, "Facilitator sequence signer must pay 0 gas when FeeBumpSponsor is active");
    assert.ok(bumpGasPaid > 0n, "FeeBumpSponsor must have paid 100% of Soroban gas");
    assert.equal(merchGain, 1_700_000n, "Merchant must receive exact 0.17 XLM");

    // Firewall Block #1: Rogue 50 XLM HTTP 402 Overcharge
    console.log("\n7. Verifying OrbitGuard Firewall Blocks 4 Adversarial Scenarios...");
    const resBlockOvercharge = await agentClient.guardedFetch(`${baseUrl}/api/v1/demo/overcharge`);
    assert.equal(resBlockOvercharge.blockedByFirewall, true);
    assert.equal(resBlockOvercharge.rule, "PER_TX_CAP_EXCEEDED");
    console.log(`   BLOCKED: [${resBlockOvercharge.rule}]`);

    // Firewall Block #2: Hidden Soroban Sub-Invocation Drain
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
      console.log(`   BLOCKED: [${err.rule}]`);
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
      console.log(`   BLOCKED: [${err.rule}]`);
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
      console.log(`   BLOCKED: [${err.rule}]`);
    }
    assert.equal(wrongNetRule, "NETWORK_ID_MISMATCH");

    const proofs = {
      generatedAt: new Date().toISOString(),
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
        agent: {
          publicKey: wallets.agent.publicKey,
          explorerUrl: explorerAccountUrl(wallets.agent.publicKey),
        },
        facilitator: {
          publicKey: wallets.facilitator.publicKey,
          explorerUrl: explorerAccountUrl(wallets.facilitator.publicKey),
        },
        feeBumpSponsor: {
          publicKey: wallets.feeBumpSponsor.publicKey,
          explorerUrl: explorerAccountUrl(wallets.feeBumpSponsor.publicKey),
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
        {
          endpoint: "POST /api/v1/xdr/audit",
          amountXlm: "0.10",
          amountStroops: "1000000",
          txHash: res3.receipt.transaction,
          explorerUrl: explorerTxUrl(res3.receipt.transaction),
          elapsedMs: res3.elapsedMs,
        },
      ],
      accountingProof: {
        agentExactSpendStroops: agentDelta.toString(),
        agentGasPaidStroops: "0",
        facilitatorGasPaidStroops: facDelta.toString(),
        feeBumpSponsorGasPaidStroops: bumpGasPaid.toString(),
        merchantExactGainStroops: merchGain.toString(),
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
    console.log(`\n✅ ALL 3 LIVE FEEBUMP STELLAR TESTNET SETTLEMENTS + 4 FIREWALL BLOCKS PASSED!`);
    console.log(`   Proofs saved to ${PROOFS_PATH}`);
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error("\n❌ E2E FAILED:", err);
  process.exit(1);
});
