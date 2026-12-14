import { randomBytes } from "node:crypto";
import { KNOWN_ASSETS, formatStroops } from "../config/stellar.js";

/**
 * Human-in-the-Loop Escalation Approval Queue.
 * Holds borderline x402 payment requests (between autoApproveMaxStroops and escalateMaxStroops)
 * so an operator can review the exact amount, asset contract, recipient, and target URL
 * before authorizing settlement through the 8-rule Soroban XDR Firewall.
 */
export class HumanApprovalQueue {
  constructor({ stateStore = null, defaultTtlMs = 15 * 60 * 1000 } = {}) {
    this.stateStore = stateStore;
    this.defaultTtlMs = defaultTtlMs;
    this.tickets = this.stateStore?.getSection("approvals") || [];
  }

  _persist() {
    if (this.stateStore) {
      this.stateStore.setSection("approvals", this.tickets);
    }
  }

  enqueue({
    sessionId,
    targetUrl,
    method = "GET",
    requestBody = null,
    paymentRequired,
    reason,
  }) {
    const req = paymentRequired?.accepts?.[0] || {};
    const assetMeta = KNOWN_ASSETS[req.asset];
    const now = Date.now();
    const ticket = {
      id: `apr_${now}_${randomBytes(3).toString("hex")}`,
      status: "PENDING",
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.defaultTtlMs).toISOString(),
      sessionId: sessionId || "default",
      targetUrl,
      method,
      requestBody,
      reason,
      paymentSummary: {
        network: req.network || "stellar:testnet",
        asset: req.asset || null,
        symbol: assetMeta?.symbol || "SEP-41",
        amountStroops: req.amount || "0",
        amountFormatted: formatStroops(req.amount || "0", assetMeta?.decimals ?? 7),
        payTo: req.payTo || null,
        areFeesSponsored: Boolean(req.extra?.areFeesSponsored),
      },
      paymentRequired,
      resolution: null,
    };

    this.tickets.unshift(ticket);
    if (this.tickets.length > 100) this.tickets.length = 100;
    this._persist();
    return ticket;
  }

  getTicket(approvalId) {
    const ticket = this.tickets.find((t) => t.id === approvalId) || null;
    if (ticket && ticket.status === "PENDING" && Date.now() > Date.parse(ticket.expiresAt)) {
      ticket.status = "EXPIRED";
      this._persist();
    }
    return ticket;
  }

  listTickets(statusFilter = null) {
    const now = Date.now();
    let changed = false;
    for (const t of this.tickets) {
      if (t.status === "PENDING" && now > Date.parse(t.expiresAt)) {
        t.status = "EXPIRED";
        changed = true;
      }
    }
    if (changed) this._persist();
    return statusFilter
      ? this.tickets.filter((t) => t.status === statusFilter)
      : [...this.tickets];
  }

  reject(approvalId, operatorNote = "Rejected by human operator") {
    const ticket = this.getTicket(approvalId);
    if (!ticket) throw new Error(`Approval ticket not found: ${approvalId}`);
    if (ticket.status !== "PENDING") {
      throw new Error(`Approval ticket ${approvalId} is already ${ticket.status}`);
    }
    ticket.status = "REJECTED";
    ticket.resolution = {
      decidedAt: new Date().toISOString(),
      decision: "REJECTED",
      note: operatorNote,
    };
    this._persist();
    return ticket;
  }

  async approveAndExecute(approvalId, executeFn, operatorNote = "Approved once by human operator") {
    const ticket = this.getTicket(approvalId);
    if (!ticket) throw new Error(`Approval ticket not found: ${approvalId}`);
    if (ticket.status !== "PENDING") {
      throw new Error(`Approval ticket ${approvalId} is already ${ticket.status}`);
    }

    const result = await executeFn(ticket);
    if (result?.paid) {
      ticket.status = "APPROVED_AND_SETTLED";
      ticket.resolution = {
        decidedAt: new Date().toISOString(),
        decision: "APPROVED",
        note: operatorNote,
        txHash: result.receipt?.transaction || null,
        explorerUrl: result.receipt?.explorerUrl || null,
      };
    } else if (result?.blockedByFirewall) {
      ticket.status = "BLOCKED_BY_FIREWALL";
      ticket.resolution = {
        decidedAt: new Date().toISOString(),
        decision: "BLOCKED",
        rule: result.rule,
        reason: result.reason,
      };
    } else {
      ticket.status = "FAILED";
      ticket.resolution = {
        decidedAt: new Date().toISOString(),
        decision: "FAILED",
        status: result?.status || 500,
      };
    }
    this._persist();
    return { ticket, result };
  }
}
