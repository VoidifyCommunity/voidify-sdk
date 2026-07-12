import { PublicKey } from "@solana/web3.js";
import { parseUnits } from "@/utils/amount.js";

const UNSIGNED_INTEGER_RE = /^\d+$/;
const U64_MAX = (1n << 64n) - 1n;

export interface IntegerBounds {
  min?: number;
  max?: number;
}

export interface PaginationInput {
  offset?: string;
  limit?: string;
}

export interface PaginationOptions {
  offset?: number;
  limit?: number;
}

export function parsePublicKey(value: string, label = "public key"): PublicKey {
  try {
    return new PublicKey(value);
  } catch {
    throw new Error(`Invalid ${label}: "${value}"`);
  }
}

export function parseOptionalPublicKey(
  value: string | undefined,
  label = "public key",
): PublicKey | undefined {
  return value === undefined ? undefined : parsePublicKey(value, label);
}

export function parseInteger(
  value: string,
  label: string,
  bounds: IntegerBounds = {},
): number {
  if (!/^[+-]?\d+$/.test(value)) {
    throw new Error(
      `Invalid ${label}: expected an integer, received "${value}"`,
    );
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Invalid ${label}: integer is outside the safe range`);
  }
  if (bounds.min !== undefined && parsed < bounds.min) {
    throw new Error(`Invalid ${label}: expected at least ${bounds.min}`);
  }
  if (bounds.max !== undefined && parsed > bounds.max) {
    throw new Error(`Invalid ${label}: expected at most ${bounds.max}`);
  }
  return parsed;
}

export function parseBps(value: string, label: string, max = 10_000): number {
  return parseInteger(value, label, { min: 0, max });
}

export function parseU64(value: string, label: string): bigint {
  if (!UNSIGNED_INTEGER_RE.test(value)) {
    throw new Error(
      `Invalid ${label}: expected a non-negative integer, received "${value}"`,
    );
  }
  const parsed = BigInt(value);
  if (parsed > U64_MAX) {
    throw new Error(`Invalid ${label}: value exceeds the u64 maximum`);
  }
  return parsed;
}

export function parseAmount(
  value: string,
  decimals: number,
  label = "amount",
): bigint {
  let parsed: bigint;
  try {
    parsed = parseUnits(value, decimals);
  } catch (error) {
    const detail =
      error instanceof Error
        ? error.message.replace(/^parseUnits:\s*/, "")
        : String(error);
    throw new Error(`Invalid ${label}: ${detail}`, { cause: error });
  }
  if (parsed < 0n) {
    throw new Error(`Invalid ${label}: expected a non-negative amount`);
  }
  if (parsed > U64_MAX) {
    throw new Error(`Invalid ${label}: value exceeds the u64 maximum`);
  }
  return parsed;
}

export function parsePaginationOptions(
  options: PaginationInput,
): PaginationOptions {
  return {
    offset:
      options.offset === undefined
        ? undefined
        : parseInteger(options.offset, "--offset", { min: 0 }),
    limit:
      options.limit === undefined
        ? undefined
        : parseInteger(options.limit, "--limit", { min: 1 }),
  };
}
