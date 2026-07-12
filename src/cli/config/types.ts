import os from "node:os";
import path from "node:path";
import { DEFAULT_NOVA_TOKEN_CONFIGS } from "@/voidify/nova/token-config.js";
import { DEFAULT_RELAYER_VERSION_RANGE } from "@/version.js";

export type KeypairSource =
  | { type: "file"; path: string }
  | { type: "base58"; key: string };

export type SubstreamSource =
  | {
      type?: "peer";
      dbPath: string;
      peerTimeoutMs?: number;
      peerSyncWaitTimeoutMs?: number;
      maxPeers?: number;
    }
  | {
      type: "local";
      dbPath: string;
      peerTimeoutMs?: number;
      peerSyncWaitTimeoutMs?: number;
      maxPeers?: number;
    };

export interface VoidifyConfig {
  rpcUrl: string;
  programId: string;
  stakingProgramId?: string | null;
  tokens?: Record<
    string,
    {
      mintAddress: string;
      decimals: number;
      feedId: string;
    }
  > | null;
  keypair?: KeypairSource | null;
  substream?: SubstreamSource | null;
  proof?: {
    wasmPath: string;
    zkeyPath: string;
    novaWasmPath?: string;
    novaZkeyPath?: string;
  } | null;
  substreamServer?: { port: number; host: string; dbPath: string } | null;
  relayerServer?: {
    port: number;
    host: string;
  } | null;
  relayerVersionRange?: string;
}

interface VoidifyDefaults {
  rpcUrl: string;
  tokens: NonNullable<VoidifyConfig["tokens"]>;
  substream: NonNullable<VoidifyConfig["substream"]>;
  proof: NonNullable<VoidifyConfig["proof"]>;
  substreamServer: NonNullable<VoidifyConfig["substreamServer"]>;
  relayerServer: NonNullable<VoidifyConfig["relayerServer"]>;
  relayerVersionRange: string;
}

export function defaultUserConfigDir(): string {
  if (process.platform === "win32") {
    const appData =
      process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, "voidify");
  }
  const xdgHome =
    process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config");
  return path.join(xdgHome, "voidify");
}

const defaultConfigPath = (...parts: string[]): string =>
  path.join(defaultUserConfigDir(), ...parts);

export const defaults: VoidifyDefaults = {
  rpcUrl: "https://api.mainnet-beta.solana.com",
  tokens: structuredClone(DEFAULT_NOVA_TOKEN_CONFIGS),
  substream: {
    dbPath: defaultConfigPath("substream.db"),
  },
  proof: {
    wasmPath: defaultConfigPath("assets", "withdraw.wasm"),
    zkeyPath: defaultConfigPath("assets", "withdraw.zkey"),
    novaWasmPath: defaultConfigPath("assets", "nova-transaction.wasm"),
    novaZkeyPath: defaultConfigPath("assets", "nova-transaction.zkey"),
  },
  substreamServer: {
    port: 3003,
    host: "0.0.0.0",
    dbPath: defaultConfigPath("substream-server.db"),
  },
  relayerServer: {
    port: 3002,
    host: "0.0.0.0",
  },
  relayerVersionRange: DEFAULT_RELAYER_VERSION_RANGE,
};
