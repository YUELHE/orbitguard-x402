import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { createEd25519Signer } from "@x402/stellar";
import { DEFAULT_XLM_SAC_ADDRESS, STELLAR_TESTNET_CAIP2, generateKeypairInfo } from "../src/config/stellar.js";
import { OrbitGuardPolicyEngine, PolicyViolationError } from "../src/guard/policyEngine.js";
import { createGuardedStellarSigner } from "../src/guard/guardedSigner.js";
import { buildSyntheticAuthPreimage } from "../src/agent/guardedFetch.js";
import { createFacilitatorService } from "../src/facilitator/facilitatorService.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "..", "bin", "orbitguard.mjs");

describe("OrbitGuard Edge Rules, Rolling Window, FeeBump Facilitator & CLI", () => {
  const agentKp = Keypair.random();
  const merchantKp = Keypair.random();
  const otherKp = Keypair.random();
  const currentLedger = 6_210_000;

  it("blocks NON_TRANSFER_INVOCATION, PAYER_MISMATCH, UNAPPROVED_ASSET, UNAPPROVED_RECIPIENT, and ALREADY_EXPIRED_AUTH", async () => {
    const engine = new OrbitGuardPolicyEngine({
      allowedAssets: [DEFAULT_XLM_SAC_ADDRESS],
      allowedRecipients: [merchantKp.publicKey()],
      maxExpirationLedgers: 30,
    });
    const guarded = createGuardedStellarSigner(
      createEd25519Signer(agentKp.secret(), STELLAR_TESTNET_CAIP2),
      engine,
      { staticCurrentLedger: currentLedger }
    );

    // 1. Non-transfer invocation (e.g., approve)
    const approveXdr = buildSyntheticAuthPreimage({
      nonce: 5001n,
      signatureExpirationLedger: currentLedger + 10,
      functionName: "approve",
      from: agentKp.publicKey(),
      to: merchantKp.publicKey(),
      amountStroops: 100_000n,
    });
    await assert.rejects(
      () => guarded.signAuthEntry(approveXdr),
      (err) => err instanceof PolicyViolationError && err.rule === "NON_TRANSFER_INVOCATION"
    );

    // 2. Payer mismatch (from != signer)
    const payerMismatchXdr = buildSyntheticAuthPreimage({
      nonce: 5002n,
      signatureExpirationLedger: currentLedger + 10,
      from: otherKp.publicKey(),
      to: merchantKp.publicKey(),
      amountStroops: 100_000n,
    });
    await assert.rejects(
      () => guarded.signAuthEntry(payerMismatchXdr),
      (err) => err.rule === "PAYER_MISMATCH"
    );

    // 3. Unapproved asset contract
    const badAssetXdr = buildSyntheticAuthPreimage({
      nonce: 5003n,
      signatureExpirationLedger: currentLedger + 10,
      contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
      from: agentKp.publicKey(),
      to: merchantKp.publicKey(),
      amountStroops: 100_000n,
    });
    await assert.rejects(
      () => guarded.signAuthEntry(badAssetXdr),
      (err) => err.rule === "UNAPPROVED_ASSET"
    );

    // 4. Unapproved recipient (not in allowedRecipients)
    const badRecipientXdr = buildSyntheticAuthPreimage({
      nonce: 5004n,
      signatureExpirationLedger: currentLedger + 10,
      from: agentKp.publicKey(),
      to: otherKp.publicKey(),
      amountStroops: 100_000n,
    });
    await assert.rejects(
      () => guarded.signAuthEntry(badRecipientXdr),
      (err) => err.rule === "UNAPPROVED_RECIPIENT"
    );

    // 5. Already expired auth entry
    const expiredXdr = buildSyntheticAuthPreimage({
      nonce: 5005n,
      signatureExpirationLedger: currentLedger - 1,
      from: agentKp.publicKey(),
      to: merchantKp.publicKey(),
      amountStroops: 100_000n,
    });
    await assert.rejects(
      () => guarded.signAuthEntry(expiredXdr),
      (err) => err.rule === "ALREADY_EXPIRED_AUTH"
    );
  });

  it("prunes expired spend events when rolling budget window elapses", () => {
    const engine = new OrbitGuardPolicyEngine({
      maxPerTxStroops: 500_000n,
      maxWindowBudgetStroops: 500_000n,
      budgetWindowMs: 50,
    });

    const xdr1 = buildSyntheticAuthPreimage({
      nonce: 6001n,
      signatureExpirationLedger: currentLedger + 10,
      from: agentKp.publicKey(),
      to: merchantKp.publicKey(),
      amountStroops: 500_000n,
    });
    engine.evaluatePreimage({ preimageXdr: xdr1, signerAddress: agentKp.publicKey(), currentLedger });
    assert.equal(engine.getWindowSpentStroops(), 500_000n);

    // Simulate aged timestamp beyond 50ms rolling window
    engine.spendEvents[0].timestamp = Date.now() - 200;
    assert.equal(engine.getWindowSpentStroops(), 0n);
  });

  it("registers both facilitator and feeBumpSponsor signers in x402Facilitator /supported", () => {
    const fac = generateKeypairInfo();
    const bump = generateKeypairInfo();
    const svc = createFacilitatorService({
      facilitatorSecretKey: fac.secretKey,
      feeBumpSecretKey: bump.secretKey,
    });
    const supported = svc.facilitator.getSupported();
    const signers = supported.signers["stellar:*"] || [];
    assert.ok(signers.includes(fac.publicKey), "facilitator signer must be exposed");
    assert.ok(signers.includes(bump.publicKey), "feeBumpSponsor signer must be exposed");
    assert.equal(svc.feeBumpAddress, bump.publicKey);
  });

  it("CLI `policy` and `inspect` commands return valid JSON verdicts", async () => {
    const { stdout: policyOut } = await execFileAsync(process.execPath, [CLI_PATH, "policy"]);
    const policy = JSON.parse(policyOut);
    assert.equal(policy.maxPerTxFormatted, "0.5");

    const sampleXdr = buildSyntheticAuthPreimage({
      nonce: 7001n,
      signatureExpirationLedger: currentLedger + 10,
      from: agentKp.publicKey(),
      to: merchantKp.publicKey(),
      amountStroops: 250_000n,
    });
    const { stdout: inspectOut } = await execFileAsync(process.execPath, [
      CLI_PATH,
      "inspect",
      sampleXdr,
      "--signer",
      agentKp.publicKey(),
      "--ledger",
      String(currentLedger),
    ]);
    const report = JSON.parse(inspectOut);
    assert.equal(report.verdict.decision, "ALLOW");
    assert.equal(report.decoded.sep41Transfer.amountFormatted, "0.025");
  });
});
