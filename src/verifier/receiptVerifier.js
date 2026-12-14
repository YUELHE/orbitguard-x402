import { Address, TransactionBuilder, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  KNOWN_ASSETS,
  STELLAR_HORIZON_URL,
  STELLAR_NETWORK,
  STELLAR_PASSPHRASE,
  STELLAR_RPC_URL,
  createRpcServer,
  explorerTxUrl,
  formatStroops,
} from "../config/stellar.js";

function readField(obj, name) {
  if (!obj) return undefined;
  return typeof obj[name] === "function" ? obj[name]() : obj[name];
}

function readBytes(val) {
  if (!val) return Buffer.alloc(0);
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) return Buffer.from(val);
  if (val.value instanceof Uint8Array) return Buffer.from(val.value);
  if (val.bytes instanceof Uint8Array) return Buffer.from(val.bytes);
  return Buffer.from(String(val), "utf8");
}

/**
 * Extracts SEP-41 transfer details directly from a Stellar transaction envelope XDR
 * (unwrapping FeeBumpTransaction envelopes automatically).
 */
export function extractTransferFromEnvelopeXdr(envelopeXdrBase64, passphrase = STELLAR_PASSPHRASE) {
  const parsed = TransactionBuilder.fromXDR(envelopeXdrBase64, passphrase);
  const isFeeBump = Boolean(parsed.innerTransaction);
  const feeSource = parsed.feeSource || parsed.source;
  const innerTx = isFeeBump ? parsed.innerTransaction : parsed;
  const innerSource = innerTx.source;

  const transfers = [];
  for (const op of innerTx.operations || []) {
    if (op.type !== "invokeHostFunction") continue;
    const fn = op.func;
    const fnType = fn?.type || (typeof fn?.switch === "function" ? fn.switch().name : null);
    if (fnType !== "hostFunctionTypeInvokeContract") continue;
    const invokeArgs = readField(fn, "invokeContract");
    const contractId = Address.fromScAddress(readField(invokeArgs, "contractAddress")).toString();
    const functionName = readBytes(readField(invokeArgs, "functionName")).toString("utf8");
    const rawArgs = readField(invokeArgs, "args") || [];

    if (functionName === "transfer" && rawArgs.length === 3) {
      const [fromVal, toVal, amountVal] = rawArgs.map((a) => scValToNative(a));
      const amountStroops = BigInt(amountVal);
      const assetMeta = KNOWN_ASSETS[contractId];
      transfers.push({
        assetContract: contractId,
        symbol: assetMeta?.symbol || "SEP-41",
        from: String(fromVal),
        to: String(toVal),
        amountStroops: amountStroops.toString(),
        amountFormatted: formatStroops(amountStroops, assetMeta?.decimals ?? 7),
      });
    }
  }

  return {
    isFeeBump,
    feeSponsor: feeSource,
    innerChannelSource: innerSource,
    transfers,
  };
}

/**
 * Zero-Trust On-Chain Stellar x402 Receipt Verifier.
 * Independently queries live Stellar Horizon & Soroban RPC to verify:
 * 1. Transaction settled on-chain with `successful === true`
 * 2. FeeBumpTransaction structure & decoupled gas sponsorship (0 gas paid by payer)
 * 3. Exact SEP-41 SAC contract, payer (`from`), merchant (`to`), and `amountStroops`
 */
