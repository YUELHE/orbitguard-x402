import readline from "node:readline";
import { Keypair } from "@stellar/stellar-sdk";
import {
  DEFAULT_XLM_SAC_ADDRESS,
  STELLAR_NETWORK,
  fundWithFriendbot,
} from "../config/stellar.js";
import { OrbitGuardPolicyEngine } from "../guard/policyEngine.js";
import { inspectAuthEntryPreimage } from "../guard/xdrInspector.js";
import { AgentSessionManager } from "../sessions/sessionManager.js";
import { HumanApprovalQueue } from "../approvals/approvalQueue.js";
import { createGuardedAgentClient } from "../agent/guardedFetch.js";
import { verifyOnChainReceipt } from "../verifier/receiptVerifier.js";

/**
 * Pure stdio JSON-RPC 2.0 Model Context Protocol (MCP) Server for OrbitGuard-402.
 * Exposes 8 tools so any MCP-compatible AI agent (Claude, Antigravity, Cursor) can
 * manage scoped sessions, handle human-in-the-loop approvals, inspect Soroban CAP-71 XDR,
 * settle HTTP 402 APIs on Stellar, and independently verify on-chain FeeBump receipts.
 */
export function createMcpHandler({ agentClient, policyEngine, sessionManager = null, approvalQueue = null }) {
  const activeSessions = sessionManager || agentClient.sessionManager || new AgentSessionManager();
  const activeApprovals = approvalQueue || agentClient.approvalQueue || new HumanApprovalQueue();

  const tools = [
    {
      name: "orbitguard_policy_status",
      description:
        "Inspect the active OrbitGuard-402 Stellar spending firewall policy, remaining rolling budget, and audit counters.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "orbitguard_update_policy",
      description:
        "Update OrbitGuard spending limits (maxPerTxStroops, maxWindowBudgetStroops, maxExpirationLedgers, allowedRecipients, blockedRecipients).",
      inputSchema: {
        type: "object",
        properties: {
          maxPerTxStroops: { type: "string", description: "Max stroops per x402 payment (1 XLM = 10000000 stroops)" },
          maxWindowBudgetStroops: { type: "string", description: "Rolling window budget cap in stroops" },
          maxExpirationLedgers: { type: "number", description: "Max ledger TTL allowed on Soroban auth entries" },
          allowedRecipients: { type: "array", items: { type: "string" } },
          blockedRecipients: { type: "array", items: { type: "string" } },
        },
      },
    },
    {
      name: "orbitguard_inspect_xdr",
      description:
        "Decode and dry-run audit a base64 Soroban HashIdPreimage (CAP-71 V2 or V1) XDR against the active OrbitGuard firewall without signing.",
      inputSchema: {
        type: "object",
        required: ["preimageXdr"],
        properties: {
          preimageXdr: { type: "string", description: "Base64-encoded Soroban HashIdPreimage XDR" },
          currentLedger: { type: "number", description: "Optional current Stellar ledger sequence for TTL checks" },
        },
      },
    },
    {
      name: "orbitguard_fetch_402",
      description:
        "Autonomously call an HTTP endpoint; if it returns 402 Payment Required on Stellar, evaluate scoped session policy + 8-rule Soroban XDR Firewall, escalate to human approval if needed, or settle gaslessly via FeeBump Facilitator.",
      inputSchema: {
        type: "object",
        required: ["url"],
        properties: {
          url: { type: "string", description: "Target HTTP 402 API URL" },
          method: { type: "string", enum: ["GET", "POST"], default: "GET" },
          body: { type: "object", description: "Optional JSON body for POST requests" },
          sessionId: { type: "string", description: "Optional scoped agent session ID (e.g. research-agent)" },
        },
      },
    },
    {
      name: "orbitguard_receipts",
      description:
        "List settled Stellar x402 payment receipts (with stellar.expert tx links) and recent firewall audit events.",
      inputSchema: {
        type: "object",
        properties: {
          limit: { type: "number", default: 20 },
        },
      },
    },
    {
      name: "orbitguard_sessions",
      description:
        "List, create, revoke (kill-switch), or reactivate multi-agent scoped spending sessions.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "create", "revoke", "reactivate"], default: "list" },
          sessionId: { type: "string" },
          config: { type: "object" },
        },
      },
    },
    {
      name: "orbitguard_approvals",
      description:
        "List, approve (and settle), or reject pending human-in-the-loop escalation tickets.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "approve", "reject"], default: "list" },
          approvalId: { type: "string" },
          note: { type: "string" },
        },
      },
    },
    {
      name: "orbitguard_verify_tx",
      description:
        "Zero-trust on-chain verifier: independently queries live Stellar Horizon & Soroban RPC to prove FeeBump gas sponsorship and exact SEP-41 transfer settlement.",
      inputSchema: {
        type: "object",
        required: ["txHash"],
        properties: {
          txHash: { type: "string", description: "64-hex Stellar transaction hash" },
          requireFeeBump: { type: "boolean", default: true },
          asset: { type: "string" },
          to: { type: "string" },
          minAmountStroops: { type: "string" },
        },
      },
    },
  ];

  async function handleRequest(message) {
    const { id, method, params = {} } = message || {};

    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: {
            name: "orbitguard-x402-mcp",
            version: "1.0.0",
          },
        },
      };
    }

    if (method === "notifications/initialized") {
      return null;
    }

    if (method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: { tools },
      };
    }

    if (method === "tools/call") {
      const { name, arguments: args = {} } = params;
      try {
        let output;
        if (name === "orbitguard_policy_status") {
          output = {
            agentAddress: agentClient.agentAddress,
            network: STELLAR_NETWORK,
            defaultAsset: DEFAULT_XLM_SAC_ADDRESS,
            policy: policyEngine.getPolicySnapshot(),
          };
        } else if (name === "orbitguard_update_policy") {
          output = {
            updated: true,
            policy: policyEngine.updatePolicy(args),
          };
        } else if (name === "orbitguard_inspect_xdr") {
          const decoded = inspectAuthEntryPreimage(args.preimageXdr);
          let policyCheck = { decision: "ALLOW", rule: "ALL_CHECKS_PASSED" };
          try {
            policyEngine.evaluatePreimage({
              preimageXdr: args.preimageXdr,
              signerAddress: agentClient.agentAddress,
              currentLedger: args.currentLedger,
              dryRun: true,
            });
          } catch (err) {
            policyCheck = { decision: "DENY", rule: err.rule || "POLICY_DENIED", reason: err.message };
          }
          output = { decoded, policyCheck };
        } else if (name === "orbitguard_fetch_402") {
          const fetchOpts = { method: args.method || "GET" };
          if (args.body && fetchOpts.method === "POST") {
            fetchOpts.headers = { "Content-Type": "application/json" };
            fetchOpts.body = JSON.stringify(args.body);
          }
          output = await agentClient.guardedFetch(args.url, fetchOpts, {
            sessionId: args.sessionId || null,
          });
        } else if (name === "orbitguard_receipts") {
          const limit = Number(args.limit || 20);
          output = {
            agentAddress: agentClient.agentAddress,
            receipts: agentClient.receipts.slice(0, limit),
            auditLog: policyEngine.getAuditLog(limit),
          };
        } else if (name === "orbitguard_sessions") {
          const action = args.action || "list";
          if (action === "list") output = { sessions: activeSessions.listSessions() };
          else if (action === "create") output = { session: activeSessions.createSession(args.config || {}) };
          else if (action === "revoke") output = { session: activeSessions.revokeSession(args.sessionId) };
          else if (action === "reactivate") output = { session: activeSessions.reactivateSession(args.sessionId) };
          else throw new Error(`Unknown session action: ${action}`);
        } else if (name === "orbitguard_approvals") {
          const action = args.action || "list";
          if (action === "list") output = { approvals: activeApprovals.listTickets() };
          else if (action === "reject") output = { ticket: activeApprovals.reject(args.approvalId, args.note) };
          else if (action === "approve") {
            output = await activeApprovals.approveAndExecute(
              args.approvalId,
              async (t) =>
                agentClient.guardedFetch(
                  t.targetUrl,
                  {
                    method: t.method || "GET",
                    ...(t.requestBody && t.method === "POST"
                      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(t.requestBody) }
                      : {}),
                  },
                  { sessionId: t.sessionId, bypassEscalation: true }
                ),
              args.note
            );
          } else throw new Error(`Unknown approval action: ${action}`);
        } else if (name === "orbitguard_verify_tx") {
          output = await verifyOnChainReceipt(args.txHash, {
            requireFeeBump: args.requireFeeBump !== false,
            asset: args.asset,
            to: args.to,
            minAmountStroops: args.minAmountStroops,
          });
        } else {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Unknown tool: ${name}` },
          };
        }

        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: JSON.stringify({ error: err.message }) }],
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  return { tools, handleRequest };
}

// Run stdio MCP loop when invoked directly (`npm run mcp`)
const isDirectRun = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (isDirectRun) {
  (async () => {
    const secret = process.env.AGENT_SECRET_KEY || Keypair.random().secret();
    const policyEngine = new OrbitGuardPolicyEngine({
      maxPerTxStroops: BigInt(process.env.MAX_PER_TX_STROOPS || 5_000_000),
      maxWindowBudgetStroops: BigInt(process.env.MAX_WINDOW_BUDGET_STROOPS || 25_000_000),
    });
    const sessionManager = new AgentSessionManager();
    const approvalQueue = new HumanApprovalQueue();
    const agentClient = createGuardedAgentClient({
      agentSecretKey: secret,
      policyEngine,
      sessionManager,
      approvalQueue,
    });

    if (process.env.AUTO_FUND_TESTNET === "true") {
      await fundWithFriendbot(agentClient.agentAddress).catch(() => {});
    }

    const handler = createMcpHandler({ agentClient, policyEngine, sessionManager, approvalQueue });
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on("line", async (line) => {
      if (!line.trim()) return;
      try {
        const req = JSON.parse(line);
        const res = await handler.handleRequest(req);
        if (res) process.stdout.write(JSON.stringify(res) + "\n");
      } catch (err) {
        process.stdout.write(
          JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: err.message } }) + "\n"
        );
      }
    });
  })();
}
