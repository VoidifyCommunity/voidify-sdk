import type { SubstreamPeer } from "@/substream/types.js";

export function positiveIntegerOrDefault(
  value: number,
  fallback: number,
): number {
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.floor(value);
}

export function normalizePeerSubstreamUrl(
  peer: Pick<SubstreamPeer, "substreamUrl">,
): string {
  return peer.substreamUrl.trim().replace(/\/+$/, "");
}

export function peerKey(peer: SubstreamPeer): string {
  return peer.relayerPubkey ?? peer.substreamUrl;
}

export function normalizeBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}
