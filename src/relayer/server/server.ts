import type { Express, Request, Response } from "express";
import { Server } from "http";
import { PublicKey } from "@solana/web3.js";
import { getMint } from "@solana/spl-token";
import { Context } from "@/context.js";
import { updateQuote } from "./switchboard.js";
import { withdrawIx } from "@/voidify/classic/withdraw.js";
import {
  closeNovaWithdrawIx,
  withdrawNovaIxGroups,
  type NovaTransactionData,
} from "@/voidify/nova/index.js";
import { NATIVE_SOL_MINT_ADDRESS } from "@/voidify/nova/note.js";
import { VoidifyProgram } from "@/voidify/program.js";
import {
  expectedRelayerFee,
  isRelayerFeeWithinTolerance,
} from "@/voidify/relayer/network-fee.js";
import { signAndSend } from "@/utils/tx.js";
import type {
  NovaWithdrawRequestBody,
  WithdrawRequestBody,
  WithdrawResponse,
} from "@/relayer/types.js";
import {
  isRelayerInsufficientSolError,
  RELAYER_INSUFFICIENT_SOL_ERROR_CODE,
  RELAYER_INSUFFICIENT_SOL_ERROR_MESSAGE,
  relayerErrorDetails,
} from "@/relayer/errors.js";
import { relayerLogger as logger } from "@/utils/logger.js";
import { createExpressApp, installExpressFallbacks } from "@/server/express.js";
import { CLIENT_VERSION } from "@/version.js";

export interface RelayerServerConfig {
  port: number;
  host?: string;
  tokenFeeds: Record<string, string>;
}

type RawNovaRequest = Record<string, unknown>;

function parseNovaWithdrawRequest(raw: unknown): NovaTransactionData {
  if (!isPlainObject(raw)) {
    throw new Error("Invalid Nova request: expected object");
  }
  const obj = raw;
  const proofObj = asObject(obj.proof, "proof");
  const extObj = asObject(obj.extDataMinified, "extDataMinified");

  return {
    proof: {
      inputNullifier: asBytes(proofObj.inputNullifier, "inputNullifier"),
      proof: asBytes(proofObj.proof, "proof"),
      root: asBytes(proofObj.root, "root"),
      publicAmount: asBytes(proofObj.publicAmount, "publicAmount"),
      extDataHash: asBytes(proofObj.extDataHash, "extDataHash"),
      outputCommitment: asBytes(proofObj.outputCommitment, "outputCommitment"),
    },
    extDataMinified: {
      extAmount: asBigInt(extObj.extAmount, "extAmount"),
      fee: asBigInt(extObj.fee, "fee"),
      treasury: asBigInt(extObj.treasury, "treasury"),
    },
    encryptedOutput: asBytes(obj.encryptedOutput, "encryptedOutput"),
    mintAddress: asPubkeyString(obj.mintAddress, "mintAddress"),
    recipient: typeof obj.recipient === "string" ? obj.recipient : undefined,
    relayer: typeof obj.relayer === "string" ? obj.relayer : undefined,
    rpcUrl: typeof obj.rpcUrl === "string" ? obj.rpcUrl : undefined,
  };
}

function asObject(value: unknown, label: string): RawNovaRequest {
  if (!isPlainObject(value)) {
    throw new Error(`Invalid ${label}: expected object`);
  }
  return value;
}

function asPubkeyString(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`Invalid ${label}: expected pubkey string`);
  }
  return new PublicKey(value).toBase58();
}

function asBytes(value: unknown, label: string): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) {
    if (
      !value.every(
        (item) =>
          typeof item === "number" &&
          Number.isInteger(item) &&
          item >= 0 &&
          item <= 255,
      )
    ) {
      throw new Error(`Invalid ${label}: expected byte array`);
    }
    return Uint8Array.from(value);
  }
  throw new Error(`Invalid ${label}: expected byte array`);
}

