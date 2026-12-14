import { createHash } from "node:crypto";
import {
  DEFAULT_XLM_SAC_ADDRESS,
  STELLAR_PASSPHRASE,
  USDC_TESTNET_ADDRESS,
  formatStroops,
} from "../config/stellar.js";
import { inspectAuthEntryPreimage } from "./xdrInspector.js";

export class PolicyViolationError extends Error {
  constructor(rule, message, details = {}) {
    super(`[OrbitGuard Firewall: ${rule}] ${message}`);
    this.name = "PolicyViolationError";
    this.rule = rule;
    this.details = details;
  }
}

export function getExpectedNetworkIdHex(networkPassphrase = STELLAR_PASSPHRASE) {
  return createHash("sha256").update(networkPassphrase, "utf8").digest("hex");
}

/**
 * Deterministic 8-rule cryptographic spending policy engine for Stellar x402 AI Agents.
 */
export class OrbitGuardPolicyEngine {
  constructor(options = {}) {
    this.policy = {
      networkPassphrase: options.networkPassphrase || STELLAR_PASSPHRASE,
      allowedAssets: options.allowedAssets || [DEFAULT_XLM_SAC_ADDRESS, USDC_TESTNET_ADDRESS],
      allowedRecipients: options.allowedRecipients || [], // empty = allow any valid non-blocked recipient
      blockedRecipients: options.blockedRecipients || [],
      maxPerTxStroops: BigInt(options.maxPerTxStroops ?? 5_000_000n), // default 0.5 XLM
      maxWindowBudgetStroops: BigInt(options.maxWindowBudgetStroops ?? 25_000_000n), // default 2.5 XLM
      budgetWindowMs: Number(options.budgetWindowMs ?? 60 * 60 * 1000), // 1 hour rolling window
      maxExpirationLedgers: Number(options.maxExpirationLedgers ?? 30), // ~150 seconds max TTL
      allowSubInvocations: Boolean(options.allowSubInvocations ?? false),
      requireExpectedNetworkId: options.requireExpectedNetworkId !== false,
    };

    this.stateStore = options.stateStore || null;
    const savedSpend = this.stateStore?.getSection("spendEvents") || [];
    this.spendEvents = savedSpend.map((e) => ({
      ...e,
      amountStroops: BigInt(e.amountStroops),
    }));
    this.seenNonces = new Set(this.stateStore?.getSection("seenNonces") || []);
    this.auditLog = this.stateStore?.getSection("auditLog") || [];
  }

  _persistState() {
    if (!this.stateStore) return;
    this.stateStore.data.spendEvents = this.spendEvents.map((e) => ({
      ...e,
      amountStroops: e.amountStroops.toString(),
    }));
    this.stateStore.data.seenNonces = Array.from(this.seenNonces).slice(-500);
    this.stateStore.data.auditLog = this.auditLog.slice(0, 200);
    this.stateStore.save();
  }

  getPolicySnapshot() {
    this._pruneSpendWindow();
    const spentStroops = this.getWindowSpentStroops();
    const remainingStroops =
      this.policy.maxWindowBudgetStroops > spentStroops
        ? this.policy.maxWindowBudgetStroops - spentStroops
        : 0n;

    return {
      networkPassphrase: this.policy.networkPassphrase,
      expectedNetworkIdHex: getExpectedNetworkIdHex(this.policy.networkPassphrase),
      allowedAssets: [...this.policy.allowedAssets],
      allowedRecipients: [...this.policy.allowedRecipients],
      blockedRecipients: [...this.policy.blockedRecipients],
      maxPerTxStroops: this.policy.maxPerTxStroops.toString(),
      maxPerTxFormatted: formatStroops(this.policy.maxPerTxStroops),
      maxWindowBudgetStroops: this.policy.maxWindowBudgetStroops.toString(),
      maxWindowBudgetFormatted: formatStroops(this.policy.maxWindowBudgetStroops),
      windowSpentStroops: spentStroops.toString(),
      windowSpentFormatted: formatStroops(spentStroops),
      windowRemainingStroops: remainingStroops.toString(),
      windowRemainingFormatted: formatStroops(remainingStroops),
      budgetWindowMs: this.policy.budgetWindowMs,
      maxExpirationLedgers: this.policy.maxExpirationLedgers,
      allowSubInvocations: this.policy.allowSubInvocations,
      totalAuditEntries: this.auditLog.length,
      blockedCount: this.auditLog.filter((e) => e.decision === "DENY").length,
      approvedCount: this.auditLog.filter((e) => e.decision === "ALLOW").length,
    };
  }

