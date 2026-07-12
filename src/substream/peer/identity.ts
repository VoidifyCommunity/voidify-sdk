import nacl from "tweetnacl";
import { PublicKey } from "@solana/web3.js";
import type { Context } from "@/context.js";
import type { SubstreamPeer } from "@/substream/types.js";
import { normalizePeerSubstreamUrl, peerKey } from "@/substream/peer/utils.js";
import {
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  randomBytes,
} from "@/utils/bytes.js";

const IDENTITY_VERSION = "substream-identity:v1";
const DEFAULT_MAX_AGE_MS = 60_000;

export interface PeerIdentityWire {
  owner: string;
  audience: string;
  nonce: string;
  timestamp: number;
  signature: string;
}

export interface PeerIdentityVerifierOptions {
  timeoutMs: number;
  maxAgeMs?: number;
}

export class PeerIdentityVerifier {
  private readonly maxAgeMs: number;
  private readonly verified = new Map<string, number>();

  constructor(private readonly options: PeerIdentityVerifierOptions) {
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  }

  async verify(peer: SubstreamPeer): Promise<void> {
    const key = identityCacheKey(peer);
    const verifiedAt = this.verified.get(key);
    if (verifiedAt !== undefined && Date.now() - verifiedAt <= this.maxAgeMs) {
      return;
    }

    await verifyPeerIdentity(peer, {
      timeoutMs: this.options.timeoutMs,
      maxAgeMs: this.maxAgeMs,
    });
    this.verified.set(key, Date.now());
  }

  forget(peer: SubstreamPeer): void {
    this.verified.delete(identityCacheKey(peer));
  }
}

export async function createPeerIdentity(
  ctx: Context,
  audience: string,
  nonce: string,
): Promise<PeerIdentityWire> {
  const owner = ctx.publicKey.toBase58();
  const timestamp = Date.now();
  const signature = await ctx.signMessage(
    identityMessage({ owner, audience, nonce, timestamp }),
  );
  return {
    owner,
    audience,
    nonce,
    timestamp,
    signature: bytesToBase64(signature),
  };
}

export async function verifyPeerIdentity(
  peer: SubstreamPeer,
  options: PeerIdentityVerifierOptions,
): Promise<void> {
  const expectedOwner = peer.relayerPubkey;
  if (!expectedOwner) {
    throw new Error("peer identity cannot be verified without relayer pubkey");
  }

  const audience = normalizePeerSubstreamUrl(peer);
  const nonce = bytesToHex(randomBytes(16));
  const url = new URL(`${audience}/api/identity`);
  url.searchParams.set("audience", audience);
  url.searchParams.set("nonce", nonce);

  const response = await fetch(url, {
    method: "GET",
    signal: AbortSignal.timeout(options.timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`identity request failed: ${response.statusText}`);
  }

  const identity = parsePeerIdentity(await response.json());
  assertPeerIdentity(identity, {
    owner: expectedOwner,
    audience,
    nonce,
    maxAgeMs: options.maxAgeMs ?? DEFAULT_MAX_AGE_MS,
  });
}

function assertPeerIdentity(
  identity: PeerIdentityWire,
  expected: {
    owner: string;
    audience: string;
    nonce: string;
    maxAgeMs: number;
  },
): void {
  if (identity.owner !== expected.owner) {
    throw new Error(
      `peer identity owner mismatch: expected ${expected.owner}, got ${identity.owner}`,
    );
  }
  if (identity.audience !== expected.audience) {
    throw new Error(
      `peer identity audience mismatch: expected ${expected.audience}, got ${identity.audience}`,
    );
  }
  if (identity.nonce !== expected.nonce) {
    throw new Error("peer identity nonce mismatch");
  }
  if (Math.abs(Date.now() - identity.timestamp) > expected.maxAgeMs) {
    throw new Error("peer identity timestamp is outside the allowed window");
  }
  if (!verifyIdentitySignature(identity)) {
    throw new Error(
      `peer identity signature verification failed for owner ${identity.owner}`,
    );
  }
}

function verifyIdentitySignature(identity: PeerIdentityWire): boolean {
  try {
    const publicKey = new PublicKey(identity.owner);
    return nacl.sign.detached.verify(
      identityMessage({
        owner: identity.owner,
        audience: identity.audience,
        nonce: identity.nonce,
        timestamp: identity.timestamp,
      }),
      base64ToBytes(identity.signature),
      publicKey.toBytes(),
    );
  } catch {
    return false;
  }
}

function parsePeerIdentity(value: unknown): PeerIdentityWire {
  const identity = value as Partial<PeerIdentityWire> | null;
  if (
    !identity ||
    typeof identity.owner !== "string" ||
    typeof identity.audience !== "string" ||
    typeof identity.nonce !== "string" ||
    typeof identity.timestamp !== "number" ||
    typeof identity.signature !== "string"
  ) {
    throw new Error("invalid peer identity response");
  }
  return {
    owner: identity.owner,
    audience: identity.audience,
    nonce: identity.nonce,
    timestamp: identity.timestamp,
    signature: identity.signature,
  };
}

function identityMessage(args: {
  owner: string;
  audience: string;
  nonce: string;
  timestamp: number;
}): Uint8Array {
  return new TextEncoder().encode(
    `${IDENTITY_VERSION}:${args.owner}:${args.audience}:${args.nonce}:${args.timestamp}`,
  );
}

function identityCacheKey(peer: SubstreamPeer): string {
  return `${peerKey(peer)}:${normalizePeerSubstreamUrl(peer)}`;
}
