import { Context } from "@/context.js";
import { getMint } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";

export const NATIVE_SOL_MINT_ADDRESS =
  "So11111111111111111111111111111111111111112";

export interface NovaTokenConfig {
  decimals: number;
  mintAddress: string;
  feedId?: string;
}

export type NovaTokenInput = string | NovaTokenConfig;

export interface ResolvedNovaTokenConfig extends NovaTokenConfig {
  token: string;
}

export class NovaNoteError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "NovaNoteError";
  }
}

export const DEFAULT_NOVA_TOKEN_CONFIGS = {
  SOL: {
    decimals: 9,
    mintAddress: NATIVE_SOL_MINT_ADDRESS,
    feedId:
      "0xc5844a98ff37b7ea928409eb08507e1bfe54f5493c3d7f6012ef9c5e457ec031",
  },
  USDC: {
    decimals: 6,
    mintAddress: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    feedId:
      "0xc07d7198b8683c594dae1ca8e0a40b0059a30f80f7179ee4481b7dbc9c1fd9ab",
  },
  VOID: {
    decimals: 6,
    mintAddress: "J2bUGZDxRDpsVfjZqKwn6yYCUKFmqzHgt8UajhGtpump",
    feedId:
      "0x5ee19b1c371f5e085f161e8c32b300a6a178df4e6c4bf73ced62b58a2ccfb150",
  },
} as const satisfies Record<string, NovaTokenConfig>;

const novaTokenConfigs: Record<string, ResolvedNovaTokenConfig> = {};

export function registerNovaTokenConfig(
  tokenName: string,
  config: NovaTokenConfig,
): void {
  validateDecimals(config.decimals);
  const token = tokenName.trim();
  if (!token) throw new NovaNoteError("Nova token name must be non-empty");
  if (token.includes("-")) {
    throw new NovaNoteError("Nova token name cannot contain '-'");
  }
  novaTokenConfigs[token] = {
    token,
    decimals: config.decimals,
    mintAddress: new PublicKey(config.mintAddress).toBase58(),
    feedId: config.feedId,
  };
}

export function registerNovaTokenConfigs(
  configs: Record<string, NovaTokenConfig> | undefined | null,
): void {
  for (const [token, config] of Object.entries(configs ?? {})) {
    registerNovaTokenConfig(token, config);
  }
}

registerNovaTokenConfigs(DEFAULT_NOVA_TOKEN_CONFIGS);

export function listNovaTokenConfigs(): ResolvedNovaTokenConfig[] {
  return Object.values(novaTokenConfigs);
}

export function resolveNovaTokenConfig(
  token: NovaTokenInput = "SOL",
): ResolvedNovaTokenConfig {
  if (typeof token !== "string") {
    validateDecimals(token.decimals);
    const mintAddress = new PublicKey(token.mintAddress).toBase58();
    const registered = Object.values(novaTokenConfigs).find(
      (config) => config.mintAddress === mintAddress,
    );
    if (!registered) {
      throw new NovaNoteError(
        `Unknown mint "${mintAddress}" - register it with a token name before creating a Nova note`,
      );
    }
    if (registered.decimals !== token.decimals) {
      throw new NovaNoteError(
        `Token decimals mismatch for "${registered.token}": expected ${registered.decimals}, got ${token.decimals}`,
      );
    }
    return registered;
  }
  const registered =
    novaTokenConfigs[token] ??
    Object.values(novaTokenConfigs).find(
      (config) => config.mintAddress === token,
    );
  if (!registered) {
    throw new NovaNoteError(
      `Unknown token "${token}" - pass a NovaTokenConfig with mintAddress and decimals`,
    );
  }
  return registered;
}

export async function resolveNovaTokenConfigFromChain(
  ctx: Context,
  token: NovaTokenInput = "SOL",
): Promise<ResolvedNovaTokenConfig> {
  if (typeof token !== "string" || novaTokenConfigs[token] !== undefined) {
    return resolveNovaTokenConfig(token);
  }
  const mint = new PublicKey(token);
  const mintInfo = await getMint(ctx.connection, mint);
  return {
    token: mint.toBase58(),
    decimals: mintInfo.decimals,
    mintAddress: mint.toBase58(),
  };
}

export function validateNovaTokenDecimals(decimals: number): void {
  validateDecimals(decimals);
}

function validateDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new NovaNoteError(`Invalid token decimals: ${decimals}`);
  }
}