function asBigInt(value: unknown, label: string): bigint {
  if (typeof value !== "string") {
    throw new Error(`Invalid ${label}: expected integer string`);
  }
  try {
    return BigInt(value);
  } catch {
    throw new Error(`Invalid ${label}: expected integer string`);
  }
}

function isPlainObject(value: unknown): value is RawNovaRequest {
  return (
    !!value &&
    typeof value === "object" &&
    !(value instanceof Uint8Array) &&
    !Array.isArray(value)
  );
}

export class RelayerHttpServer {
  private app: Express;
  private server: Server | null = null;
  private readonly host: string;
  private readonly port: number;
  private readonly tokenFeeds: Map<string, string>;

  constructor(
    private ctx: Context,
    config: RelayerServerConfig,
  ) {
    this.port = config.port;
    this.host = config.host || "0.0.0.0";
    this.tokenFeeds = new Map(
      Object.entries(config.tokenFeeds).map(([mint, feedId]) => [
        new PublicKey(mint).toBase58(),
        feedId,
      ]),
    );
    this.app = createExpressApp(logger);
    this.setupRoutes();
  }

  private setupRoutes(): void {
    this.app.get("/health", this.handleHealth.bind(this));

    this.app.post("/api/relay/withdraw", this.handleWithdraw.bind(this));
    this.app.post(
      "/api/relay/nova/withdraw",
      this.handleNovaWithdraw.bind(this),
    );

    installExpressFallbacks(this.app, logger);
  }

  private async handleHealth(req: Request, res: Response): Promise<void> {
    res.json({
      status: "ok",
      version: CLIENT_VERSION,
      timestamp: Date.now(),
      relayer: this.ctx.publicKey.toBase58(),
    });
  }

