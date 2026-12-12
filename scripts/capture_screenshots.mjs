import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createOrbitGuardApp } from "../src/server.js";
import { fundWithFriendbot, generateKeypairInfo } from "../src/config/stellar.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const DOCS_DIR = path.join(ROOT_DIR, "docs");
fs.mkdirSync(DOCS_DIR, { recursive: true });

const EDGE_PATH = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

async function snap(url, outFile) {
  await execFileAsync(EDGE_PATH, [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--window-size=1440,1520",
    "--virtual-time-budget=4500",
    `--screenshot=${outFile}`,
    url,
  ]);
  console.log("Captured screenshot:", outFile);
}

async function main() {
  const wallets = {
    agent: generateKeypairInfo(),
    facilitator: generateKeypairInfo(),
    feeBumpSponsor: generateKeypairInfo(),
    merchant: generateKeypairInfo(),
  };

  console.log("Funding 4 fresh Testnet wallets for live UI screenshot capture...");
  await Promise.all([
    fundWithFriendbot(wallets.agent.publicKey),
    fundWithFriendbot(wallets.facilitator.publicKey),
    fundWithFriendbot(wallets.feeBumpSponsor.publicKey),
    fundWithFriendbot(wallets.merchant.publicKey),
  ]);

  let baseUrl = "";
  const { app } = createOrbitGuardApp({
    wallets,
    baseUrlResolver: () => baseUrl,
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Trigger 1 real live Stellar Testnet gasless x402 settlement so Receipts & Audit Log are populated!
    console.log("Settling live Testnet x402 call for Mission Control screenshot...");
    await fetch(`${baseUrl}/mission/agent/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpointPath: "/api/v1/ledger/pulse", method: "GET" }),
    });
    // 2. Trigger 2 real adversarial firewall blocks so DENY audit badges also show!
    await fetch(`${baseUrl}/mission/agent/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpointPath: "/api/v1/demo/overcharge", method: "GET" }),
    });
    await fetch(`${baseUrl}/mission/simulate-attack`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenario: "hidden_sub_invocation" }),
    });

    await snap(baseUrl, path.join(DOCS_DIR, "mission-control-live.png"));
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error("Screenshot capture failed:", err);
  process.exit(1);
});
