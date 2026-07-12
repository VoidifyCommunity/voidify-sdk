import type { PeerDiscoveryCache } from "@/substream/peer/types.js";
import { normalizeBaseUrl } from "@/substream/peer/utils.js";
import type {
  CacheStore,
  CacheValue,
  SubstreamPeer,
} from "@/substream/types.js";

interface PeerDiscoveryCacheValue extends CacheValue {
  peers: unknown[];
}

const PEER_DISCOVERY_CACHE_NAMESPACE = "substream.peerDiscovery";
const CHAIN_REGISTRATION_PEERS_CACHE_KEY = "chainRegistrations";

export class InMemoryPeerDiscoveryCache implements PeerDiscoveryCache {
  private peers: SubstreamPeer[] | null = null;

  async read(): Promise<SubstreamPeer[] | null> {
    return this.peers ? [...this.peers] : null;
  }

  async write(peers: SubstreamPeer[]): Promise<void> {
    this.peers = [...peers];
  }
}

export class CacheStorePeerDiscoveryCache implements PeerDiscoveryCache {
  private readonly memory = new InMemoryPeerDiscoveryCache();

  constructor(private readonly store: CacheStore) {}

  async read(): Promise<SubstreamPeer[] | null> {
    const cached = await this.memory.read();
    if (cached) return cached;

    const stored = await this.readStored(
      PEER_DISCOVERY_CACHE_NAMESPACE,
      CHAIN_REGISTRATION_PEERS_CACHE_KEY,
    );
    if (stored) {
      await this.memory.write(stored);
      return stored;
    }

    return null;
  }

  async write(peers: SubstreamPeer[]): Promise<void> {
    await this.memory.write(peers);
    await this.store.put({
      namespace: PEER_DISCOVERY_CACHE_NAMESPACE,
      key: CHAIN_REGISTRATION_PEERS_CACHE_KEY,
      value: {
        peers: [...peers],
      } satisfies PeerDiscoveryCacheValue,
      updatedAt: Date.now(),
      expiresAt: null,
    });
  }

  private async readStored(
    namespace: string,
    key: string,
  ): Promise<SubstreamPeer[] | null> {
    const row = await this.store.get(namespace, key);
    if (!row) return null;

    const value = row.value as Partial<PeerDiscoveryCacheValue>;
    if (!Array.isArray(value.peers)) return null;

    const peers = value.peers
      .map(peerFromCacheValue)
      .filter((peer): peer is SubstreamPeer => peer !== null);
    return [...peers];
  }
}

function peerFromCacheValue(peer: unknown): SubstreamPeer | null {
  if (!isPeerCacheEntry(peer)) return null;

  try {
    const relayerUrl = normalizeBaseUrl(peer.relayerUrl);
    if (!relayerUrl) return null;
    const substreamUrl = normalizeBaseUrl(peer.substreamUrl);
    if (!substreamUrl) return null;
    return {
      ...peer,
      relayerUrl,
      substreamUrl,
    };
  } catch {
    return null;
  }
}

function isPeerCacheEntry(peer: unknown): peer is SubstreamPeer {
  if (!peer || typeof peer !== "object") return false;

  const value = peer as Partial<SubstreamPeer>;
  return (
    typeof value.relayerUrl === "string" &&
    typeof value.substreamUrl === "string" &&
    value.source === "chain-substream-registration"
  );
}