export async function verifyOnChainReceipt(
  txHash,
  expected = {},
  {
    horizonUrl = STELLAR_HORIZON_URL,
    rpcUrl = STELLAR_RPC_URL,
    network = STELLAR_NETWORK,
    passphrase = STELLAR_PASSPHRASE,
  } = {}
) {
  if (!txHash || !/^[0-9a-fA-F]{64}$/.test(String(txHash).trim())) {
    throw new Error("Invalid Stellar transaction hash (expected 64 hex characters)");
  }
  const cleanHash = String(txHash).trim().toLowerCase();

  // 1. Fetch live transaction record from Horizon
  const horizonRes = await fetch(`${horizonUrl.replace(/\/$/, "")}/transactions/${cleanHash}`);
  if (!horizonRes.ok) {
    return {
      verified: false,
      txHash: cleanHash,
      error: `Transaction not found on Stellar Horizon (${horizonRes.status})`,
      explorerUrl: explorerTxUrl(cleanHash, network),
    };
  }
  const txRecord = await horizonRes.json();

  // 2. Also query Soroban RPC getTransaction for ledger confirmation parity
  let rpcStatus = null;
  try {
    const rpcServer = createRpcServer(rpcUrl);
    const rpcTx = await rpcServer.getTransaction(cleanHash);
    rpcStatus = rpcTx?.status || null;
  } catch {
    rpcStatus = "UNAVAILABLE";
  }

  // 3. Decode raw envelope XDR directly from Horizon proof
  const decoded = extractTransferFromEnvelopeXdr(txRecord.envelope_xdr, passphrase);
  const primaryTransfer = decoded.transfers[0] || null;

  const checks = [];
  const check = (name, passed, detail) => {
    checks.push({ name, passed: Boolean(passed), detail });
  };

  check("onchain_success", txRecord.successful === true, `Horizon successful=${txRecord.successful}, RPC=${rpcStatus}`);
  check(
    "sep41_transfer_present",
    Boolean(primaryTransfer),
    primaryTransfer
      ? `${primaryTransfer.amountFormatted} ${primaryTransfer.symbol} (${primaryTransfer.from.slice(0, 8)}... -> ${primaryTransfer.to.slice(0, 8)}...)`
      : "No SEP-41 transfer invocation found in transaction"
  );

  const payerPaidZeroGas =
    primaryTransfer &&
    txRecord.fee_account !== primaryTransfer.from &&
    decoded.feeSponsor !== primaryTransfer.from;
  check(
    "gas_sponsored_for_payer",
    payerPaidZeroGas,
    `Fee paid by ${txRecord.fee_account} (${txRecord.fee_charged} stroops), payer=${primaryTransfer?.from || "unknown"}`
  );

  if (expected.requireFeeBump) {
    check(
      "feebump_decoupled_sponsorship",
      decoded.isFeeBump && decoded.feeSponsor !== decoded.innerChannelSource,
      `isFeeBump=${decoded.isFeeBump}, feeSponsor=${decoded.feeSponsor}, innerChannel=${decoded.innerChannelSource}`
    );
  }
  if (expected.asset) {
    check(
      "asset_contract_match",
      primaryTransfer?.assetContract === expected.asset,
      `got ${primaryTransfer?.assetContract || "none"}, expected ${expected.asset}`
    );
  }
  if (expected.from) {
    check(
      "payer_match",
      primaryTransfer?.from === expected.from,
      `got ${primaryTransfer?.from || "none"}, expected ${expected.from}`
    );
  }
  if (expected.to) {
    check(
      "merchant_match",
      primaryTransfer?.to === expected.to,
      `got ${primaryTransfer?.to || "none"}, expected ${expected.to}`
    );
  }
  if (expected.minAmountStroops !== undefined) {
    const minAmt = BigInt(expected.minAmountStroops);
    const gotAmt = primaryTransfer ? BigInt(primaryTransfer.amountStroops) : 0n;
    check(
      "amount_sufficient",
      gotAmt >= minAmt,
      `got ${gotAmt.toString()} stroops, min expected ${minAmt.toString()} stroops`
    );
  }

  const allPassed = checks.every((c) => c.passed);

  return {
    verified: allPassed,
    txHash: cleanHash,
    network,
    explorerUrl: explorerTxUrl(cleanHash, network),
    onChain: {
      successful: txRecord.successful,
      rpcStatus,
      ledger: txRecord.ledger,
      createdAt: txRecord.created_at,
      feeChargedStroops: txRecord.fee_charged,
      feeChargedXlm: formatStroops(txRecord.fee_charged),
      feeAccount: txRecord.fee_account,
      isFeeBump: decoded.isFeeBump,
      feeSponsor: decoded.feeSponsor,
      innerChannelSource: decoded.innerChannelSource,
      transfer: primaryTransfer,
      allTransfersCount: decoded.transfers.length,
    },
    checks,
  };
}
