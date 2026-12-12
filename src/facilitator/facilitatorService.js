import express from "express";
import { x402Facilitator } from "@x402/core/facilitator";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme as ExactStellarFacilitatorScheme } from "@x402/stellar/exact/facilitator";
import {
  STELLAR_HORIZON_URL,
  STELLAR_NETWORK,
  STELLAR_RPC_URL,
  explorerTxUrl,
} from "../config/stellar.js";

/**
 * Self-hosted x402 v2 Fee-Sponsored Stellar Facilitator.
 * Wraps @x402/core x402Facilitator + @x402/stellar ExactStellarScheme so AI agents
 * pay 0 XLM in Soroban resource/inclusion gas fees.
 */
export function createFacilitatorService({
  facilitatorSecretKey,
  feeBumpSecretKey = null,
  network = STELLAR_NETWORK,
  rpcUrl = STELLAR_RPC_URL,
  horizonUrl = STELLAR_HORIZON_URL,
  maxTransactionFeeStroops = 500_000,
}) {
  const signer = createEd25519Signer(facilitatorSecretKey, network);
  const feeBumpSigner = feeBumpSecretKey ? createEd25519Signer(feeBumpSecretKey, network) : undefined;

  const scheme = new ExactStellarFacilitatorScheme([signer], {
    rpcConfig: { url: rpcUrl, horizonUrl },
    areFeesSponsored: true,
    maxTransactionFeeStroops,
    inclusionFeeStroops: 200,
    ...(feeBumpSigner ? { feeBumpSigner } : {}),
  });

  const facilitator = new x402Facilitator().register(network, scheme);

  const settlements = [];

  facilitator.onAfterSettle(async ({ paymentPayload, requirements, result }) => {
    settlements.unshift({
      timestamp: new Date().toISOString(),
      success: Boolean(result?.success),
      network: result?.network || requirements?.network || network,
      payer: result?.payer || null,
      payTo: requirements?.payTo || null,
      asset: requirements?.asset || null,
      amount: requirements?.amount || null,
      transaction: result?.transaction || null,
      explorerUrl: result?.transaction ? explorerTxUrl(result.transaction, network) : null,
      errorReason: result?.errorReason || null,
      sponsoredBy: feeBumpSigner ? feeBumpSigner.address : signer.address,
    });
    if (settlements.length > 100) settlements.length = 100;
  });

  function createRouter() {
    const router = express.Router();

    router.get("/supported", (_req, res) => {
      res.json(facilitator.getSupported());
    });

    router.post("/verify", async (req, res) => {
      try {
        const { paymentPayload, paymentRequirements } = req.body || {};
        if (!paymentPayload || !paymentRequirements) {
          return res.status(400).json({ isValid: false, invalidReason: "missing_payload_or_requirements" });
        }
        const result = await facilitator.verify(paymentPayload, paymentRequirements);
        return res.json(result);
      } catch (err) {
        return res.status(500).json({ isValid: false, invalidReason: err.message });
      }
    });

    router.post("/settle", async (req, res) => {
      try {
        const { paymentPayload, paymentRequirements } = req.body || {};
        if (!paymentPayload || !paymentRequirements) {
          return res.status(400).json({ success: false, errorReason: "missing_payload_or_requirements" });
        }
        const result = await facilitator.settle(paymentPayload, paymentRequirements);
        return res.json(result);
      } catch (err) {
        return res.status(500).json({ success: false, errorReason: err.message });
      }
    });

    router.get("/settlements", (_req, res) => {
      res.json({
        facilitatorAddress: signer.address,
        feeBumpAddress: feeBumpSigner?.address || null,
        areFeesSponsored: true,
        network,
        settlements,
      });
    });

    return router;
  }

  return {
    facilitator,
    signerAddress: signer.address,
    feeBumpAddress: feeBumpSigner?.address || null,
    network,
    settlements,
    createRouter,
  };
}
