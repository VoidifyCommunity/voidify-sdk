import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";

/** Convert SDK values into stable JSON-friendly CLI values. */
export function toCliValue(value: unknown): unknown {
  if (typeof value === "bigint" || BN.isBN(value)) return value.toString();
  if (value instanceof PublicKey) return value.toBase58();
  if (Buffer.isBuffer(value)) return `0x${value.toString("hex")}`;
  if (value instanceof Uint8Array) {
    return `0x${Buffer.from(value).toString("hex")}`;
  }
  if (Array.isArray(value)) return value.map(toCliValue);
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      output[key] = toCliValue(item);
    }
    return output;
  }
  return value;
}

export function stringifyCliJson(
  value: unknown,
  space?: string | number,
): string | undefined {
  return JSON.stringify(toCliValue(value), null, space);
}

export function printJson(label: string | undefined, value: unknown): void {
  const json = stringifyCliJson(value, 2);
  if (label) {
    console.log(`${label}:`, json);
    return;
  }
  console.log(json);
}
