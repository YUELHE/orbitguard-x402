import { randomBytes } from "node:crypto";
import {
  DEFAULT_XLM_SAC_ADDRESS,
  USDC_TESTNET_ADDRESS,
  formatStroops,
} from "../config/stellar.js";

export class SessionPolicyError extends Error {
  constructor(rule, message, details = {}) {
    super(`[OrbitGuard Session: ${rule}] ${message}`);
    this.name = "SessionPolicyError";
    this.rule = rule;
    this.details = details;
  }
}

/**
 * Multi-Agent Scoped Session Manager.
 * Allows operators to issue isolated least-privilege session policies for distinct
 * AI agents (e.g., research-agent, audit-agent, proxy-agent) sharing a Stellar wallet,
 * with per-session path scopes, rolling budgets, tiered human-approval escalation,
 * and an instant kill-switch.
 */
export class AgentSessionManager {
  constructor({ stateStore = null } = {}) {
    this.stateStore = stateStore;
    this.sessions = new Map();

    if (this.stateStore) {
      const saved = this.stateStore.getSection("sessions") || {};
      for (const [id, session] of Object.entries(saved)) {
        this.sessions.set(id, session);
      }
    }

    if (this.sessions.size === 0) {
      this._seedDefaultSessions();
    }
  }

  _seedDefaultSessions() {
    this.createSession({
      sessionId: "research-agent",
      name: "Research Telemetry Agent",
      role: "Low-cost read-only Stellar ledger & account queries",
      allowedPathPrefixes: ["/api/v1/ledger", "/api/v1/agent", "/api/v1/xdr", "/api/v1/demo"],
      autoApproveMaxStroops: "600000", // <= 0.06 XLM auto-approved
      escalateMaxStroops: "2000000", // 0.06 - 0.20 XLM pauses for human approval!
      maxWindowBudgetStroops: "5000000", // 0.50 XLM/hr rolling session budget
      budgetWindowMs: 60 * 60 * 1000,
    });

    this.createSession({
      sessionId: "audit-agent",
      name: "Soroban XDR Audit Agent",
      role: "Automated XDR auditing with higher auto-approve threshold",
      allowedPathPrefixes: ["/api/v1/xdr", "/api/v1/ledger", "/api/v1/agent"],
      autoApproveMaxStroops: "1500000", // <= 0.15 XLM auto-approved
      escalateMaxStroops: "5000000", // 0.15 - 0.50 XLM escalates to human
      maxWindowBudgetStroops: "10000000", // 1.00 XLM/hr
      budgetWindowMs: 60 * 60 * 1000,
    });
  }

  _persist() {
    if (!this.stateStore) return;
    const obj = {};
    for (const [id, session] of this.sessions.entries()) {
      obj[id] = session;
    }
    this.stateStore.setSection("sessions", obj);
  }

  createSession(config = {}) {
    const sessionId =
      config.sessionId || `sess_${randomBytes(4).toString("hex")}`;
    const autoApproveMaxStroops = BigInt(config.autoApproveMaxStroops ?? 500_000n);
    const escalateMaxStroops = BigInt(
      config.escalateMaxStroops ?? autoApproveMaxStroops * 4n
    );
    const maxWindowBudgetStroops = BigInt(config.maxWindowBudgetStroops ?? 5_000_000n);

    if (autoApproveMaxStroops <= 0n) {
      throw new Error("autoApproveMaxStroops must be > 0");
    }
    if (escalateMaxStroops < autoApproveMaxStroops) {
      throw new Error("escalateMaxStroops must be >= autoApproveMaxStroops");
    }
    if (maxWindowBudgetStroops < autoApproveMaxStroops) {
      throw new Error("maxWindowBudgetStroops must be >= autoApproveMaxStroops");
    }

    const session = {
      sessionId,
      name: config.name || sessionId,
      role: config.role || "Autonomous x402 Agent",
      active: config.active !== false,
      createdAt: new Date().toISOString(),
      expiresAt: config.expiresAt || null,
      allowedPathPrefixes: Array.isArray(config.allowedPathPrefixes)
        ? [...config.allowedPathPrefixes]
        : [],
      allowedAssets:
        Array.isArray(config.allowedAssets) && config.allowedAssets.length > 0
          ? [...config.allowedAssets]
          : [DEFAULT_XLM_SAC_ADDRESS, USDC_TESTNET_ADDRESS],
      autoApproveMaxStroops: autoApproveMaxStroops.toString(),
      escalateMaxStroops: escalateMaxStroops.toString(),
      maxWindowBudgetStroops: maxWindowBudgetStroops.toString(),
      budgetWindowMs: Number(config.budgetWindowMs ?? 60 * 60 * 1000),
      spendEvents: [],
    };

    this.sessions.set(sessionId, session);
    this._persist();
    return this.getSessionSnapshot(sessionId);
  }

