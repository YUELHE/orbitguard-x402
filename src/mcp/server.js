import readline from "node:readline";
import { Keypair } from "@stellar/stellar-sdk";
import {
  DEFAULT_XLM_SAC_ADDRESS,
  STELLAR_NETWORK,
  formatStroops,
  fundWithFriendbot,
} from "../config/stellar.js";
import { OrbitGuardPolicyEngine } from "../guard/policyEngine.js";
import { inspectAuthEntryPreimage } from "../guard/xdrInspector.js";
import { createGuardedAgentClient } from "../agent/guardedFetch.js";

/**
 * Pure stdio JSON-RPC 2.0 Model Context Protocol (MCP) Server for OrbitGuard-402.
 * Allows any MCP-compatible AI agent (Claude, Antigravity, Cursor) to inspect Soroban
 * authorization entries, manage spending policies, and autonomously pay HTTP 402 APIs
 * on Stellar Testnet/Pubnet with cryptographic firewall guarantees.
 */
export function createMcpHandler({ agentClient, policyEngine }) {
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
        "Decode and dry-run audit a base64 Soroban HashIdPreimage (SorobanAuthorization) XDR against the active OrbitGuard firewall without signing.",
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
        "Autonomously call an HTTP endpoint; if it returns 402 Payment Required on Stellar, inspect the Soroban authorization entry through OrbitGuard, settle gaslessly via Facilitator, and return the paid response + Stellar Explorer receipt.",
      inputSchema: {
        type: "object",
        required: ["url"],
        properties: {
          url: { type: "string", description: "Target HTTP 402 API URL" },
          method: { type: "string", enum: ["GET", "POST"], default: "GET" },
          body: { type: "object", description: "Optional JSON body for POST requests" },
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
          output = await agentClient.guardedFetch(args.url, fetchOpts);
        } else if (name === "orbitguard_receipts") {
          const limit = Number(args.limit || 20);
          output = {
            agentAddress: agentClient.agentAddress,
            receipts: agentClient.receipts.slice(0, limit),
            auditLog: policyEngine.getAuditLog(limit),
          };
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
    const agentClient = createGuardedAgentClient({ agentSecretKey: secret, policyEngine });

    if (process.env.AUTO_FUND_TESTNET === "true") {
      await fundWithFriendbot(agentClient.agentAddress).catch(() => {});
    }

    const handler = createMcpHandler({ agentClient, policyEngine });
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
