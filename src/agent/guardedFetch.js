import { createHash } from "node:crypto";
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { x402Client } from "@x402/core/client";
import { x402HTTPClient } from "@x402/core/http";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme as ExactStellarClientScheme } from "@x402/stellar/exact/client";
import {
  DEFAULT_XLM_SAC_ADDRESS,
  STELLAR_HORIZON_URL,
  STELLAR_NETWORK,
  STELLAR_PASSPHRASE,
  STELLAR_RPC_URL,
  createRpcServer,
  explorerTxUrl,
} from "../config/stellar.js";
import { createGuardedStellarSigner } from "../guard/guardedSigner.js";
import { PolicyViolationError } from "../guard/policyEngine.js";

/**
 * Autonomous AI Agent x402 HTTP Client backed by OrbitGuardPolicyEngine.
 * Handles 402 Payment Required -> Soroban simulation -> XDR Firewall Inspection ->
 * Guarded SEP-43 Auth Entry Signing -> Gasless Facilitator Settlement -> 200 OK.
 */
export function createGuardedAgentClient({
  agentSecretKey,
  policyEngine,
  network = STELLAR_NETWORK,
  rpcUrl = STELLAR_RPC_URL,
  horizonUrl = STELLAR_HORIZON_URL,
}) {
  const rpcServer = createRpcServer(rpcUrl);
  const rawSigner = createEd25519Signer(agentSecretKey, network);
  const guardedSigner = createGuardedStellarSigner(rawSigner, policyEngine, {
    getCurrentLedger: async () => {
      const latest = await rpcServer.getLatestLedger();
      return latest.sequence;
    },
  });

  const scheme = new ExactStellarClientScheme(guardedSigner, { url: rpcUrl, horizonUrl });
  // Disable x402Client's JSON-level default spendControls because OrbitGuardPolicyEngine
  // enforces deeper cryptographic XDR-level spending limits, asset allowlists, and sub-invocation guards.
  const coreClient = new x402Client()
    .register("stellar:*", scheme)
    .setSpendControls(false);
  const httpClient = new x402HTTPClient(coreClient);

  const receipts = [];

  async function guardedFetch(url, fetchOptions = {}) {
    const startedAt = Date.now();
    const initialRes = await fetch(url, fetchOptions);

    if (initialRes.status !== 402) {
      const body = await initialRes.json().catch(() => initialRes.text());
      return {
        paid: false,
        status: initialRes.status,
        body,
        elapsedMs: Date.now() - startedAt,
      };
    }

    const body402 = await initialRes.json().catch(() => undefined);
    const paymentRequired = httpClient.getPaymentRequiredResponse(
      (name) => initialRes.headers.get(name),
      body402
    );

    guardedSigner.setRequestContext({
      url,
      method: fetchOptions.method || "GET",
      resourceDescription: paymentRequired?.resource?.description || "",
    });

    let paymentPayload;
    try {
      paymentPayload = await httpClient.createPaymentPayload(paymentRequired);
    } catch (err) {
      if (err instanceof PolicyViolationError) {
        return {
          paid: false,
          blockedByFirewall: true,
          rule: err.rule,
          reason: err.message,
          details: err.details,
          paymentRequired,
          elapsedMs: Date.now() - startedAt,
        };
      }
      throw err;
    }

    const paymentHeaders = httpClient.encodePaymentSignatureHeader(paymentPayload);
    const paidRes = await fetch(url, {
      ...fetchOptions,
      headers: {
        ...(fetchOptions.headers || {}),
        ...paymentHeaders,
      },
    });

    const paidBody = await paidRes.json().catch(() => paidRes.text());
    let settleResponse = null;
    try {
      settleResponse = httpClient.getPaymentSettleResponse((name) =>
        paidRes.headers.get(name)
      );
    } catch {
      // Header absent if settlement failed
    }

    const receipt = {
      id: `rcpt_${Date.now()}_${receipts.length + 1}`,
      timestamp: new Date().toISOString(),
      url,
      status: paidRes.status,
      success: paidRes.ok && Boolean(settleResponse?.success),
      payer: guardedSigner.address,
      transaction: settleResponse?.transaction || null,
      network: settleResponse?.network || network,
      explorerUrl: settleResponse?.transaction
        ? explorerTxUrl(settleResponse.transaction, settleResponse?.network || network)
        : null,
      elapsedMs: Date.now() - startedAt,
    };

    if (receipt.success) {
      receipts.unshift(receipt);
      if (receipts.length > 100) receipts.length = 100;
    }

    return {
      paid: receipt.success,
      blockedByFirewall: false,
      status: paidRes.status,
      body: paidBody,
      settleResponse,
      receipt,
      elapsedMs: receipt.elapsedMs,
    };
  }

  return {
    agentAddress: guardedSigner.address,
    guardedSigner,
    policyEngine,
    receipts,
    guardedFetch,
  };
}

/**
 * Helper for unit tests & Mission Control defensive firewall simulations:
 * constructs a real Stellar Soroban `HashIdPreimage` (envelopeTypeSorobanAuthorization) XDR
 * so judges can watch OrbitGuard decode and reject hidden sub-invocations, excessive TTLs,
 * unapproved assets, or wrong network IDs BEFORE signing.
 */
export function buildSyntheticAuthPreimage({
  networkPassphrase = STELLAR_PASSPHRASE,
  nonce = BigInt(Date.now()),
  signatureExpirationLedger = 6_209_000,
  contractId = DEFAULT_XLM_SAC_ADDRESS,
  functionName = "transfer",
  from,
  to,
  amountStroops = 100_000n,
  subInvocations = [],
}) {
  const networkId = createHash("sha256").update(networkPassphrase, "utf8").digest();

  const buildNode = (cfg) => {
    const args =
      cfg.rawArgs ||
      [
        nativeToScVal(cfg.from, { type: "address" }),
        nativeToScVal(cfg.to, { type: "address" }),
        nativeToScVal(BigInt(cfg.amountStroops), { type: "i128" }),
      ];

    const contractFn = new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(cfg.contractId).toScAddress(),
      functionName: cfg.functionName,
      args,
    });

    const authFn = xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(contractFn);
    const children = (cfg.subInvocations || []).map(buildNode);
    return new xdr.SorobanAuthorizedInvocation({
      function: authFn,
      subInvocations: children,
    });
  };

  const rootInvocation = buildNode({
    contractId,
    functionName,
    from,
    to,
    amountStroops,
    subInvocations,
  });

  const sorobanAuth = new xdr.HashIdPreimageSorobanAuthorization({
    networkId,
    nonce: xdr.Int64.fromString(String(nonce)),
    signatureExpirationLedger: Number(signatureExpirationLedger),
    invocation: rootInvocation,
  });

  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(sorobanAuth);
  return preimage.toXDR("base64");
}
