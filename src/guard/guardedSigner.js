/**
 * Drop-in SEP-43 ClientStellarSigner wrapper for @x402/stellar.
 * Intercepts every `signAuthEntry(entryPreimageXdr, opts)` call, decodes the raw
 * Soroban HashIdPreimage XDR, and enforces OrbitGuardPolicyEngine BEFORE the
 * underlying Ed25519 private key ever produces a signature.
 */
export function createGuardedStellarSigner(innerSigner, policyEngine, options = {}) {
  if (!innerSigner || typeof innerSigner.signAuthEntry !== "function" || !innerSigner.address) {
    throw new Error("createGuardedStellarSigner requires a valid ClientStellarSigner");
  }
  if (!policyEngine || typeof policyEngine.evaluatePreimage !== "function") {
    throw new Error("createGuardedStellarSigner requires an OrbitGuardPolicyEngine");
  }

  const getCurrentLedger = options.getCurrentLedger || null;
  let activeContext = {};

  return {
    address: innerSigner.address,

    setRequestContext(ctx = {}) {
      activeContext = { ...ctx };
    },

    async signAuthEntry(entryPreimageXdr, opts) {
      let currentLedger = options.staticCurrentLedger ?? null;
      if (typeof getCurrentLedger === "function") {
        try {
          currentLedger = await getCurrentLedger();
        } catch {
          // If ledger lookup fails, policy engine still enforces the other 7 rules
        }
      }

      policyEngine.evaluatePreimage({
        preimageXdr: entryPreimageXdr,
        signerAddress: innerSigner.address,
        currentLedger,
        context: activeContext,
      });

      return innerSigner.signAuthEntry(entryPreimageXdr, opts);
    },

    ...(innerSigner.signTransaction
      ? {
          // Intentionally block raw full-transaction signing for guarded AI agents by default
          async signTransaction(xdrStr, opts) {
            if (options.allowRawTransactionSigning) {
              return innerSigner.signTransaction(xdrStr, opts);
            }
            throw new Error(
              "[OrbitGuard Firewall: RAW_TX_SIGNING_DISABLED] Guarded x402 agent signers only sign inspected SorobanAuthorizationEntry preimages, never raw transactions."
            );
          },
        }
      : {}),
  };
}