  updatePolicy(patch = {}) {
    if (patch.maxPerTxStroops !== undefined) {
      const v = BigInt(patch.maxPerTxStroops);
      if (v <= 0n) throw new Error("maxPerTxStroops must be > 0");
      this.policy.maxPerTxStroops = v;
    }
    if (patch.maxWindowBudgetStroops !== undefined) {
      const v = BigInt(patch.maxWindowBudgetStroops);
      if (v <= 0n) throw new Error("maxWindowBudgetStroops must be > 0");
      this.policy.maxWindowBudgetStroops = v;
    }
    if (patch.maxExpirationLedgers !== undefined) {
      const v = Number(patch.maxExpirationLedgers);
      if (!Number.isInteger(v) || v <= 0) throw new Error("maxExpirationLedgers must be a positive integer");
      this.policy.maxExpirationLedgers = v;
    }
    if (Array.isArray(patch.allowedAssets)) {
      this.policy.allowedAssets = [...patch.allowedAssets];
    }
    if (Array.isArray(patch.allowedRecipients)) {
      this.policy.allowedRecipients = [...patch.allowedRecipients];
    }
    if (Array.isArray(patch.blockedRecipients)) {
      this.policy.blockedRecipients = [...patch.blockedRecipients];
    }
    if (patch.allowSubInvocations !== undefined) {
      this.policy.allowSubInvocations = Boolean(patch.allowSubInvocations);
    }
    return this.getPolicySnapshot();
  }

  _pruneSpendWindow(now = Date.now()) {
    const cutoff = now - this.policy.budgetWindowMs;
    this.spendEvents = this.spendEvents.filter((e) => e.timestamp >= cutoff);
  }

  getWindowSpentStroops(now = Date.now()) {
    this._pruneSpendWindow(now);
    return this.spendEvents.reduce((sum, e) => sum + e.amountStroops, 0n);
  }

