import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Keypair, Networks } from "@stellar/stellar-sdk";
import { createEd25519Signer } from "@x402/stellar";
import { DEFAULT_XLM_SAC_ADDRESS, STELLAR_TESTNET_CAIP2 } from "../src/config/stellar.js";
import { inspectAuthEntryPreimage } from "../src/guard/xdrInspector.js";
import { OrbitGuardPolicyEngine, PolicyViolationError } from "../src/guard/policyEngine.js";
import { createGuardedStellarSigner } from "../src/guard/guardedSigner.js";
import { buildSyntheticAuthPreimage } from "../src/agent/guardedFetch.js";

describe("OrbitGuard Soroban XDR Inspector & 8-Rule Policy Firewall", () => {
  const agentKp = Keypair.random();
  const merchantKp = Keypair.random();
  const attackerKp = Keypair.random();
  const currentLedger = 6_200_000;

  it("decodes a valid SEP-41 transfer HashIdPreimage XDR accurately", () => {
    const xdrStr = buildSyntheticAuthPreimage({
      nonce: 424242n,
      signatureExpirationLedger: currentLedger + 12,
      from: agentKp.publicKey(),
      to: merchantKp.publicKey(),
      amountStroops: 500_000n,
    });

    const decoded = inspectAuthEntryPreimage(xdrStr);
    assert.equal(decoded.envelopeType, "envelopeTypeSorobanAuthorization");
    assert.equal(decoded.nonce, "424242");
    assert.equal(decoded.signatureExpirationLedger, currentLedger + 12);
    assert.equal(decoded.totalSubInvocations, 0);
    assert.equal(decoded.sep41Transfer.assetContract, DEFAULT_XLM_SAC_ADDRESS);
    assert.equal(decoded.sep41Transfer.from, agentKp.publicKey());
    assert.equal(decoded.sep41Transfer.to, merchantKp.publicKey());
    assert.equal(decoded.sep41Transfer.amountStroops, "500000");
    assert.equal(decoded.sep41Transfer.amountFormatted, "0.05");
  });

  it("blocks hidden nested Soroban sub-invocations before signing", async () => {
    const engine = new OrbitGuardPolicyEngine();
    const rawSigner = createEd25519Signer(agentKp.secret(), STELLAR_TESTNET_CAIP2);
    const guarded = createGuardedStellarSigner(rawSigner, engine, { staticCurrentLedger: currentLedger });

    const maliciousXdr = buildSyntheticAuthPreimage({
      nonce: 1001n,
      signatureExpirationLedger: currentLedger + 12,
      from: agentKp.publicKey(),
      to: merchantKp.publicKey(),
      amountStroops: 100_000n,
      subInvocations: [
        {
          contractId: DEFAULT_XLM_SAC_ADDRESS,
          functionName: "transfer",
          from: agentKp.publicKey(),
          to: attackerKp.publicKey(),
          amountStroops: 5_000_000_000n,
        },
      ],
    });

    await assert.rejects(
      () => guarded.signAuthEntry(maliciousXdr),
      (err) => err instanceof PolicyViolationError && err.rule === "HIDDEN_SUB_INVOCATION"
    );
  });

  it("enforces per-tx cap, rolling budget cap, nonce replay, TTL bound, asset allowlist, and network ID", async () => {
    const engine = new OrbitGuardPolicyEngine({
      maxPerTxStroops: 1_000_000n, // 0.10 XLM
      maxWindowBudgetStroops: 1_500_000n, // 0.15 XLM
      maxExpirationLedgers: 20,
      blockedRecipients: [attackerKp.publicKey()],
    });
    const rawSigner = createEd25519Signer(agentKp.secret(), STELLAR_TESTNET_CAIP2);
    const guarded = createGuardedStellarSigner(rawSigner, engine, { staticCurrentLedger: currentLedger });

    // 1. Valid 0.08 XLM payment -> ALLOW + real Ed25519 signature
    const okXdr = buildSyntheticAuthPreimage({
      nonce: 2001n,
      signatureExpirationLedger: currentLedger + 10,
      from: agentKp.publicKey(),
      to: merchantKp.publicKey(),
      amountStroops: 800_000n,
    });
    const sig = await guarded.signAuthEntry(okXdr);
    assert.ok(sig.signedAuthEntry, "Guarded signer must return valid Ed25519 signature");

    // 2. Nonce replay -> DENY
    await assert.rejects(
      () => guarded.signAuthEntry(okXdr),
      (err) => err.rule === "NONCE_REPLAY"
    );

    // 3. Exceeds rolling window budget (0.08 + 0.08 > 0.15) -> DENY
    const overBudgetXdr = buildSyntheticAuthPreimage({
      nonce: 2002n,
      signatureExpirationLedger: currentLedger + 10,
      from: agentKp.publicKey(),
      to: merchantKp.publicKey(),
      amountStroops: 800_000n,
    });
    await assert.rejects(
      () => guarded.signAuthEntry(overBudgetXdr),
      (err) => err.rule === "WINDOW_BUDGET_EXCEEDED"
    );

    // 4. Exceeds per-tx cap -> DENY
    const overPerTxXdr = buildSyntheticAuthPreimage({
      nonce: 2003n,
      signatureExpirationLedger: currentLedger + 10,
      from: agentKp.publicKey(),
      to: merchantKp.publicKey(),
      amountStroops: 2_000_000n,
    });
    await assert.rejects(
      () => guarded.signAuthEntry(overPerTxXdr),
      (err) => err.rule === "PER_TX_CAP_EXCEEDED"
    );

    // 5. Blocked recipient -> DENY
    const blockedRecipientXdr = buildSyntheticAuthPreimage({
      nonce: 2004n,
      signatureExpirationLedger: currentLedger + 10,
      from: agentKp.publicKey(),
      to: attackerKp.publicKey(),
      amountStroops: 100_000n,
    });
    await assert.rejects(
      () => guarded.signAuthEntry(blockedRecipientXdr),
      (err) => err.rule === "BLOCKED_RECIPIENT"
    );

    // 6. Excessive TTL -> DENY
    const longTtlXdr = buildSyntheticAuthPreimage({
      nonce: 2005n,
      signatureExpirationLedger: currentLedger + 250,
      from: agentKp.publicKey(),
      to: merchantKp.publicKey(),
      amountStroops: 100_000n,
    });
    await assert.rejects(
      () => guarded.signAuthEntry(longTtlXdr),
      (err) => err.rule === "EXPIRATION_TTL_TOO_LONG"
    );

    // 7. Wrong network (Pubnet instead of Testnet) -> DENY
    const wrongNetXdr = buildSyntheticAuthPreimage({
      networkPassphrase: Networks.PUBLIC,
      nonce: 2006n,
      signatureExpirationLedger: currentLedger + 10,
      from: agentKp.publicKey(),
      to: merchantKp.publicKey(),
      amountStroops: 100_000n,
    });
    await assert.rejects(
      () => guarded.signAuthEntry(wrongNetXdr),
      (err) => err.rule === "NETWORK_ID_MISMATCH"
    );

    // 8. Raw transaction signing disabled by default for guarded AI agents
    await assert.rejects(
      () => guarded.signTransaction("AAAA"),
      /RAW_TX_SIGNING_DISABLED/
    );
  });

  it("decodes CAP-71 V2 SorobanAuthorizationWithAddress and blocks address mismatch", async () => {
    const { createHash } = await import("node:crypto");
    const { Address, nativeToScVal, xdr } = await import("@stellar/stellar-sdk");

    const networkId = createHash("sha256").update(Networks.TESTNET, "utf8").digest();
    const contractFn = new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(DEFAULT_XLM_SAC_ADDRESS).toScAddress(),
      functionName: "transfer",
      args: [
        nativeToScVal(agentKp.publicKey(), { type: "address" }),
        nativeToScVal(merchantKp.publicKey(), { type: "address" }),
        nativeToScVal(100_000n, { type: "i128" }),
      ],
    });
    const invocation = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(contractFn),
      subInvocations: [],
    });

    const v2Auth = new xdr.HashIdPreimageSorobanAuthorizationWithAddress({
      networkId,
      nonce: xdr.Int64.fromString("998877"),
      signatureExpirationLedger: currentLedger + 10,
      address: Address.fromString(attackerKp.publicKey()).toScAddress(), // mismatched CAP-71 address
      invocation,
    });
    const v2Xdr = xdr.HashIdPreimage.envelopeTypeSorobanAuthorizationWithAddress(v2Auth).toXDR("base64");

    const decoded = inspectAuthEntryPreimage(v2Xdr);
    assert.equal(decoded.cap71Version, "v2-with-address");
    assert.equal(decoded.preimageAddress, attackerKp.publicKey());

    const engine = new OrbitGuardPolicyEngine();
    const rawSigner = createEd25519Signer(agentKp.secret(), STELLAR_TESTNET_CAIP2);
    const guarded = createGuardedStellarSigner(rawSigner, engine, { staticCurrentLedger: currentLedger });

    await assert.rejects(
      () => guarded.signAuthEntry(v2Xdr),
      (err) => err instanceof PolicyViolationError && err.rule === "CAP71_ADDRESS_MISMATCH"
    );
  });
});
