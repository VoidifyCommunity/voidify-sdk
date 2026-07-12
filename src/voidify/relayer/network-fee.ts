import { CrossbarClient } from "@switchboard-xyz/common";
import { NATIVE_SOL_MINT_ADDRESS } from "../nova/note.js";

export const NETWORK_FEE_LAMPORTS = 1_000_000n;

const LAMPORTS_PER_SOL = 1_000_000_000n;
const SWITCHBOARD_CACHE_MS = 15_000;
const SWITCHBOARD_MAX_AGE_MS = 30_000;

export type TokenFeedsByMint = Readonly<Record<string, string>>;
export type SwitchboardNetwork = "mainnet" | "devnet";
export type SwitchboardQuoteFetcher = (
  feedIds: readonly string[],
  network: SwitchboardNetwork,
) => Promise<Readonly<Record<string, bigint>>>;

export interface SwitchboardPriceOptions {
  network?: SwitchboardNetwork;
  fetchQuotes?: SwitchboardQuoteFetcher;
}

interface CachedQuotes {
  expiresAt: number;
  promise: Promise<Readonly<Record<string, bigint>>>;
}

interface FreshQuotes {
  quotes: Readonly<Record<string, bigint>>;
  timestampMs: number;
}

const quoteCache = new Map<string, CachedQuotes>();

/**
 * Converts the fixed 0.001 SOL relayer network cost into a mint's smallest
 * units using Switchboard feeds. Each feed is an 18-decimal quote expressing
 * one VOID in the configured asset (for example SOL/VOID or USDC/VOID), so the
 * shared VOID denomination and 1e18 scale cancel when the two quotes are
 * divided.
 */
export async function networkFeeForMint(
  mintAddress: string,
  decimals: number,
  tokenFeeds?: TokenFeedsByMint,
  options: SwitchboardPriceOptions = {},
): Promise<bigint> {
  if (mintAddress === NATIVE_SOL_MINT_ADDRESS) {
    return NETWORK_FEE_LAMPORTS;
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new Error(`Invalid mint decimals: ${decimals}`);
  }

  const solFeedId = feedIdForMint(NATIVE_SOL_MINT_ADDRESS, tokenFeeds);
  const mintFeedId = feedIdForMint(mintAddress, tokenFeeds);
  const fetchQuotes = options.fetchQuotes ?? fetchSwitchboardQuotes;
  const quotes = await fetchQuotes(
    [solFeedId, mintFeedId],
    options.network ?? "mainnet",
  );
  const solQuote = quoteForFeed(solFeedId, quotes);
  const mintQuote = quoteForFeed(mintFeedId, quotes);

  const numerator =
    NETWORK_FEE_LAMPORTS * mintQuote * 10n ** BigInt(decimals);
  const denominator = LAMPORTS_PER_SOL * solQuote;
  return ceilDiv(numerator, denominator);
}

export async function expectedRelayerFee(
  amount: bigint,
  feeBps: number,
  mintAddress: string,
  decimals: number,
  tokenFeeds?: TokenFeedsByMint,
  options: SwitchboardPriceOptions = {},
): Promise<bigint> {
  if (amount < 0n) {
    throw new Error("Relayer fee amount must be non-negative");
  }
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 10_000) {
    throw new Error(`Invalid relayer fee bps: ${feeBps}`);
  }
  const minimumFee = (amount * BigInt(feeBps)) / 10_000n;
  return (
    minimumFee +
    (await networkFeeForMint(mintAddress, decimals, tokenFeeds, options))
  );
}

export function isRelayerFeeWithinTolerance(
  actualFee: bigint,
  expectedFee: bigint,
  toleranceBps = 500,
): boolean {
  if (
    actualFee < 0n ||
    expectedFee <= 0n ||
    !Number.isInteger(toleranceBps) ||
    toleranceBps < 0 ||
    toleranceBps > 10_000
  ) {
    return false;
  }
  const difference =
    actualFee >= expectedFee
      ? actualFee - expectedFee
      : expectedFee - actualFee;
  return difference * 10_000n <= expectedFee * BigInt(toleranceBps);
}

async function fetchSwitchboardQuotes(
  feedIds: readonly string[],
  network: SwitchboardNetwork,
): Promise<Readonly<Record<string, bigint>>> {
  const normalizedFeedIds = [...new Set(feedIds.map(normalizeFeedId))].sort();
  const cacheKey = `${network}:${normalizedFeedIds.join(",")}`;
  const now = Date.now();
  const cached = quoteCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.promise;

  const entry: CachedQuotes = {
    expiresAt: now + SWITCHBOARD_CACHE_MS,
    promise: Promise.resolve({}),
  };
  entry.promise = fetchFreshSwitchboardQuotes(normalizedFeedIds, network)
    .then(({ quotes, timestampMs }) => {
      entry.expiresAt = Math.min(
        Date.now() + SWITCHBOARD_CACHE_MS,
        timestampMs + SWITCHBOARD_MAX_AGE_MS,
      );
      return quotes;
    })
    .catch((error) => {
      quoteCache.delete(cacheKey);
      throw error;
    });
  quoteCache.set(cacheKey, entry);
  return entry.promise;
}

async function fetchFreshSwitchboardQuotes(
  feedIds: readonly string[],
  network: SwitchboardNetwork,
): Promise<FreshQuotes> {
  const response = await CrossbarClient.default().fetchV2Update(
    feedIds.map((feedId) => `0x${feedId}`),
    { network, use_timestamp: true },
  );
  const timestampMs = normalizeTimestampMs(response.timestamp);
  if (Date.now() - timestampMs > SWITCHBOARD_MAX_AGE_MS) {
    throw new Error(
      `Switchboard quote is stale: timestamp ${new Date(timestampMs).toISOString()}`,
    );
  }

  const quotes: Record<string, bigint> = {};
  for (const median of response.medianResponses) {
    const feedId = normalizeFeedId(median.feedHash);
    let value: bigint;
    try {
      value = BigInt(median.value);
    } catch {
      throw new Error(
        `Invalid Switchboard quote for feed 0x${feedId}: ${median.value}`,
      );
    }
    if (value <= 0n) {
      throw new Error(`Switchboard quote for feed 0x${feedId} must be positive`);
    }
    quotes[feedId] = value;
  }
  return { quotes, timestampMs };
}

function feedIdForMint(
  mintAddress: string,
  tokenFeeds?: TokenFeedsByMint,
): string {
  const feedId = tokenFeeds?.[mintAddress];
  if (!feedId) {
    throw new Error(`No Switchboard feedId configured for mint ${mintAddress}`);
  }
  return normalizeFeedId(feedId);
}

function quoteForFeed(
  feedId: string,
  quotes: Readonly<Record<string, bigint>>,
): bigint {
  const quote = quotes[normalizeFeedId(feedId)];
  if (quote === undefined) {
    throw new Error(`Switchboard response is missing feed 0x${feedId}`);
  }
  if (quote <= 0n) {
    throw new Error(`Switchboard quote for feed 0x${feedId} must be positive`);
  }
  return quote;
}

function normalizeFeedId(feedId: string): string {
  const normalized = feedId.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new Error(`Invalid Switchboard feedId: ${feedId}`);
  }
  return normalized;
}

function normalizeTimestampMs(timestamp: number): number {
  const numeric = Number(timestamp);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    throw new Error(`Invalid Switchboard timestamp: ${timestamp}`);
  }
  return numeric < 10_000_000_000 ? numeric * 1_000 : numeric;
}

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - 1n) / denominator;
}
