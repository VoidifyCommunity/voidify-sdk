import { Context, type SubstreamMode } from "@/context.js";
import { defaultUserConfigPath, loadConfig } from "@/cli/config/loader.js";
import type { VoidifyConfig } from "@/cli/config/types.js";
import { resolveKeypair } from "@/cli/config/keypair.js";
import { makeSQLiteStores } from "@/substream/database/sqlite.js";
import {
  registerNovaTokenConfigs,
} from "@/voidify/nova/note.js";
import { expandHome } from "@/utils/path.js";
import { parsePublicKey } from "@/cli/parse.js";

export { expandHome } from "@/utils/path.js";

export const SOL_DECIMALS = 9;

export interface GlobalOptions {
  config?: string;
  keypair?: string;
  url?: string;
}

export function loadCliConfig(opts: GlobalOptions): VoidifyConfig {
  return loadConfig({
    configPath: opts.config ?? defaultUserConfigPath(),
    rpcUrl: opts.url,
  });
}

export async function contextFromConfig(
  cfg: VoidifyConfig,
  cliKeypairPath?: string,
): Promise<Context> {
  registerNovaTokenConfigs(cfg.tokens);

  const keypair = resolveKeypair(cfg, cliKeypairPath);
  const tokenFeeds: Record<string, string> = {};
  for (const token of Object.values(cfg.tokens ?? {})) {
    const mintAddress = parsePublicKey(
      token.mintAddress,
      "tokens.<symbol>.mintAddress",
    ).toBase58();
    tokenFeeds[mintAddress] = token.feedId;
  }

  const substream = (() => {
    const cs = cfg.substream;
    if (!cs) return undefined;
    const dbPath = expandHome(cs.dbPath);
    const makeRepos = () => makeSQLiteStores(dbPath, cfg.programId);
    const type: SubstreamMode =
      "type" in cs && cs.type === "local" ? "local" : "peer";
    return {
      type,
      makeRepos,
      peerTimeoutMs: cs.peerTimeoutMs,
      peerSyncWaitTimeoutMs: cs.peerSyncWaitTimeoutMs,
      maxPeers: cs.maxPeers,
    };
  })();

  return new Context({
    rpcUrl: cfg.rpcUrl,
    programId: cfg.programId
      ? parsePublicKey(cfg.programId, "programId")
      : undefined,
    stakingProgramId: cfg.stakingProgramId
      ? parsePublicKey(cfg.stakingProgramId, "stakingProgramId")
      : undefined,
    wallet: keypair,
    substream,
    tokenFeeds,
    relayerVersionRange: cfg.relayerVersionRange,
    wasmPath: cfg.proof ? expandHome(cfg.proof.wasmPath) : undefined,
    zkeyPath: cfg.proof ? expandHome(cfg.proof.zkeyPath) : undefined,
    novaWasmPath: cfg.proof?.novaWasmPath
      ? expandHome(cfg.proof.novaWasmPath)
      : undefined,
    novaZkeyPath: cfg.proof?.novaZkeyPath
      ? expandHome(cfg.proof.novaZkeyPath)
      : undefined,
  });
}

export async function createServiceContext(
  opts: GlobalOptions,
): Promise<Context> {
  return contextFromConfig(loadCliConfig(opts), opts.keypair);
}
