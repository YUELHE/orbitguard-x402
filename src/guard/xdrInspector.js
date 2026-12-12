import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";
import { KNOWN_ASSETS, formatStroops } from "../config/stellar.js";

function readField(obj, name) {
  if (!obj) return undefined;
  return typeof obj[name] === "function" ? obj[name]() : obj[name];
}

function readBytes(val) {
  if (!val) return Buffer.alloc(0);
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) return Buffer.from(val);
  if (val.value instanceof Uint8Array) return Buffer.from(val.value);
  if (val.bytes instanceof Uint8Array) return Buffer.from(val.bytes);
  if (typeof val === "string") return Buffer.from(val, "utf8");
  return Buffer.from(val);
}

/**
 * Recursively decodes a SorobanAuthorizedInvocation XDR tree into a plain JS structure.
 * Supports @stellar/stellar-sdk v17+ property-based XDR objects.
 * Exposes hidden nested sub-invocations so the policy firewall can inspect or block them.
 */
function decodeAuthorizedInvocation(invocation) {
  const fn = readField(invocation, "function");
  const fnSwitch = fn?.type || (typeof fn?.switch === "function" ? fn.switch().name : "unknown");
  const rawSubs = readField(invocation, "subInvocations") || [];
  const subInvocations = rawSubs.map(decodeAuthorizedInvocation);

  if (fnSwitch === "sorobanAuthorizedFunctionTypeContractFn") {
    const contractFn = readField(fn, "contractFn");
    const contractAddress = readField(contractFn, "contractAddress");
    const contractId = Address.fromScAddress(contractAddress).toString();
    const rawFnName = readField(contractFn, "functionName");
    const functionName = readBytes(rawFnName).toString("utf8");
    const rawArgs = readField(contractFn, "args") || [];
    const args = rawArgs.map((arg) => {
      try {
        return scValToNative(arg);
      } catch {
        return { rawXdr: typeof arg?.toXDR === "function" ? arg.toXDR("base64") : String(arg) };
      }
    });

    const node = {
      type: "contractFn",
      contractId,
      functionName,
      args: args.map((a) => (typeof a === "bigint" ? a.toString() : a)),
      rawArgsCount: rawArgs.length,
      subInvocations,
    };

    // Detect standard SEP-41 transfer(from: Address, to: Address, amount: i128)
    if (functionName === "transfer" && rawArgs.length === 3) {
      const [fromArg, toArg, amountArg] = args;
      if (
        typeof fromArg === "string" &&
        typeof toArg === "string" &&
        (typeof amountArg === "bigint" || typeof amountArg === "number")
      ) {
        const amountStroops = BigInt(amountArg);
        const assetMeta = KNOWN_ASSETS[contractId];
        node.sep41Transfer = {
          assetContract: contractId,
          symbol: assetMeta?.symbol || "SEP-41",
          decimals: assetMeta?.decimals ?? 7,
          from: fromArg,
          to: toArg,
          amountStroops: amountStroops.toString(),
          amountFormatted: formatStroops(amountStroops, assetMeta?.decimals ?? 7),
        };
      }
    }

    return node;
  }

  return {
    type: fnSwitch,
    subInvocations,
  };
}

/**
 * Counts all nested sub-invocations across the entire invocation tree.
 */
function countSubInvocations(node) {
  if (!node || !Array.isArray(node.subInvocations)) return 0;
  let total = node.subInvocations.length;
  for (const child of node.subInvocations) {
    total += countSubInvocations(child);
  }
  return total;
}

/**
 * Decodes a base64 Soroban HashIdPreimage XDR passed into SEP-43 signAuthEntry().
 * Strictly validates that the preimage is `envelopeTypeSorobanAuthorization`.
 */
export function inspectAuthEntryPreimage(preimageXdrBase64) {
  if (typeof preimageXdrBase64 !== "string" || preimageXdrBase64.trim().length === 0) {
    throw new Error("Invalid preimage XDR: expected non-empty base64 string");
  }

  let preimage;
  try {
    preimage = xdr.HashIdPreimage.fromXDR(preimageXdrBase64, "base64");
  } catch (err) {
    throw new Error(`Malformed HashIdPreimage XDR: ${err.message}`);
  }

  const envelopeType =
    preimage?.type || (typeof preimage?.switch === "function" ? preimage.switch().name : "unknown");
  if (
    envelopeType !== "envelopeTypeSorobanAuthorization" &&
    envelopeType !== "envelopeTypeSorobanAuthorizationWithAddress"
  ) {
    throw new Error(`Unsupported HashIdPreimage envelope type: ${envelopeType}`);
  }

  const isCap71V2 = envelopeType === "envelopeTypeSorobanAuthorizationWithAddress";
  const auth = isCap71V2
    ? readField(preimage, "sorobanAuthorizationWithAddress")
    : readField(preimage, "sorobanAuthorization");

  const networkIdHex = readBytes(readField(auth, "networkId")).toString("hex");
  const nonce = String(readField(auth, "nonce"));
  const signatureExpirationLedger = Number(readField(auth, "signatureExpirationLedger"));
  const rawPreimageAddr = isCap71V2 ? readField(auth, "address") : null;
  const preimageAddress = rawPreimageAddr ? Address.fromScAddress(rawPreimageAddr).toString() : null;
  const rootInvocation = decodeAuthorizedInvocation(readField(auth, "invocation"));
  const totalSubInvocations = countSubInvocations(rootInvocation);

  return {
    envelopeType,
    cap71Version: isCap71V2 ? "v2-with-address" : "v1",
    preimageAddress,
    networkIdHex,
    nonce,
    signatureExpirationLedger,
    rootInvocation,
    totalSubInvocations,
    sep41Transfer: rootInvocation.sep41Transfer || null,
    xdrLengthBytes: Buffer.from(preimageXdrBase64, "base64").length,
  };
}
