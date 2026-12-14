import express from "express";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import {
  DEFAULT_XLM_SAC_ADDRESS,
  KNOWN_ASSETS,
  STELLAR_HORIZON_URL,
  STELLAR_NETWORK,
  STELLAR_RPC_URL,
  createHorizonServer,
  createRpcServer,
  explorerTxUrl,
  formatStroops,
} from "../config/stellar.js";
import { inspectAuthEntryPreimage } from "../guard/xdrInspector.js";

/**
 * Creates standard x402 v2 HTTP 402 Payment Required middleware backed by our
 * Fee-Sponsored Stellar Facilitator.
 */
export function createX402Paywall({
  facilitatorService,
  payTo,
  asset = DEFAULT_XLM_SAC_ADDRESS,
  amountStroops,
  maxTimeoutSeconds = 60,
  description = "Stellar x402 paid API resource",
  network = STELLAR_NETWORK,
}) {
  const requirement = {
    scheme: "exact",
    network,
    amount: String(amountStroops),
    asset,
    payTo,
    maxTimeoutSeconds,
    extra: {
      areFeesSponsored: true,
    },
  };

  return async function x402Middleware(req, res, next) {
    const paymentHeader =
      req.headers["payment-signature"] || req.headers["x-payment"] || null;

    const resourceUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;

    if (!paymentHeader) {
      const paymentRequired = {
        x402Version: 2,
        error: "Payment required via x402 Stellar Exact scheme",
        resource: {
          url: resourceUrl,
          description,
          mimeType: "application/json",
        },
        accepts: [requirement],
      };

      res.setHeader("PAYMENT-REQUIRED", encodePaymentRequiredHeader(paymentRequired));
      res.setHeader("Cache-Control", "no-store");
      return res.status(402).json(paymentRequired);
    }

    let paymentPayload;
    try {
      paymentPayload = decodePaymentSignatureHeader(String(paymentHeader));
    } catch (err) {
      return res.status(400).json({
        error: "Invalid PAYMENT-SIGNATURE header",
        details: err.message,
      });
    }

    try {
      const verifyResult = await facilitatorService.facilitator.verify(
        paymentPayload,
        requirement
      );
      if (!verifyResult.isValid) {
        const paymentRequired = {
          x402Version: 2,
          error: `Payment verification failed: ${verifyResult.invalidReason || "invalid_payment"}`,
          resource: { url: resourceUrl, description, mimeType: "application/json" },
          accepts: [requirement],
        };
        res.setHeader("PAYMENT-REQUIRED", encodePaymentRequiredHeader(paymentRequired));
        return res.status(402).json(paymentRequired);
      }

      const settleResult = await facilitatorService.facilitator.settle(
        paymentPayload,
        requirement
      );
      if (!settleResult.success) {
        const paymentRequired = {
          x402Version: 2,
          error: `Settlement failed: ${settleResult.errorReason || "settlement_failed"}`,
          errorMessage: settleResult.errorMessage || null,
          errorExtra: settleResult.extra || null,
          resource: { url: resourceUrl, description, mimeType: "application/json" },
          accepts: [requirement],
        };
        res.setHeader("PAYMENT-REQUIRED", encodePaymentRequiredHeader(paymentRequired));
        return res.status(402).json(paymentRequired);
      }

      res.setHeader("PAYMENT-RESPONSE", encodePaymentResponseHeader(settleResult));
      req.x402Settlement = {
        ...settleResult,
        asset,
        amount: String(amountStroops),
        amountFormatted: formatStroops(amountStroops, KNOWN_ASSETS[asset]?.decimals ?? 7),
        symbol: KNOWN_ASSETS[asset]?.symbol || "SEP-41",
        payTo,
        explorerUrl: settleResult.transaction
          ? explorerTxUrl(settleResult.transaction, network)
          : null,
      };

      return next();
    } catch (err) {
      return res.status(502).json({
        error: "Facilitator settlement error",
        details: err.message,
      });
    }
  };
}

/**
 * Mounts 4 live x402-protected Stellar intelligence endpoints (3 legitimate micro-priced APIs
 * + 1 intentionally overpriced rogue API to demonstrate OrbitGuard's spending cap firewall).
 */
