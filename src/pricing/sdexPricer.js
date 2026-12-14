import {
  DEFAULT_XLM_SAC_ADDRESS,
  STELLAR_HORIZON_URL,
  USDC_TESTNET_ADDRESS,
  formatStroops,
  parseToStroops,
} from "../config/stellar.js";

const TESTNET_USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const PUBNET_USDC_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

/**
 * Live Stellar DEX (SDEX) Multi-Asset Pricer.
 * Queries Horizon /order_book for native XLM vs Circle USDC to price USD-denominated
 * x402 API calls dynamically in both XLM SAC stroops and USDC SAC stroops.
 */
export async function quoteUsdAcrossStellarAssets(
  usdAmount,
  { horizonUrl = STELLAR_HORIZON_URL, isPubnet = false } = {}
) {
  const usd = Number(usdAmount);
  if (!Number.isFinite(usd) || usd <= 0) {
    throw new Error(`Invalid USD amount: ${usdAmount}`);
  }

  const issuer = isPubnet ? PUBNET_USDC_ISSUER : TESTNET_USDC_ISSUER;
  const orderBookUrl =
    `${horizonUrl.replace(/\/$/, "")}/order_book` +
    `?selling_asset_type=native` +
    `&buying_asset_type=credit_alphanum4` +
    `&buying_asset_code=USDC` +
    `&buying_asset_issuer=${issuer}` +
    `&limit=3`;

  let xlmUsdRate = null;
  let rateSource = "fallback-reference";
  let bestBid = null;
  let bestAsk = null;

  try {
    const res = await fetch(orderBookUrl);
    if (res.ok) {
      const book = await res.json();
      bestBid = book?.bids?.[0]?.price ? Number(book.bids[0].price) : null;
      bestAsk = book?.asks?.[0]?.price ? Number(book.asks[0].price) : null;
      if (bestBid && bestAsk && bestBid > 0 && bestAsk > 0) {
        xlmUsdRate = (bestBid + bestAsk) / 2;
        rateSource = "stellar-horizon-sdex-mid";
      } else if (bestBid && bestBid > 0) {
        xlmUsdRate = bestBid;
        rateSource = "stellar-horizon-sdex-bid";
      } else if (bestAsk && bestAsk > 0) {
        xlmUsdRate = bestAsk;
        rateSource = "stellar-horizon-sdex-ask";
      }
    }
  } catch {
    // Graceful fallback if Testnet SDEX order book is temporarily unreachable
  }

  // Sanity guard for empty/skewed Testnet order books
  if (!xlmUsdRate || xlmUsdRate < 0.01 || xlmUsdRate > 10) {
    xlmUsdRate = 0.25;
    rateSource = "reference-guardrail-0.25usd";
  }

  const xlmAmount = (usd / xlmUsdRate).toFixed(7);
  const usdcAmount = usd.toFixed(7);
  const xlmStroops = parseToStroops(xlmAmount, 7);
  const usdcStroops = parseToStroops(usdcAmount, 7);

  return {
    usdAmount: usd.toFixed(4),
    xlmUsdRate: Number(xlmUsdRate.toFixed(6)),
    rateSource,
    orderBookSnapshot: { bestBid, bestAsk, horizonUrl },
    quotes: {
      xlmSac: {
        asset: DEFAULT_XLM_SAC_ADDRESS,
        symbol: "XLM",
        amountStroops: xlmStroops.toString(),
        amountFormatted: formatStroops(xlmStroops),
      },
      usdcSac: {
        asset: USDC_TESTNET_ADDRESS,
        symbol: "USDC",
        amountStroops: usdcStroops.toString(),
        amountFormatted: formatStroops(usdcStroops),
      },
    },
  };
}