  private async handleWithdraw(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as WithdrawRequestBody;
      const validationError = this.validateWithdrawRequest(body);
      if (validationError) {
        res.status(400).json({
          success: false,
          error: validationError,
        } as WithdrawResponse);
        return;
      }

      const requestCtx = body.rpcUrl
        ? this.ctx.withRpcUrl(body.rpcUrl)
        : this.ctx;

      const feeError = await this.validateRelayerFee(
        BigInt(body.amount),
        BigInt(body.fee),
        NATIVE_SOL_MINT_ADDRESS,
        9,
      );
      if (feeError) {
        res.status(400).json({ success: false, error: feeError });
        return;
      }

      const feedId = this.feedIdForMint(NATIVE_SOL_MINT_ADDRESS);
      await updateQuote(requestCtx, NATIVE_SOL_MINT_ADDRESS, feedId);
      const switchboardQuote = await this.getSwitchboardQuote(
        requestCtx,
        feedId,
      );

      const ixs = await withdrawIx(
        requestCtx,
        new Uint8Array(body.proof),
        new Uint8Array(body.root),
        new Uint8Array(body.nullifierHash),
        body.recipient,
        requestCtx.publicKey.toBase58(),
        BigInt(body.fee),
        BigInt(body.treasury),
        switchboardQuote,
        BigInt(body.amount),
      );

      const signature = await signAndSend(requestCtx, ixs);
      logger.info({ signature }, "withdraw submitted");

      res.json({
        success: true,
        signature,
      } as WithdrawResponse);
    } catch (error: unknown) {
      this.sendWithdrawError(res, error, "Failed to withdraw");
    }
  }

  private async handleNovaWithdraw(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as NovaWithdrawRequestBody;
      const validationError = this.validateNovaWithdrawRequest(body);
      if (validationError) {
        res.status(400).json({
          success: false,
          error: validationError,
        } as WithdrawResponse);
        return;
      }

      const requestCtx = body.rpcUrl
        ? this.ctx.withRpcUrl(body.rpcUrl)
        : this.ctx;
      const novaTx = parseNovaWithdrawRequest(body);

      if (novaTx.extDataMinified.extAmount >= 0n) {
        res.status(400).json({
          success: false,
          error: "Invalid extAmount: Nova withdraw amount must be negative",
        });
        return;
      }
      const mint = new PublicKey(novaTx.mintAddress);
      const decimals =
        novaTx.mintAddress === NATIVE_SOL_MINT_ADDRESS
          ? 9
          : (await getMint(this.ctx.connection, mint)).decimals;
      const feeError = await this.validateRelayerFee(
        -novaTx.extDataMinified.extAmount,
        novaTx.extDataMinified.fee,
        novaTx.mintAddress,
        decimals,
      );
      if (feeError) {
        res.status(400).json({ success: false, error: feeError });
        return;
      }

      const feedId = this.feedIdForMint(novaTx.mintAddress);
      await updateQuote(requestCtx, novaTx.mintAddress, feedId);
      const switchboardQuote = await this.getSwitchboardQuote(
        requestCtx,
        feedId,
      );

      const ixGroups = await withdrawNovaIxGroups(
        requestCtx,
        novaTx,
        body.recipient,
        requestCtx.publicKey.toBase58(),
        switchboardQuote,
      );

      const signatures: string[] = [];
      const voidify = new VoidifyProgram(
        requestCtx.connection,
        requestCtx.programId,
      );
      const pendingWithdraw = voidify.novaPendingWithdraw(
        novaTx.proof.inputNullifier,
      );
      const pendingAccount = await requestCtx.connection.getAccountInfo(
        pendingWithdraw,
        "confirmed",
      );

      for (const [index, group] of ixGroups.entries()) {
        let ixs = group;
        if (index === 0 && pendingAccount !== null) {
          const closeIxs = await closeNovaWithdrawIx(requestCtx, novaTx);
          ixs = [group[0], ...closeIxs, ...group.slice(1)];
          logger.warn(
            { pendingWithdraw: pendingWithdraw.toBase58() },
            "pending nova withdraw exists; prepending close before prepare",
          );
        }

        signatures.push(
          await signAndSend(requestCtx, ixs, {
            confirmationCommitment: "confirmed",
          }),
        );
      }
      const signature = signatures[signatures.length - 1];
      logger.info({ signature, signatures }, "nova withdraw submitted");

      res.json({
        success: true,
        signature,
        signatures,
      } as WithdrawResponse);
    } catch (error: unknown) {
      this.sendWithdrawError(res, error, "Failed to nova withdraw");
    }
  }

  private sendWithdrawError(
    res: Response,
    error: unknown,
    logMessage: string,
  ): void {
    const error_msg = error instanceof Error ? error.message : String(error);
    const error_details = relayerErrorDetails(error);
    logger.error({ err: error, error_msg, error_details }, logMessage);

    if (isRelayerInsufficientSolError(error)) {
      res.status(503).json({
        success: false,
        code: RELAYER_INSUFFICIENT_SOL_ERROR_CODE,
        error: RELAYER_INSUFFICIENT_SOL_ERROR_MESSAGE,
      } as WithdrawResponse);
      return;
    }

    res.status(500).json({
      success: false,
      error: error_msg,
    } as WithdrawResponse);
  }

  private validateWithdrawRequest(body: WithdrawRequestBody): string | null {
    if (
      !body.proof ||
      !Array.isArray(body.proof) ||
      body.proof.length !== 256
    ) {
      return "Invalid proof: must be an array of 256 bytes";
    }

    if (!body.root || !Array.isArray(body.root) || body.root.length !== 32) {
      return "Invalid root: must be an array of 32 bytes";
    }

    if (
      !body.nullifierHash ||
      !Array.isArray(body.nullifierHash) ||
      body.nullifierHash.length !== 32
    ) {
      return "Invalid nullifierHash: must be an array of 32 bytes";
    }

    if (!body.recipient || typeof body.recipient !== "string") {
      return "Invalid recipient: must be a string";
    }

    if (body.rpcUrl !== undefined) {
      if (typeof body.rpcUrl !== "string") {
        return "Invalid rpcUrl: must be a string";
      }
      if (body.rpcUrl.length > 2048) {
        return "Invalid rpcUrl: too long";
      }
      try {
        const parsed = new URL(body.rpcUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return "Invalid rpcUrl: must use http or https";
        }
      } catch {
        return "Invalid rpcUrl: not a valid URL";
      }
    }

    for (const field of ["fee", "treasury", "amount"] as const) {
      const value = body[field];
      if (value === undefined || value === null) {
        return `Missing ${field}`;
      }
      try {
        if (BigInt(value) < 0n) {
          return `Invalid ${field}: must be non-negative`;
        }
      } catch {
        return `Invalid ${field}: not a valid integer`;
      }
    }

    return null;
  }

  private validateNovaWithdrawRequest(
    body: NovaWithdrawRequestBody,
  ): string | null {
    if (!body || typeof body !== "object") {
      return "Invalid request body";
    }
    if (!body.recipient || typeof body.recipient !== "string") {
      return "Invalid recipient: must be a string";
    }
    if (body.rpcUrl !== undefined) {
      if (typeof body.rpcUrl !== "string") {
        return "Invalid rpcUrl: must be a string";
      }
      if (body.rpcUrl.length > 2048) {
        return "Invalid rpcUrl: too long";
      }
      try {
        const parsed = new URL(body.rpcUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return "Invalid rpcUrl: must use http or https";
        }
      } catch {
        return "Invalid rpcUrl: not a valid URL";
      }
    }
    try {
      parseNovaWithdrawRequest(body);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return null;
  }

  private feedIdForMint(mint: PublicKey | string): string {
    const mintAddress =
      mint instanceof PublicKey
        ? mint.toBase58()
        : new PublicKey(mint).toBase58();
    const feedId = this.tokenFeeds.get(mintAddress);
    if (!feedId) {
      throw new Error(
        `No Switchboard feedId configured for mint ${mintAddress}`,
      );
    }
    return feedId;
  }

  private async validateRelayerFee(
    amount: bigint,
    actualFee: bigint,
    mintAddress: string,
    decimals: number,
  ): Promise<string | null> {
    const voidify = new VoidifyProgram(this.ctx.connection, this.ctx.programId);
    const relayerConfig = await voidify.getRelayerByPubkey(this.ctx.publicKey);
    if (!relayerConfig) {
      throw new Error("Relayer config account was not found");
    }
    const expectedFee = await expectedRelayerFee(
      amount,
      relayerConfig.feeBps,
      mintAddress,
      decimals,
      this.ctx.tokenFeeds,
      { network: this.ctx.switchboardNetwork },
    );
    if (isRelayerFeeWithinTolerance(actualFee, expectedFee)) {
      return null;
    }
    return `Invalid fee: received ${actualFee.toString()}, expected ${expectedFee.toString()} with at most 5% deviation`;
  }

  private async getSwitchboardQuote(
    ctx: Context,
    feedId: string,
  ): Promise<PublicKey> {
    const sb = await import("@switchboard-xyz/on-demand");
    const queue = await sb.Queue.loadDefault(
      await sb.AnchorUtils.loadProgramFromConnection(ctx.connection),
    );
    const [quotePDA] = sb.OracleQuote.getCanonicalPubkey(queue.pubkey, [
      feedId,
    ]);
    return quotePDA;
  }

  public getAddress(): string {
    return `http://${this.host}:${this.port}`;
  }

  public async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = this.app.listen(this.port, this.host, (error?: Error) => {
        if (error) {
          reject(error);
        } else {
          logger.info({ address: this.getAddress() }, "HTTP server listening");
          resolve();
        }
      });
    });
  }

  public async stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.server) {
        this.server.close((error?: Error) => {
          if (error) {
            reject(error);
          } else {
            logger.info("HTTP server stopped");
            resolve();
          }
        });
      } else {
        resolve();
      }
    });
  }
}