  revokeSession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new SessionPolicyError("SESSION_NOT_FOUND", `Unknown session: ${sessionId}`);
    session.active = false;
    session.revokedAt = new Date().toISOString();
    this._persist();
    return this.getSessionSnapshot(sessionId);
  }

  reactivateSession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new SessionPolicyError("SESSION_NOT_FOUND", `Unknown session: ${sessionId}`);
    session.active = true;
    delete session.revokedAt;
    this._persist();
    return this.getSessionSnapshot(sessionId);
  }

  _pruneSessionSpend(session, now = Date.now()) {
    const cutoff = now - session.budgetWindowMs;
    session.spendEvents = (session.spendEvents || []).filter((e) => e.timestamp >= cutoff);
  }

  getSessionSpentStroops(sessionId, now = Date.now()) {
    const session = this.sessions.get(sessionId);
    if (!session) return 0n;
    this._pruneSessionSpend(session, now);
    return session.spendEvents.reduce((sum, e) => sum + BigInt(e.amountStroops), 0n);
  }

  recordSessionSpend(sessionId, { amountStroops, asset, targetUrl, txHash = null }) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this._pruneSessionSpend(session);
    session.spendEvents.push({
      timestamp: Date.now(),
      amountStroops: String(amountStroops),
      asset,
      targetUrl,
      txHash,
    });
    this._persist();
  }

  getSessionSnapshot(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    const spent = this.getSessionSpentStroops(sessionId);
    const maxBudget = BigInt(s.maxWindowBudgetStroops);
    const remaining = maxBudget > spent ? maxBudget - spent : 0n;
    return {
      ...s,
      autoApproveMaxFormatted: formatStroops(s.autoApproveMaxStroops),
      escalateMaxFormatted: formatStroops(s.escalateMaxStroops),
      maxWindowBudgetFormatted: formatStroops(s.maxWindowBudgetStroops),
      windowSpentStroops: spent.toString(),
      windowSpentFormatted: formatStroops(spent),
      windowRemainingStroops: remaining.toString(),
      windowRemainingFormatted: formatStroops(remaining),
      txCountInWindow: s.spendEvents.length,
    };
  }

  listSessions() {
    return Array.from(this.sessions.keys()).map((id) => this.getSessionSnapshot(id));
  }

  /**
   * Evaluates a proposed x402 payment against the scoped agent session policy.
   * Returns { verdict: "ALLOW" } or { verdict: "ESCALATE", ... } or throws SessionPolicyError.
   */
  evaluatePayment({ sessionId, targetUrl, asset, amountStroops }) {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new SessionPolicyError("SESSION_NOT_FOUND", `Unknown agent session '${sessionId}'`);
    }
    if (!session.active) {
      throw new SessionPolicyError("SESSION_REVOKED", `Agent session '${sessionId}' has been revoked by kill-switch`);
    }
    if (session.expiresAt && Date.now() > Date.parse(session.expiresAt)) {
      throw new SessionPolicyError("SESSION_EXPIRED", `Agent session '${sessionId}' expired at ${session.expiresAt}`);
    }

    // Path prefix allowlist check
    if (session.allowedPathPrefixes.length > 0 && targetUrl) {
      let pathname = targetUrl;
      try {
        pathname = new URL(targetUrl).pathname;
      } catch {
        // Keep relative path as-is
      }
      const allowed = session.allowedPathPrefixes.some((prefix) => pathname.startsWith(prefix));
      if (!allowed) {
        throw new SessionPolicyError(
          "SESSION_PATH_FORBIDDEN",
          `Session '${sessionId}' is not permitted to pay endpoint path '${pathname}'`,
          { pathname, allowedPathPrefixes: session.allowedPathPrefixes }
        );
      }
    }

    // Asset allowlist check
    if (session.allowedAssets.length > 0 && asset && !session.allowedAssets.includes(asset)) {
      throw new SessionPolicyError(
        "SESSION_ASSET_FORBIDDEN",
        `Asset contract ${asset} is not authorized for session '${sessionId}'`
      );
    }

    const amount = BigInt(amountStroops);
    const autoMax = BigInt(session.autoApproveMaxStroops);
    const escalateMax = BigInt(session.escalateMaxStroops);
    const maxBudget = BigInt(session.maxWindowBudgetStroops);
    const spent = this.getSessionSpentStroops(sessionId);

    if (amount > escalateMax) {
      throw new SessionPolicyError(
        "SESSION_PER_TX_EXCEEDED",
        `Requested ${formatStroops(amount)} XLM exceeds session '${sessionId}' hard max of ${formatStroops(escalateMax)} XLM`
      );
    }

    if (spent + amount > maxBudget) {
      throw new SessionPolicyError(
        "SESSION_BUDGET_EXCEEDED",
        `Session '${sessionId}' rolling spend ${formatStroops(spent + amount)} XLM exceeds budget cap of ${formatStroops(maxBudget)} XLM`
      );
    }

    if (amount > autoMax) {
      return {
        verdict: "ESCALATE",
        rule: "HUMAN_APPROVAL_REQUIRED",
        reason: `Requested ${formatStroops(amount)} XLM exceeds session '${sessionId}' auto-approve cap (${formatStroops(autoMax)} XLM) but is within escalation ceiling (${formatStroops(escalateMax)} XLM). Queued for human operator approval.`,
        session: this.getSessionSnapshot(sessionId),
      };
    }

    return {
      verdict: "ALLOW",
      rule: "SESSION_AUTO_APPROVED",
      session: this.getSessionSnapshot(sessionId),
    };
  }
}