  _recordAudit(entry) {
    const record = {
      id: `aud_${Date.now()}_${this.auditLog.length + 1}`,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.auditLog.unshift(record);
    if (this.auditLog.length > 200) this.auditLog.length = 200;
    this._persistState();
    return record;
  }

  getAuditLog(limit = 50) {
    return this.auditLog.slice(0, limit);
  }

  /**
   * Evaluates a raw base64 HashIdPreimage XDR against all 8 deterministic firewall rules.
   * Throws PolicyViolationError if ANY rule fails; records audit trail for both ALLOW and DENY.
   */
  evaluatePreimage({ preimageXdr, signerAddress, currentLedger, context = {}, dryRun = false }) {
    let decoded;
    try {
      decoded = inspectAuthEntryPreimage(preimageXdr);
    } catch (err) {
      const violation = new PolicyViolationError("INVALID_XDR", err.message);
      if (!dryRun) {
        this._recordAudit({
          decision: "DENY",
          rule: violation.rule,
          reason: violation.message,
          decoded: null,
          context,
        });
      }
      throw violation;
    }

    const fail = (rule, reason, extra = {}) => {
      const violation = new PolicyViolationError(rule, reason, { decoded, ...extra });
      if (!dryRun) {
        this._recordAudit({
          decision: "DENY",
          rule,
          reason,
          decoded,
          context,
        });
      }
      throw violation;
    };

    // Rule 1: Network ID verification (prevents cross-network signature phishing)
    if (this.policy.requireExpectedNetworkId) {
      const expectedHex = getExpectedNetworkIdHex(this.policy.networkPassphrase);
      if (decoded.networkIdHex !== expectedHex) {
        fail(
          "NETWORK_ID_MISMATCH",
          `Auth entry targets unexpected networkId ${decoded.networkIdHex.slice(0, 12)}... (expected ${expectedHex.slice(0, 12)}...)`
        );
      }
    }

    // Rule 1b: Immediate nonce replay guard
    if (!dryRun && this.seenNonces.has(decoded.nonce)) {
      fail("NONCE_REPLAY", `Authorization nonce ${decoded.nonce} was already signed`);
    }

    // Rule 2: Zero Hidden Sub-Invocations (blocks piggybacked approvals / contract drains)
    if (!this.policy.allowSubInvocations && decoded.totalSubInvocations > 0) {
      fail(
        "HIDDEN_SUB_INVOCATION",
        `Detected ${decoded.totalSubInvocations} nested sub-invocation(s) inside Soroban authorization entry`
      );
    }

    // Rule 3: Strict SEP-41 transfer(from, to, amount) verification
    const transfer = decoded.sep41Transfer;
    if (!transfer) {
      fail(
        "NON_TRANSFER_INVOCATION",
        `Only SEP-41 transfer(from, to, amount) is permitted; got ${decoded.rootInvocation.type}:${decoded.rootInvocation.functionName || "unknown"}`
      );
    }

    // Rule 4: Payer & CAP-71 address binding (`from` and CAP-71 preimage address must equal guarded signer)
    if (signerAddress && decoded.preimageAddress && decoded.preimageAddress !== signerAddress) {
      fail(
        "CAP71_ADDRESS_MISMATCH",
        `CAP-71 preimage address (${decoded.preimageAddress}) does not match guarded signer (${signerAddress})`
      );
    }
    if (signerAddress && transfer.from !== signerAddress) {
      fail(
        "PAYER_MISMATCH",
        `Transfer 'from' (${transfer.from}) does not match guarded signer (${signerAddress})`
      );
    }

    // Rule 5: Asset contract allowlist
    if (
      this.policy.allowedAssets.length > 0 &&
      !this.policy.allowedAssets.includes(transfer.assetContract)
    ) {
      fail(
        "UNAPPROVED_ASSET",
        `Asset contract ${transfer.assetContract} is not in allowedAssets policy`
      );
    }

    // Rule 6: Recipient blocklist / allowlist
    if (this.policy.blockedRecipients.includes(transfer.to)) {
      fail("BLOCKED_RECIPIENT", `Recipient ${transfer.to} is explicitly blocked by policy`);
    }
    if (
      this.policy.allowedRecipients.length > 0 &&
      !this.policy.allowedRecipients.includes(transfer.to)
    ) {
      fail(
        "UNAPPROVED_RECIPIENT",
        `Recipient ${transfer.to} is not in allowedRecipients policy`
      );
    }

    // Rule 7: Per-transaction and rolling-window spending caps
    const amountStroops = BigInt(transfer.amountStroops);
    if (amountStroops <= 0n) {
      fail("INVALID_AMOUNT", `Transfer amount must be > 0 stroops; got ${amountStroops}`);
    }
    if (amountStroops > this.policy.maxPerTxStroops) {
      fail(
        "PER_TX_CAP_EXCEEDED",
        `Requested ${formatStroops(amountStroops)} ${transfer.symbol} exceeds per-tx cap of ${formatStroops(this.policy.maxPerTxStroops)}`
      );
    }
    const spentSoFar = this.getWindowSpentStroops();
    if (spentSoFar + amountStroops > this.policy.maxWindowBudgetStroops) {
      fail(
        "WINDOW_BUDGET_EXCEEDED",
        `Cumulative spend ${formatStroops(spentSoFar + amountStroops)} exceeds rolling budget cap of ${formatStroops(this.policy.maxWindowBudgetStroops)}`
      );
    }

    // Rule 8: Expiration ledger TTL bound & nonce replay guard
    if (typeof currentLedger === "number" && currentLedger > 0) {
      const ledgerDelta = decoded.signatureExpirationLedger - currentLedger;
      if (ledgerDelta <= 0) {
        fail(
          "ALREADY_EXPIRED_AUTH",
          `Auth entry expiration ledger ${decoded.signatureExpirationLedger} is already <= current ledger ${currentLedger}`
        );
      }
      if (ledgerDelta > this.policy.maxExpirationLedgers) {
        fail(
          "EXPIRATION_TTL_TOO_LONG",
          `Auth entry TTL of ${ledgerDelta} ledgers exceeds maxExpirationLedgers (${this.policy.maxExpirationLedgers})`
        );
      }
    }

    if (!dryRun) {
      this.seenNonces.add(decoded.nonce);
      this.spendEvents.push({
        timestamp: Date.now(),
        amountStroops,
        assetContract: transfer.assetContract,
        to: transfer.to,
        nonce: decoded.nonce,
        status: "signed",
      });
      this._recordAudit({
        decision: "ALLOW",
        rule: "ALL_CHECKS_PASSED",
        reason: `Authorized ${transfer.amountFormatted} ${transfer.symbol} to ${transfer.to.slice(0, 8)}...`,
        decoded,
        context,
      });
    }

    return {
      decision: "ALLOW",
      decoded,
    };
  }
}
