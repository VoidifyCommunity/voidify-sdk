export type EventScopeType = string;

export interface EventScope {
  scopeType: EventScopeType;
  scopeKey: string;
}

export type SubstreamScopeSource = "manual" | "peer" | "live-event";
export type SubstreamScopeStatus = "pending" | "syncing" | "ready" | "failed";

export interface SubstreamScopeRecord extends EventScope {
  source: SubstreamScopeSource;
  status: SubstreamScopeStatus;
  lastDiscoveredAt: number;
  lastSyncStartedAt: number | null;
  lastSyncCompletedAt: number | null;
  lastError: string | null;
  metadata: Record<string, unknown>;
}

export type ChainEventPayload = Record<string, unknown>;

export interface ChainEventRecord extends EventScope {
  eventName: string;
  eventIndex: bigint;
  signature: string;
  slot: number | null;
  blockTime: number | null;
  address: string;
  payload: ChainEventPayload;
  createdAt: number;
}

export interface ChainEventWire extends Omit<ChainEventRecord, "eventIndex"> {
  eventIndex: string;
}

export interface DepositRecord {
  denomination: bigint;
  depositor: string;
  commitment: string;
  index: number;
  timestamp: number;
  signature: string;
}

export interface NovaCommitmentRecord {
  mint: string;
  commitment: string;
  encryptedOutput: string;
  index: number;
  leafIndex: number;
  signature: string;
  slot: number | null;
  blockTime: number | null;
}

export interface NovaDepositRecord {
  depositor: string;
  mint: string;
  denomination: bigint;
  commitment: string;
  index: number;
  timestamp: number;
  signature: string;
  slot: number | null;
  blockTime: number | null;
}

export interface WithdrawalRecord {
  mint: string;
  denomination: bigint;
  recipient: string;
  nullifierHash: string;
  relayer: string;
  fee: bigint;
  treasury: bigint;
  tokenDeducted: bigint;
  index: number;
  signature: string;
  slot: number | null;
  blockTime: number | null;
  createdAt?: number;
}

export type NovaWithdrawalRecord = WithdrawalRecord;

export interface RelayerEarning {
  mint: string;
  amount: bigint;
}

export interface RelayerRecord {
  relayerPubkey: string;
  name: string;
  url: string;
  feeBps: number;
  stakeAmount: bigint;
  isActive: boolean;
  totalWithdrawals: number;
  earnings: RelayerEarning[];
  totalTokenDeducted: bigint;
  lastUpdated: number;
}

export interface EventCursor {
  scopeType: EventScopeType;
  scopeKey: string;
  lastIndex: bigint | null;
  lastSignature: string | null;
  lastSyncAt: number;
}

export interface SyncProgress {
  current: number;
  total: number;
  signature: string;
}

export type SyncPhase = "idle" | "checking" | "syncing" | "complete" | "failed";

export interface SyncFallback {
  mode: "local";
  reason: "no-peer-available" | "peer-sync-failed";
  errors: string[];
}

export interface SyncStatus extends EventScope {
  mode: "local" | "peer";
  phase: SyncPhase;
  running: boolean;
  progress: SyncProgress | null;
  cursor: EventCursor | null;
  error: string | null;
  fallback: SyncFallback | null;
  startedAt: number | null;
  updatedAt: number;
  completedAt: number | null;
}

export interface SyncStatusReporter {
  update(status: SyncStatus): void;
}

export interface SubstreamPeer {
  relayerPubkey?: string;
  relayerUrl: string;
  substreamUrl: string;
  source: "chain-substream-registration";
}

export interface PeerHealth {
  peer: SubstreamPeer;
  ok: boolean;
  latencyMs: number | null;
  error?: string;
}

export type ApplyOutcome =
  | { kind: "applied"; cursor: bigint }
  | { kind: "duplicate"; cursor: bigint }
  | { kind: "gap"; expected: bigint; got: bigint };

export interface EventStore {
  initialize(): Promise<void>;
  apply(scope: EventScope, event: ChainEventRecord): Promise<ApplyOutcome>;
  applyBatch(
    scope: EventScope,
    events: ChainEventRecord[],
  ): Promise<ApplyOutcome>;
  list(
    scope: EventScope,
    opts?: { offset?: number; limit?: number },
  ): Promise<ChainEventRecord[]>;
  getAfter(scope: EventScope, afterIndex?: bigint): Promise<ChainEventRecord[]>;
  count(scope: EventScope): Promise<number>;
  getCursor(scope: EventScope): Promise<EventCursor | null>;
}

export interface EventProjection {
  id: string;
  matches(event: ChainEventRecord): boolean;
  apply(events: ChainEventRecord[]): Promise<void>;
}

export type ProjectionStateValue = Record<string, unknown>;

export interface ProjectionStateRecord {
  projectionId: string;
  key: string;
  value: ProjectionStateValue;
  updatedAt: number;
  lastEventIndex: bigint | null;
}

export interface ProjectionStore {
  initialize(): Promise<void>;
  get(projectionId: string, key: string): Promise<ProjectionStateRecord | null>;
  put(record: ProjectionStateRecord): Promise<void>;
  delete(projectionId: string, key: string): Promise<void>;
  list(projectionId: string): Promise<ProjectionStateRecord[]>;
  clear(projectionId: string): Promise<void>;
}

export type CacheValue = Record<string, unknown>;

export interface CacheRecord {
  namespace: string;
  key: string;
  value: CacheValue;
  updatedAt: number;
  expiresAt: number | null;
}

export interface CacheStore {
  initialize(): Promise<void>;
  get(namespace: string, key: string): Promise<CacheRecord | null>;
  put(record: CacheRecord): Promise<void>;
  delete(namespace: string, key: string): Promise<void>;
  clear(namespace: string): Promise<void>;
}

export interface SubstreamStores {
  events: EventStore;
  projections: ProjectionStore;
  cache: CacheStore;
}

export type SubstreamRepos = SubstreamStores;
