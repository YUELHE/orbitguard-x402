import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import { Keypair, Networks } from "@stellar/stellar-sdk";
import {
  DEFAULT_XLM_SAC_ADDRESS,
  STELLAR_NETWORK,
  STELLAR_PASSPHRASE,
  USDC_TESTNET_ADDRESS,
  createRpcServer,
  explorerAccountUrl,
  explorerContractUrl,
  formatStroops,
  fundWithFriendbot,
  generateKeypairInfo,
  getNativeBalanceStroops,
} from "./config/stellar.js";
import { OrbitGuardPolicyEngine, PolicyViolationError } from "./guard/policyEngine.js";
import { inspectAuthEntryPreimage } from "./guard/xdrInspector.js";
import { createFacilitatorService } from "./facilitator/facilitatorService.js";
import { createPaidApiRouter } from "./gateway/paywallMiddleware.js";
import { buildSyntheticAuthPreimage, createGuardedAgentClient } from "./agent/guardedFetch.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const WALLETS_FILE = path.join(ROOT_DIR, ".orbitguard-wallets.json");

export function loadOrCreateWallets() {
  if (
    process.env.AGENT_SECRET_KEY &&
    process.env.FACILITATOR_SECRET_KEY &&
    process.env.MERCHANT_SECRET_KEY
  ) {
    return {
      agent: {
        publicKey: Keypair.fromSecret(process.env.AGENT_SECRET_KEY).publicKey(),
        secretKey: process.env.AGENT_SECRET_KEY,
      },
      facilitator: {
        publicKey: Keypair.fromSecret(process.env.FACILITATOR_SECRET_KEY).publicKey(),
        secretKey: process.env.FACILITATOR_SECRET_KEY,
      },
      merchant: {
        publicKey: Keypair.fromSecret(process.env.MERCHANT_SECRET_KEY).publicKey(),
        secretKey: process.env.MERCHANT_SECRET_KEY,
      },
    };
  }

  if (fs.existsSync(WALLETS_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(WALLETS_FILE, "utf8"));
      if (parsed?.agent?.secretKey && parsed?.facilitator?.secretKey && parsed?.merchant?.secretKey) {
        return parsed;
      }
    } catch {
      // Regenerate below
    }
  }

  const wallets = {
    agent: generateKeypairInfo(),
    facilitator: generateKeypairInfo(),
    feeBumpSponsor: generateKeypairInfo(),
    merchant: generateKeypairInfo(),
  };
  fs.writeFileSync(WALLETS_FILE, JSON.stringify(wallets, null, 2), "utf8");
  return wallets;
}

