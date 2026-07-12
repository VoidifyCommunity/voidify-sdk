import * as anchor from "@coral-xyz/anchor";
import nacl from "tweetnacl";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import type { SubstreamRepos } from "@/substream/types.js";
import { DEFAULT_RELAYER_VERSION_RANGE } from "@/version.js";

export type SubstreamMode = "peer" | "local";

export interface SubstreamConfig {
  type?: SubstreamMode;
  makeRepos?: () => SubstreamRepos;
  peerTimeoutMs?: number;
  peerSyncWaitTimeoutMs?: number;
  maxPeers?: number;
}

export interface ContextOptions {
  rpcUrl?: string;
  programId?: PublicKey;
  stakingProgramId?: PublicKey;
  wallet?: anchor.Wallet | Keypair | null;
  substream?: SubstreamConfig;
  wasmPath?: string;
  zkeyPath?: string;
  novaWasmPath?: string;
  novaZkeyPath?: string;
  messageSigner?: (message: Uint8Array) => Promise<Uint8Array>;
  tokenFeeds?: Record<string, string>;
  switchboardNetwork?: "mainnet" | "devnet";
  relayerVersionRange?: string;
}

type MessageSigner = (message: Uint8Array) => Promise<Uint8Array>;

type NormalizedContextOptions = Omit<ContextOptions, "wallet" | "messageSigner"> & {
  wallet: anchor.Wallet | null;
  messageSigner: MessageSigner | undefined;
};

export class Context {
  private readonly options: NormalizedContextOptions;
  private readonly _connection: Connection | null;
  readonly wallet: anchor.Wallet | null;

  constructor(opts: ContextOptions = {}) {
    const sourceWallet = opts.wallet ?? null;
    const wallet =
      sourceWallet instanceof Keypair
        ? new anchor.Wallet(sourceWallet)
        : sourceWallet;
    const messageSigner =
      opts.messageSigner ??
      (sourceWallet instanceof Keypair
        ? makeKeypairMessageSigner(sourceWallet)
        : makeWalletMessageSigner(sourceWallet));

    this.options = {
      ...opts,
      wallet,
      messageSigner: messageSigner ?? undefined,
    };
    this._connection = this.options.rpcUrl
      ? new Connection(this.options.rpcUrl, {
          commitment: "confirmed",
          disableRetryOnRateLimit: true,
        })
      : null;
    this.wallet = wallet;
  }

  with(overrides: ContextOptions): Context {
    const merged: ContextOptions = {
      ...this.options,
      ...overrides,
    };

    // A wallet replacement should derive its own signer unless explicitly set.
    if ("wallet" in overrides && !("messageSigner" in overrides)) {
      merged.messageSigner = undefined;
    }

    return new Context(merged);
  }

  /** @deprecated Use `with({ rpcUrl })` instead. */
  withRpcUrl(rpcUrl: string): Context {
    return this.with({ rpcUrl });
  }

  get rpcUrl(): string {
    if (!this.options.rpcUrl) {
      throw new Error("rpcUrl is required for this operation");
    }
    return this.options.rpcUrl;
  }

  get connection(): Connection {
    if (!this._connection) {
      throw new Error("rpcUrl/connection is required for this operation");
    }
    return this._connection;
  }

  get programId(): PublicKey {
    if (!this.options.programId) {
      throw new Error("programId is required for this operation");
    }
    return this.options.programId;
  }

  get stakingProgramId(): PublicKey {
    if (!this.options.stakingProgramId) {
      throw new Error("stakingProgramId is required for this operation");
    }
    return this.options.stakingProgramId;
  }

  hasStakingProgramId(): boolean {
    return this.options.stakingProgramId != null;
  }

  get substream(): SubstreamConfig {
    if (!this.options.substream) {
      throw new Error("substream config is required for this operation");
    }
    return this.options.substream;
  }

  get tokenFeeds(): Readonly<Record<string, string>> {
    return this.options.tokenFeeds ?? {};
  }

  get switchboardNetwork(): "mainnet" | "devnet" {
    return this.options.switchboardNetwork ?? "mainnet";
  }

  get relayerVersionRange(): string {
    return this.options.relayerVersionRange ?? DEFAULT_RELAYER_VERSION_RANGE;
  }

  get wasmPath(): string {
    if (!this.options.wasmPath) {
      throw new Error(
        "wasmPath is required for this operation (proof generation)",
      );
    }
    return this.options.wasmPath;
  }

  get zkeyPath(): string {
    if (!this.options.zkeyPath) {
      throw new Error(
        "zkeyPath is required for this operation (proof generation)",
      );
    }
    return this.options.zkeyPath;
  }

  get novaWasmPath(): string {
    if (!this.options.novaWasmPath) {
      throw new Error(
        "novaWasmPath is required for this operation (Nova proof generation)",
      );
    }
    return this.options.novaWasmPath;
  }

  get novaZkeyPath(): string {
    if (!this.options.novaZkeyPath) {
      throw new Error(
        "novaZkeyPath is required for this operation (Nova proof generation)",
      );
    }
    return this.options.novaZkeyPath;
  }

  get publicKey(): PublicKey {
    if (!this.wallet) {
      throw new Error("wallet is required for this operation");
    }
    return this.wallet.publicKey;
  }

  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    if (!this.options.messageSigner) {
      throw new Error(
        "Nova requires wallet message signing. Provide a Keypair wallet or a wallet adapter with signMessage(message).",
      );
    }
    return this.options.messageSigner(message);
  }
}

function makeWalletMessageSigner(
  wallet: anchor.Wallet | Keypair | null,
): ((message: Uint8Array) => Promise<Uint8Array>) | null {
  if (!wallet || wallet instanceof Keypair) return null;
  const candidate = wallet as anchor.Wallet & {
    signMessage?: (message: Uint8Array) => Promise<Uint8Array>;
  };
  if (typeof candidate.signMessage !== "function") return null;
  return async (message) => candidate.signMessage!(message);
}

function makeKeypairMessageSigner(
  keypair: Keypair,
): (message: Uint8Array) => Promise<Uint8Array> {
  return async (message) => {
    return nacl.sign.detached(message, keypair.secretKey);
  };
}
