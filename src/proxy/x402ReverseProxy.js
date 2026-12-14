import express from "express";

/**
 * Zero-Code-Change Guarded x402 Reverse Proxy Router.
 * Allows ANY HTTP client (curl, Python requests, Go, Rust, LangChain) to safely pay
 * Stellar x402 APIs without importing @x402/stellar or handling Soroban XDR.
 *
 * Usage:
 *   GET /proxy?target=http://127.0.0.1:4020/api/v1/ledger/pulse
 *   Headers:
 *     X-OrbitGuard-Session: research-agent   (optional scoped session ID)
 *     X-OrbitGuard-Target:  <url>            (alternative to ?target=)
 */
export function createX402ReverseProxyRouter({
  agentClient,
  allowedHosts = ["127.0.0.1", "localhost"],
  allowExternalHosts = false,
} = {}) {
  const router = express.Router();

  router.all("/", async (req, res) => {
    const rawTarget = req.query.target || req.headers["x-orbitguard-target"];
    if (!rawTarget) {
      return res.status(400).json({
        error: "Missing target URL. Provide ?target=https://... or X-OrbitGuard-Target header.",
      });
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(String(rawTarget));
    } catch {
      return res.status(400).json({ error: `Invalid target URL: ${rawTarget}` });
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return res.status(400).json({ error: `Unsupported protocol: ${parsedUrl.protocol}` });
    }

    if (!allowExternalHosts && !allowedHosts.includes(parsedUrl.hostname)) {
      return res.status(403).json({
        blocked: true,
        layer: "PROXY_HOST_ALLOWLIST",
        error: `Target host '${parsedUrl.hostname}' is not in proxy allowedHosts (${allowedHosts.join(", ")})`,
      });
    }

    const sessionId = req.headers["x-orbitguard-session"]
      ? String(req.headers["x-orbitguard-session"])
      : undefined;

    const fetchOpts = {
      method: req.method,
      headers: {},
    };
    if (req.method !== "GET" && req.method !== "HEAD" && req.body !== undefined) {
      fetchOpts.headers["Content-Type"] = "application/json";
      fetchOpts.body = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
    }

    try {
      const outcome = await agentClient.guardedFetch(parsedUrl.toString(), fetchOpts, {
        sessionId,
      });

      if (outcome.escalated) {
        res.setHeader("X-OrbitGuard-Status", "PENDING_HUMAN_APPROVAL");
        res.setHeader("X-OrbitGuard-Approval-Id", outcome.approval.id);
        return res.status(202).json({
          status: "PENDING_HUMAN_APPROVAL",
          sessionId: sessionId || null,
          approval: outcome.approval,
          approveEndpoint: `/mission/approvals/${outcome.approval.id}/approve`,
          rejectEndpoint: `/mission/approvals/${outcome.approval.id}/reject`,
        });
      }

      if (outcome.blockedByFirewall || outcome.blockedBySession) {
        res.setHeader("X-OrbitGuard-Status", "BLOCKED");
        res.setHeader("X-OrbitGuard-Rule", outcome.rule || "BLOCKED");
        return res.status(403).json({
          blocked: true,
          layer: outcome.blockedBySession ? "SESSION_POLICY" : "SOROBAN_XDR_FIREWALL",
          rule: outcome.rule,
          reason: outcome.reason,
          sessionId: sessionId || null,
        });
      }

      res.setHeader("X-OrbitGuard-Paid", String(Boolean(outcome.paid)));
      if (sessionId) res.setHeader("X-OrbitGuard-Session", sessionId);
      if (outcome.receipt?.transaction) {
        res.setHeader("X-OrbitGuard-Tx-Hash", outcome.receipt.transaction);
        res.setHeader("X-OrbitGuard-Explorer-Url", outcome.receipt.explorerUrl || "");
      }

      return res.status(outcome.status || 200).json({
        proxied: true,
        targetUrl: parsedUrl.toString(),
        sessionId: sessionId || null,
        paid: Boolean(outcome.paid),
        receipt: outcome.receipt || null,
        upstream: outcome.body,
      });
    } catch (err) {
      return res.status(502).json({
        error: "Reverse proxy upstream error",
        details: err.message,
      });
    }
  });

  return router;
}
