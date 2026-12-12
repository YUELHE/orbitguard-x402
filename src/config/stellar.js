import { Asset, Horizon, Keypair, Networks, rpc } from "@stellar/stellar-sdk";
import {
  DEFAULT_TESTNET_HORIZON_URL,
  DEFAULT_TESTNET_RPC_URL,
  STELLAR_TESTNET_CAIP2,
  USDC_TESTNET_ADDRESS,
} from "@x402/stellar";

export { STELLAR_TESTNET_CAIP2, USDC_TESTNET_ADDRESS };

export const STELLAR_NETWORK = process.env.STELLAR_NETWORK || STELLAR_TESTNET_CAIP2;
export const STELLAR_PASSPHRASE =
  STELLAR_NETWORK === "stellar:pubnet" ? Networks.PUBLIC : Networks.TESTNET;
export const STELLAR_RPC_URL = process.env.STELLAR_RPC_URL || DEFAULT_TESTNET_RPC_URL;
export const STELLAR_HORIZON_URL = process.env.STELLAR_HORIZON_URL || DEFAULT_TESTNET_HORIZON_URL;
export const FRIENDBOT_URL = "https://friendbot.stellar.org";

// Native XLM Stellar Asset Contract (SAC) on Testnet/Pubnet
export const XLM_SAC_TESTNET_ADDRESS = Asset.native().contractId(Networks.TESTNET);
export const XLM_SAC_PUBNET_ADDRESS = Asset.native().contractId(Networks.PUBLIC);
export const DEFAULT_XLM_SAC_ADDRESS =
  STELLAR_NETWORK === "stellar:pubnet" ? XLM_SAC_PUBNET_ADDRESS : XLM_SAC_TESTNET_ADDRESS;

export const KNOWN_ASSETS = {
  [XLM_SAC_TESTNET_ADDRESS]: {
    symbol: "XLM",
    name: "Native XLM (Stellar Asset Contract)",
    decimals: 7,
    network: STELLAR_TESTNET_CAIP2,
  },
  [USDC_TESTNET_ADDRESS]: {
    symbol: "USDC",
    name: "Circle Testnet USDC (SAC)",
    decimals: 7,
    network: STELLAR_TESTNET_CAIP2,
  },
};

export function createRpcServer(rpcUrl = STELLAR_RPC_URL) {
  return new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
}

export function createHorizonServer(horizonUrl = STELLAR_HORIZON_URL) {
  return new Horizon.Server(horizonUrl, { allowHttp: horizonUrl.startsWith("http://") });
}

export function formatStroops(stroopsBigInt, decimals = 7) {
  const val = BigInt(stroopsBigInt);
  const negative = val < 0n;
  const abs = negative ? -val : val;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

export function parseToStroops(decimalStr, decimals = 7) {
  const clean = String(decimalStr).trim();
  if (!/^\d+(\.\d+)?$/.test(clean)) {
    throw new Error(`Invalid decimal amount: ${decimalStr}`);
  }
  const [whole, frac = ""] = clean.split(".");
  if (frac.length > decimals) {
    throw new Error(`Amount ${decimalStr} exceeds ${decimals} decimal places`);
  }
  const padded = frac.padEnd(decimals, "0");
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(padded || "0");
}

export function explorerTxUrl(txHash, network = STELLAR_NETWORK) {
  const segment = network === "stellar:pubnet" ? "public" : "testnet";
  return `https://stellar.expert/explorer/${segment}/tx/${txHash}`;
}

export function explorerContractUrl(contractId, network = STELLAR_NETWORK) {
  const segment = network === "stellar:pubnet" ? "public" : "testnet";
  return `https://stellar.expert/explorer/${segment}/contract/${contractId}`;
}

export function explorerAccountUrl(address, network = STELLAR_NETWORK) {
  const segment = network === "stellar:pubnet" ? "public" : "testnet";
  return `https://stellar.expert/explorer/${segment}/account/${address}`;
}

export async function fundWithFriendbot(publicKey) {
  const url = `${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`;
  const res = await fetch(url);
  if (!res.ok) {
    const text = await res.text();
    if (text.includes("createAccountAlreadyExist")) {
      return { funded: true, alreadyExisted: true, publicKey };
    }
    throw new Error(`Friendbot funding failed (${res.status}): ${text}`);
  }
  const json = await res.json();
  return { funded: true, alreadyExisted: false, publicKey, hash: json.hash };
}

export async function getNativeBalanceStroops(publicKey, horizonUrl = STELLAR_HORIZON_URL) {
  const horizon = createHorizonServer(horizonUrl);
  const account = await horizon.loadAccount(publicKey);
  const nativeBal = account.balances.find((b) => b.asset_type === "native");
  if (!nativeBal) return 0n;
  return parseToStroops(nativeBal.balance, 7);
}

export function generateKeypairInfo() {
  const kp = Keypair.random();
  return {
    publicKey: kp.publicKey(),
    secretKey: kp.secret(),
  };
}