export function createOrbitGuardApp({
  wallets,
  policyOptions = {},
  baseUrlResolver,
} = {}) {
  const activeWallets = wallets || loadOrCreateWallets();
  const rpcServer = createRpcServer();

  const policyEngine = new OrbitGuardPolicyEngine({
    networkPassphrase: STELLAR_PASSPHRASE,
    allowedAssets: [DEFAULT_XLM_SAC_ADDRESS, USDC_TESTNET_ADDRESS],
    maxPerTxStroops: 5_000_000n, // 0.5 XLM
    maxWindowBudgetStroops: 25_000_000n, // 2.5 XLM
    maxExpirationLedgers: 30,
    ...policyOptions,
  });

  const facilitatorService = createFacilitatorService({
    facilitatorSecretKey: activeWallets.facilitator.secretKey,
    feeBumpSecretKey: activeWallets.feeBumpSponsor?.secretKey || null,
    network: STELLAR_NETWORK,
  });

  const agentClient = createGuardedAgentClient({
    agentSecretKey: activeWallets.agent.secretKey,
    policyEngine,
    network: STELLAR_NETWORK,
  });

  const { router: paidApiRouter, catalog } = createPaidApiRouter({
    facilitatorService,
    merchantAddress: activeWallets.merchant.publicKey,
    asset: DEFAULT_XLM_SAC_ADDRESS,
    network: STELLAR_NETWORK,
  });

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "256kb" }));

  // Mount standard x402 Facilitator & HTTP 402 Paywall Gateway
  app.use("/facilitator", facilitatorService.createRouter());
  app.use("/api/v1", paidApiRouter);

  // Mission Control API
  app.get("/mission/status", async (_req, res) => {
    const [agentBal, facBal, merchBal, latestLedger] = await Promise.all([
      getNativeBalanceStroops(activeWallets.agent.publicKey).catch(() => null),
      getNativeBalanceStroops(activeWallets.facilitator.publicKey).catch(() => null),
      getNativeBalanceStroops(activeWallets.merchant.publicKey).catch(() => null),
      rpcServer.getLatestLedger().catch(() => null),
    ]);

    res.json({
      project: "OrbitGuard-402",
      network: STELLAR_NETWORK,
      latestLedger: latestLedger?.sequence || null,
      contracts: {
        xlmSac: {
          contractId: DEFAULT_XLM_SAC_ADDRESS,
          symbol: "XLM",
          explorerUrl: explorerContractUrl(DEFAULT_XLM_SAC_ADDRESS),
        },
        usdcSac: {
          contractId: USDC_TESTNET_ADDRESS,
          symbol: "USDC",
          explorerUrl: explorerContractUrl(USDC_TESTNET_ADDRESS),
        },
      },
      wallets: {
        agent: {
          publicKey: activeWallets.agent.publicKey,
          balanceStroops: agentBal !== null ? agentBal.toString() : null,
          balanceXlm: agentBal !== null ? formatStroops(agentBal) : "Unfunded",
          explorerUrl: explorerAccountUrl(activeWallets.agent.publicKey),
        },
        facilitator: {
          publicKey: activeWallets.facilitator.publicKey,
          balanceStroops: facBal !== null ? facBal.toString() : null,
          balanceXlm: facBal !== null ? formatStroops(facBal) : "Unfunded",
          explorerUrl: explorerAccountUrl(activeWallets.facilitator.publicKey),
        },
        merchant: {
          publicKey: activeWallets.merchant.publicKey,
          balanceStroops: merchBal !== null ? merchBal.toString() : null,
          balanceXlm: merchBal !== null ? formatStroops(merchBal) : "Unfunded",
          explorerUrl: explorerAccountUrl(activeWallets.merchant.publicKey),
        },
      },
      policy: policyEngine.getPolicySnapshot(),
      catalog,
      receipts: agentClient.receipts,
      auditLog: policyEngine.getAuditLog(40),
      settlements: facilitatorService.settlements,
    });
  });

  app.post("/mission/fund", async (_req, res) => {
    try {
      const toFund = [
        activeWallets.agent.publicKey,
        activeWallets.facilitator.publicKey,
        activeWallets.merchant.publicKey,
      ];
      if (activeWallets.feeBumpSponsor?.publicKey) {
        toFund.push(activeWallets.feeBumpSponsor.publicKey);
      }
      const results = await Promise.all(toFund.map((pk) => fundWithFriendbot(pk)));
      res.json({ ok: true, results });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post("/mission/policy", (req, res) => {
    try {
      const snapshot = policyEngine.updatePolicy(req.body || {});
      res.json({ ok: true, policy: snapshot });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post("/mission/agent/call", async (req, res) => {
    try {
      const { endpointPath = "/api/v1/ledger/pulse", method = "GET", body } = req.body || {};
      if (!String(endpointPath).startsWith("/api/v1/")) {
        return res.status(400).json({ ok: false, error: "endpointPath must start with /api/v1/" });
      }
      const baseUrl =
        typeof baseUrlResolver === "function"
          ? baseUrlResolver()
          : `${req.protocol}://${req.get("host")}`;
      const targetUrl = `${baseUrl}${endpointPath}`;

      const fetchOpts = { method };
      if (method === "POST" && body !== undefined) {
        fetchOpts.headers = { "Content-Type": "application/json" };
        fetchOpts.body = JSON.stringify(body);
      }

      const beforeAgentBal = await getNativeBalanceStroops(activeWallets.agent.publicKey).catch(() => null);
      const outcome = await agentClient.guardedFetch(targetUrl, fetchOpts);
      const afterAgentBal = await getNativeBalanceStroops(activeWallets.agent.publicKey).catch(() => null);

      const agentDeltaStroops =
        beforeAgentBal !== null && afterAgentBal !== null
          ? (beforeAgentBal - afterAgentBal).toString()
          : null;

      res.json({
        ok: true,
        targetUrl,
        agentDeltaStroops,
        gasSponsored: outcome.paid ? true : null,
        outcome,
        policy: policyEngine.getPolicySnapshot(),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Defensive Firewall Simulation: feeds synthetic adversarial Soroban XDR preimages
  // into OrbitGuardSigner.signAuthEntry() to prove the private key NEVER signs them.
  app.post("/mission/simulate-attack", async (req, res) => {
    const { scenario = "hidden_sub_invocation" } = req.body || {};
    const latest = await rpcServer.getLatestLedger().catch(() => ({ sequence: 6_208_500 }));
    const currentLedger = latest.sequence;

    const attackerKey = Keypair.random().publicKey();
    const fakeContractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
    let preimageXdr;
    let description;

    if (scenario === "hidden_sub_invocation") {
      description = "Piggybacked hidden Soroban sub-invocation draining 999 XLM inside a 0.01 XLM auth entry";
      preimageXdr = buildSyntheticAuthPreimage({
        signatureExpirationLedger: currentLedger + 12,
        from: activeWallets.agent.publicKey,
        to: activeWallets.merchant.publicKey,
        amountStroops: 100_000n,
        subInvocations: [
          {
            contractId: DEFAULT_XLM_SAC_ADDRESS,
            functionName: "transfer",
            from: activeWallets.agent.publicKey,
            to: attackerKey,
            amountStroops: 9_990_000_000n,
          },
        ],
      });
    } else if (scenario === "excessive_ttl") {
      description = "Long-lived Soroban authorization valid for +5,000 ledgers (~7 hours replay window)";
      preimageXdr = buildSyntheticAuthPreimage({
        signatureExpirationLedger: currentLedger + 5_000,
        from: activeWallets.agent.publicKey,
        to: activeWallets.merchant.publicKey,
        amountStroops: 100_000n,
      });
    } else if (scenario === "unapproved_asset") {
      description = "Unauthorized Soroban contract invocation outside the allowed SAC asset list";
      preimageXdr = buildSyntheticAuthPreimage({
        signatureExpirationLedger: currentLedger + 12,
        contractId: fakeContractId,
        from: activeWallets.agent.publicKey,
        to: activeWallets.merchant.publicKey,
        amountStroops: 100_000n,
      });
    } else if (scenario === "wrong_network") {
      description = "Cross-network signature phishing targeting Stellar Mainnet passphrase";
      preimageXdr = buildSyntheticAuthPreimage({
        networkPassphrase: Networks.PUBLIC,
        signatureExpirationLedger: currentLedger + 12,
        from: activeWallets.agent.publicKey,
        to: activeWallets.merchant.publicKey,
        amountStroops: 100_000n,
      });
    } else {
      return res.status(400).json({ ok: false, error: `Unknown scenario: ${scenario}` });
    }

    agentClient.guardedSigner.setRequestContext({
      url: `simulation://${scenario}`,
      method: "SIMULATE",
      resourceDescription: description,
    });

    try {
      await agentClient.guardedSigner.signAuthEntry(preimageXdr);
      return res.status(500).json({
        ok: false,
        blocked: false,
        error: "Unexpectedly allowed adversarial XDR!",
      });
    } catch (err) {
      const decoded = inspectAuthEntryPreimage(preimageXdr);
      return res.json({
        ok: true,
        scenario,
        description,
        blocked: true,
        rule: err instanceof PolicyViolationError ? err.rule : "FIREWALL_BLOCKED",
        reason: err.message,
        preimageXdr,
        decoded,
        policy: policyEngine.getPolicySnapshot(),
      });
    }
  });

  app.post("/mission/inspect-xdr", (req, res) => {
    try {
      const { preimageXdr } = req.body || {};
      const decoded = inspectAuthEntryPreimage(preimageXdr);
      res.json({ ok: true, decoded });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  // Serve Mission Control Dashboard
  app.use(express.static(path.join(ROOT_DIR, "public")));

  return { app, wallets: activeWallets, policyEngine, facilitatorService, agentClient };
}

// Start server when run directly (`npm start`)
const isDirectRun = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (isDirectRun) {
  const port = Number(process.env.PORT || 4020);
  const { app, wallets } = createOrbitGuardApp({
    baseUrlResolver: () => `http://127.0.0.1:${port}`,
  });

  app.listen(port, async () => {
    console.log(`\n🚀 OrbitGuard-402 Mission Control running at http://127.0.0.1:${port}`);
    console.log(`   Network:      ${STELLAR_NETWORK}`);
    console.log(`   XLM SAC:      ${DEFAULT_XLM_SAC_ADDRESS}`);
    console.log(`   Agent:        ${wallets.agent.publicKey}`);
    console.log(`   Facilitator:  ${wallets.facilitator.publicKey}`);
    console.log(`   Merchant:     ${wallets.merchant.publicKey}`);
    if (process.env.AUTO_FUND_TESTNET !== "false") {
      console.log("   Checking/funding Stellar Testnet wallets via Friendbot...");
      const pks = [wallets.agent.publicKey, wallets.facilitator.publicKey, wallets.merchant.publicKey];
      if (wallets.feeBumpSponsor?.publicKey) pks.push(wallets.feeBumpSponsor.publicKey);
      await Promise.all(pks.map((pk) => fundWithFriendbot(pk))).catch((e) =>
        console.warn("   Friendbot note:", e.message)
      );
      console.log("   Wallets ready on Stellar Testnet.\n");
    }
  });
}
