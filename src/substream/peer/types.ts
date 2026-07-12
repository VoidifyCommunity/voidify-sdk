import type { EventScope, SubstreamPeer } from "@/substream/types.js";

export interface PeerDiscovery {
  discover(): Promise<SubstreamPeer[]>;
  refresh(): Promise<SubstreamPeer[]>;
  remove(peer: SubstreamPeer): Promise<void>;
}

export interface PeerDiscoveryCache {
  read(): Promise<SubstreamPeer[] | null>;
  write(peers: SubstreamPeer[]): Promise<void>;
}

export interface PeerSelector {
  rank(scope: EventScope, peers: SubstreamPeer[]): Promise<PeerSelection>;
  reportSuccess(peer: SubstreamPeer): void;
}

export interface PeerSelection {
  peers: SubstreamPeer[];
  failed: Array<{
    peer: SubstreamPeer;
    error: string;
  }>;
}
