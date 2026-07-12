import type { RelayerRecord } from "@/substream/types.js";
import { satisfies, validRange } from "semver";
import { DEFAULT_RELAYER_VERSION_RANGE } from "@/version.js";

export interface RelayerSelectionOptions {
  name?: string;
  healthTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  random?: () => number;
  versionRange?: string;
}

export async function selectRelayer(
  relayers: readonly RelayerRecord[],
  options: RelayerSelectionOptions = {},
): Promise<RelayerRecord | null> {
  if (options.name) {
    return relayers.find((relayer) => relayer.name === options.name) ?? null;
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = positiveIntegerOrDefault(options.healthTimeoutMs, 5000);
  const configuredVersionRange =
    options.versionRange ?? DEFAULT_RELAYER_VERSION_RANGE;
  const versionRange = validRange(configuredVersionRange);
  if (!versionRange) {
    throw new Error(`Invalid relayer version range: ${configuredVersionRange}`);
  }
  const active = relayers.filter((relayer) => relayer.isActive);
  const health = await Promise.all(
    active.map(async (relayer) => ({
      relayer,
      healthy: await isRelayerHealthy(
        relayer.url,
        fetchImpl,
        timeoutMs,
        versionRange,
      ),
    })),
  );
  const healthy = health
    .filter((result) => result.healthy)
    .map((result) => result.relayer);

  const selected = pickWeightedRelayer(healthy, options.random ?? Math.random);
  if (!selected) {
    throw new Error("Failed to auto-select relayer: no healthy relayer found");
  }
  return selected;
}

async function isRelayerHealthy(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  versionRange: string,
): Promise<boolean> {
  try {
    const response = await fetchImpl(`${url.replace(/\/$/, "")}/health`, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return false;

    const health: unknown = await response.json();
    return (
      typeof health === "object" &&
      health !== null &&
      "version" in health &&
      typeof health.version === "string" &&
      satisfies(health.version, versionRange)
    );
  } catch {
    return false;
  }
}

function pickWeightedRelayer(
  relayers: readonly RelayerRecord[],
  random: () => number,
): RelayerRecord | null {
  if (relayers.length === 0) return null;
  if (relayers.length === 1) return relayers[0]!;

  const weights = relayers.map(({ stakeAmount, feeBps }) =>
    scoreRelayer(Number(stakeAmount), feeBps),
  );
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total === 0) {
    return relayers[Math.floor(random() * relayers.length)]!;
  }

  let remaining = random() * total;
  for (let index = 0; index < relayers.length; index += 1) {
    remaining -= weights[index]!;
    if (remaining <= 0) return relayers[index]!;
  }
  return relayers.at(-1)!;
}

function scoreRelayer(stake: number, feeBps: number): number {
  const fee = feeBps / 10_000;
  return stake * Math.max(0, 1 - 25 * fee * fee);
}

function positiveIntegerOrDefault(
  value: number | undefined,
  fallback: number,
): number {
  return Number.isSafeInteger(value) && value! > 0 ? value! : fallback;
}
