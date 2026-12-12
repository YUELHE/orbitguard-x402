#!/usr/bin/env node
import { inspectAuthEntryPreimage } from "../src/guard/xdrInspector.js";
import { OrbitGuardPolicyEngine } from "../src/guard/policyEngine.js";
import {
  DEFAULT_XLM_SAC_ADDRESS,
  STELLAR_NETWORK,
  USDC_TESTNET_ADDRESS,
  createRpcServer,
  formatStroops,
} from "../src/config/stellar.js";

const [, , cmd, ...args] = process.argv;

function printHelp() {
  console.log(`
OrbitGuard-402 CLI — Soroban x402 Firewall & Telemetry Tool

Usage:
  npm run cli -- inspect <base64-preimage-xdr> [--signer <G...>] [--ledger <seq>]
  npm run cli -- health
  npm run cli -- policy
  npm run cli -- help
`);
}

async function main() {
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    printHelp();
    return;
  }

  if (cmd === "health") {
    const rpc = createRpcServer();
    const [health, latest] = await Promise.all([rpc.getHealth(), rpc.getLatestLedger()]);
    console.log(
      JSON.stringify(
        {
          network: STELLAR_NETWORK,
          xlmSac: DEFAULT_XLM_SAC_ADDRESS,
          usdcSac: USDC_TESTNET_ADDRESS,
          health,
          latestLedger: latest.sequence,
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "policy") {
    const engine = new OrbitGuardPolicyEngine();
    console.log(JSON.stringify(engine.getPolicySnapshot(), null, 2));
    return;
  }

  if (cmd === "inspect") {
    const preimageXdr = args[0];
    if (!preimageXdr) {
      console.error("Error: missing <base64-preimage-xdr>");
      process.exit(1);
    }
    const signerIdx = args.indexOf("--signer");
    const ledgerIdx = args.indexOf("--ledger");
    const signerAddress = signerIdx >= 0 ? args[signerIdx + 1] : undefined;
    const currentLedger = ledgerIdx >= 0 ? Number(args[ledgerIdx + 1]) : undefined;

    const decoded = inspectAuthEntryPreimage(preimageXdr);
    const engine = new OrbitGuardPolicyEngine();
    let verdict = { decision: "ALLOW", rule: "ALL_CHECKS_PASSED" };
    try {
      engine.evaluatePreimage({ preimageXdr, signerAddress, currentLedger, dryRun: true });
    } catch (err) {
      verdict = { decision: "DENY", rule: err.rule || "POLICY_DENIED", reason: err.message };
    }
    console.log(
      JSON.stringify(
        {
          network: STELLAR_NETWORK,
          cap71Version: decoded.cap71Version,
          verdict,
          decoded,
          defaultCaps: {
            maxPerTxXlm: formatStroops(engine.policy.maxPerTxStroops),
            maxWindowBudgetXlm: formatStroops(engine.policy.maxWindowBudgetStroops),
          },
        },
        null,
        2
      )
    );
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error("CLI Error:", err.message);
  process.exit(1);
});