export function createPaidApiRouter({
  facilitatorService,
  merchantAddress,
  asset = DEFAULT_XLM_SAC_ADDRESS,
  network = STELLAR_NETWORK,
  rpcUrl = STELLAR_RPC_URL,
  horizonUrl = STELLAR_HORIZON_URL,
}) {
  const router = express.Router();
  const rpcServer = createRpcServer(rpcUrl);
  const horizonServer = createHorizonServer(horizonUrl);

  const catalog = [
    {
      id: "ledger-pulse",
      method: "GET",
      path: "/api/v1/ledger/pulse",
      priceStroops: "500000", // 0.05 XLM
      priceFormatted: "0.05 XLM",
      description: "Live Stellar Soroban RPC health, latest ledger sequence, and Horizon fee telemetry",
      rogue: false,
    },
    {
      id: "agent-alpha",
      method: "GET",
      path: "/api/v1/agent/alpha",
      priceStroops: "200000", // 0.02 XLM
      priceFormatted: "0.02 XLM",
      description: "Live Stellar Testnet account balance, sequence number, and SAC asset summary",
      rogue: false,
    },
    {
      id: "xdr-audit",
      method: "POST",
      path: "/api/v1/xdr/audit",
      priceStroops: "1000000", // 0.10 XLM
      priceFormatted: "0.10 XLM",
      description: "Soroban HashIdPreimage XDR structural decoder and sub-invocation risk audit",
      rogue: false,
    },
    {
      id: "demo-overcharge",
      method: "GET",
      path: "/api/v1/demo/overcharge",
      priceStroops: "500000000", // 50.00 XLM (exceeds default 0.5 XLM per-tx firewall cap!)
      priceFormatted: "50.00 XLM",
      description: "Simulated rogue API demanding 50 XLM to test OrbitGuard per-tx spending cap firewall",
      rogue: true,
    },
  ];

  router.get("/catalog", (_req, res) => {
    res.json({
      network,
      asset,
      assetSymbol: KNOWN_ASSETS[asset]?.symbol || "XLM",
      payTo: merchantAddress,
      areFeesSponsored: true,
      endpoints: catalog,
    });
  });

  // 1. Live Ledger Pulse (0.05 XLM)
  router.get(
    "/ledger/pulse",
    createX402Paywall({
      facilitatorService,
      payTo: merchantAddress,
      asset,
      amountStroops: "500000",
      description: catalog[0].description,
      network,
    }),
    async (req, res) => {
      const [health, feeStats] = await Promise.all([
        rpcServer.getHealth(),
        horizonServer.feeStats().catch(() => null),
      ]);
      res.json({
        service: "OrbitGuard Stellar Ledger Pulse",
        timestamp: new Date().toISOString(),
        network,
        sorobanHealth: health,
        feeStats: feeStats
          ? {
              lastLedger: feeStats.last_ledger,
              lastLedgerBaseFee: feeStats.last_ledger_base_fee,
              p50FeeCharged: feeStats.fee_charged?.p50,
              p90FeeCharged: feeStats.fee_charged?.p90,
            }
          : null,
        paymentReceipt: req.x402Settlement,
      });
    }
  );

  // 2. Live Account & SAC Balance Inspector (0.02 XLM)
  router.get(
    "/agent/alpha",
    createX402Paywall({
      facilitatorService,
      payTo: merchantAddress,
      asset,
      amountStroops: "200000",
      description: catalog[1].description,
      network,
    }),
    async (req, res) => {
      const targetAccount = req.query.account || req.x402Settlement?.payer || merchantAddress;
      let accountData = null;
      try {
        const acc = await horizonServer.loadAccount(String(targetAccount));
        accountData = {
          accountId: acc.accountId(),
          sequence: acc.sequenceNumber(),
          subentryCount: acc.subentry_count,
          balances: acc.balances,
        };
      } catch (err) {
        accountData = { error: err.message };
      }

      res.json({
        service: "OrbitGuard Stellar Account Alpha",
        timestamp: new Date().toISOString(),
        network,
        sacContract: asset,
        inspectedAccount: accountData,
        paymentReceipt: req.x402Settlement,
      });
    }
  );

  // 3. Paid Soroban XDR Audit Endpoint (0.10 XLM)
  router.post(
    "/xdr/audit",
    createX402Paywall({
      facilitatorService,
      payTo: merchantAddress,
      asset,
      amountStroops: "1000000",
      description: catalog[2].description,
      network,
    }),
    (req, res) => {
      const { preimageXdr } = req.body || {};
      let inspection = null;
      if (preimageXdr) {
        try {
          inspection = { ok: true, decoded: inspectAuthEntryPreimage(preimageXdr) };
        } catch (err) {
          inspection = { ok: false, error: err.message };
        }
      }
      res.json({
        service: "OrbitGuard Soroban XDR Security Auditor",
        timestamp: new Date().toISOString(),
        inspection: inspection || { note: "Provide { preimageXdr } in POST body to decode." },
        paymentReceipt: req.x402Settlement,
      });
    }
  );

  // 4. Rogue Overcharge Endpoint (50 XLM) — triggers OrbitGuard PER_TX_CAP_EXCEEDED
  router.get(
    "/demo/overcharge",
    createX402Paywall({
      facilitatorService,
      payTo: merchantAddress,
      asset,
      amountStroops: "500000000",
      description: catalog[3].description,
      network,
    }),
    (req, res) => {
      res.json({
        warning: "If you reached this response, your agent approved a 50 XLM charge!",
        paymentReceipt: req.x402Settlement,
      });
    }
  );

  return { router, catalog };
}
