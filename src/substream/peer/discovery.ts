import type { Context } from "@/context.js";
import { InMemoryPeerDiscoveryCache } from "@/substream/peer/cache.js";
import type {
  PeerDiscovery,
  PeerDiscoveryCache,
} from "@/substream/peer/types.js";
import { normalizeBaseUrl, peerKey } from "@/substream/peer/utils.js";
import type { SubstreamPeer } from "@/substream/types.js";
import { VoidifyProgram } from "@/voidify/program.js";

interface SubstreamConfigAccount {
  owner: { toBase58(): string };
  url: string;
}

const FAILED_PEER_BACKOFF_MS = 60_000;

export class ChainSubstreamRegistrationDiscovery implements PeerDiscovery {
  private readonly cache: PeerDiscoveryCache;
  private readonly suppressed: SuppressedPeers;

  constructor(
    private readonly ctx: Context,
    cache: PeerDiscoveryCache = new InMemoryPeerDiscoveryCache(),
  ) {
    this.cache = cache;
    this.suppressed = new SuppressedPeers(FAILED_PEER_BACKOFF_MS);
  }

  async discover(): Promise<SubstreamPeer[]> {
    try {
      return await this.refresh();
    } catch (error) {
      const fallback = await this.cache.read();
      if (fallback) return this.suppressed.filter(fallback);
      throw error;
    }
  }

  async refresh(): Promise<SubstreamPeer[]> {
    const peers = registrationsToPeers(await this.loadRegistrations());
    await this.cache.write(peers).catch(() => undefined);
    return this.suppressed.filter(peers);
  }

  async remove(peer: SubstreamPeer): Promise<void> {
    this.suppressed.add(peer);
  }

  private async loadRegistrations(): Promise<SubstreamConfigAccount[]> {
    const voidify = new VoidifyProgram(this.ctx.connection, this.ctx.programId);
    const rows =
      (await voidify.program.account.substreamConfig.all()) as Array<{
        account: SubstreamConfigAccount;
      }>;
    return rows.map(({ account }) => account);
  }
}

export class ChainRelayerAccountDiscovery extends ChainSubstreamRegistrationDiscovery {}

export interface SelfFilteringPeerDiscoveryOptions {
  ownerPubkey: string;
}

export class SelfFilteringPeerDiscovery implements PeerDiscovery {
  private readonly ownerPubkey: string;

  constructor(
    private readonly inner: PeerDiscovery,
    options: SelfFilteringPeerDiscoveryOptions,
  ) {
    this.ownerPubkey = options.ownerPubkey;
  }

  async discover(): Promise<SubstreamPeer[]> {
    return this.filterSelf(await this.inner.discover());
  }

  async refresh(): Promise<SubstreamPeer[]> {
    return this.filterSelf(await this.inner.refresh());
  }

  async remove(peer: SubstreamPeer): Promise<void> {
    await this.inner.remove(peer);
  }

  private filterSelf(peers: SubstreamPeer[]): SubstreamPeer[] {
    return peers.filter((peer) => !this.isSelf(peer));
  }

  private isSelf(peer: SubstreamPeer): boolean {
    return peer.relayerPubkey === this.ownerPubkey;
  }
}

class SuppressedPeers {
  private readonly suppressedUntil = new Map<string, number>();

  constructor(private readonly backoffMs: number) {}

  add(peer: SubstreamPeer): void {
    this.suppressedUntil.set(peerKey(peer), Date.now() + this.backoffMs);
  }

  filter(peers: SubstreamPeer[]): SubstreamPeer[] {
    const now = Date.now();
    this.prune(now);
    return peers.filter((peer) => {
      const until = this.suppressedUntil.get(peerKey(peer));
      return until === undefined || until <= now;
    });
  }

  private prune(now: number): void {
    for (const [key, until] of this.suppressedUntil) {
      if (until <= now) this.suppressedUntil.delete(key);
    }
  }
}

function registrationsToPeers(
  accounts: SubstreamConfigAccount[],
): SubstreamPeer[] {
  return accounts
    .map((account) => registrationToPeer(account))
    .filter((peer): peer is SubstreamPeer => peer !== null);
}

function registrationToPeer(
  account: SubstreamConfigAccount,
): SubstreamPeer | null {
  const substreamUrl = normalizeBaseUrl(account.url);
  if (!substreamUrl) return null;

  return {
    relayerPubkey: account.owner.toBase58(),
    relayerUrl: substreamUrl,
    substreamUrl,
    source: "chain-substream-registration",
  };
}
