import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { Context } from "@/context.js";
import { VoidifyProgram } from "../program.js";
import { SubstreamCliClient } from "@/substream/client.js";
import type { ChainSyncOptions } from "@/substream/chain/index.js";
import type { NovaWithdrawalRecord } from "@/substream/types.js";
import type {
  NovaTransactionData,
  NovaWithdrawArtifact,
  NovaWithdrawSubmitResult,
} from "./types.js";
import {
  deriveNovaEncryptionIdentity,
  NovaNote,
  parseNovaAmount,
  resolveNovaTokenConfigFromChain,
  type NovaTokenInput,
} from "./note.js";
import {
  buildNovaCircuitInput,
  buildNovaTransactionDataFromProof,
  generateNovaProof,
  makeNovaEncryptedOutput,
} from "./prover.js";
import { findNovaLatestNoteInRecords } from "./latest-note.js";
import { expectedRelayerFee } from "../relayer/network-fee.js";
import { selectRelayer } from "../relayer/select.js";
import {
  ensureNovaRecipientTokenAccount,
  fetchNovaDirectWithdrawBps,
  fetchNovaTreasuryBps,
} from "./internal/accounts.js";
import { calculateNovaWithdrawExtDataHashField } from "./internal/ext-data.js";
import {
  buildCloseNovaWithdrawInstructions,
  buildCloseDirectNovaWithdrawInstructions,
  buildDirectWithdrawNovaInstructionGroups,
  buildDirectWithdrawNovaInstructions,
  buildWithdrawNovaInstructionGroups,
} from "./internal/instructions.js";
import { signAllAndSendSequentially } from "@/utils/tx.js";
import {
  serializeNovaWithdrawData,
  submitNovaWithdrawRequest,
} from "./internal/wire.js";

export interface NovaWithdrawSyncOptions extends ChainSyncOptions {
  relayerSync?: ChainSyncOptions;
}

export interface NovaWithdrawalListOptions extends ChainSyncOptions {
  token?: NovaTokenInput;
  offset?: number;
  limit?: number;
}

export async function withdrawNovaIx(
  ctx: Context,
  tx: NovaTransactionData,
  recipient: string,
  relayer: string,
  switchboardQuote: PublicKey,
): Promise<TransactionInstruction[]> {
  const groups = await withdrawNovaIxGroups(
    ctx,
    tx,
    recipient,
    relayer,
    switchboardQuote,
  );
  return groups.flatMap((group, index) =>
    index === 0 ? group : group.slice(1),
  );
}

export async function withdrawNovaIxGroups(
  ctx: Context,
  tx: NovaTransactionData,
  recipient: string,
  relayer: string,
  switchboardQuote: PublicKey,
): Promise<TransactionInstruction[][]> {
  return buildWithdrawNovaInstructionGroups(
    ctx,
    tx,
    recipient,
    relayer,
    switchboardQuote,
  );
}

export async function closeNovaWithdrawIx(
  ctx: Context,
  tx: NovaTransactionData,
): Promise<TransactionInstruction[]> {
  return buildCloseNovaWithdrawInstructions(ctx, tx);
}

export async function directWithdrawNovaIx(
  ctx: Context,
  tx: NovaTransactionData,
  recipient: string,
): Promise<TransactionInstruction[]> {
  return buildDirectWithdrawNovaInstructions(ctx, tx, recipient);
}

export async function directWithdrawNovaIxGroups(
  ctx: Context,
  tx: NovaTransactionData,
  recipient: string,
): Promise<TransactionInstruction[][]> {
  return buildDirectWithdrawNovaInstructionGroups(ctx, tx, recipient);
}

export async function closeDirectNovaWithdrawIx(
  ctx: Context,
  tx: NovaTransactionData,
): Promise<TransactionInstruction[]> {
  return buildCloseDirectNovaWithdrawInstructions(ctx, tx);
}

export async function directWithdraw(
  ctx: Context,
  amount: string,
  recipient?: string,
  options?: ChainSyncOptions,
  token: NovaTokenInput = "SOL",
  passphrase?: string,
): Promise<string> {
  const tokenConfig = await resolveNovaTokenConfigFromChain(ctx, token);
  const amountRaw = parseNovaAmount(amount, tokenConfig);
  if (amountRaw <= 0n) {
    throw new Error("Nova direct withdraw amount must be greater than zero.");
  }
  const recipientPubkey = recipient ? new PublicKey(recipient) : ctx.publicKey;
  const client = new SubstreamCliClient(ctx);
  await client.init();
  const nova = client.module("nova");
  await nova.sync(tokenConfig.mintAddress, options);
  const records = (await nova.commitments(tokenConfig.mintAddress)).sort(
    (a, b) => a.leafIndex - b.leafIndex,
  );
  const commitments = records.map((item) => item.commitment);
  const identity = await deriveNovaEncryptionIdentity(ctx, passphrase);
  const latest = await findNovaLatestNoteInRecords(
    ctx,
    records,
    {
      token: tokenConfig.token,
      identity,
      cache: client.cacheStore,
    },
  );
  if (!latest) {
    throw new Error("No Nova note found for this account.");
  }
  const note = latest.note;
  if (amountRaw > note.amountRaw) {
    throw new Error(
      `Insufficient Nova balance: requested ${amountRaw.toString()}, available ${note.amountRaw.toString()}.`,
    );
  }

  const treasuryBps = await fetchNovaDirectWithdrawBps(ctx);
  const treasury = (amountRaw * BigInt(treasuryBps)) / 10000n;
  if (treasury >= amountRaw) {
    throw new Error(
      `Insufficient Nova direct withdraw amount: requested ${amountRaw.toString()}, but treasury ${treasury.toString()} leaves no recipient amount.`,
    );
  }
  const outputNote = await NovaNote.generateRaw(
    note.amountRaw - amountRaw,
    tokenConfig,
    note.keypair.privateKey,
  );
  const encryptedOutput = await makeNovaEncryptedOutput(
    ctx,
    outputNote,
    identity,
  );
  const extData = {
    recipient: recipientPubkey,
    relayer: ctx.publicKey,
    extAmount: -amountRaw,
    fee: 0n,
    treasury,
    encryptedOutput,
    mintAddress: note.mintAddress,
  };
  const extDataHash = await calculateNovaWithdrawExtDataHashField(extData);
  const input = await buildNovaCircuitInput({
    inputNote: note,
    outputNote,
    commitments,
    extData: {
      extAmount: extData.extAmount,
      extDataHash,
      mintAddress: extData.mintAddress,
    },
  });
  const { proof } = await generateNovaProof(
    input,
    ctx.novaWasmPath,
    ctx.novaZkeyPath,
  );
  const tx = await buildNovaTransactionDataFromProof({
    inputNote: note,
    outputNote,
    commitments,
    extData: {
      ...extData,
      extDataHash,
    },
    proof,
    recipient: recipientPubkey.toBase58(),
    relayer: ctx.publicKey.toBase58(),
  });

  const groups = await directWithdrawNovaIxGroups(
    ctx,
    tx,
    recipientPubkey.toBase58(),
  );
  const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
  const pendingDirectWithdraw = voidify.novaPendingDirectWithdraw(
    tx.proof.inputNullifier,
  );
  if (
    (await ctx.connection.getAccountInfo(pendingDirectWithdraw, "confirmed")) !==
    null
  ) {
    const closeIxs = await closeDirectNovaWithdrawIx(ctx, tx);
    groups[0] = [groups[0][0], ...closeIxs, ...groups[0].slice(1)];
  }
  const signatures = await signAllAndSendSequentially(ctx, groups, [
    { confirmationCommitment: "confirmed" },
    { confirmationCommitment: "confirmed" },
  ]);
  return signatures.at(-1) ?? "";
}

export async function prepareNovaWithdraw(
  ctx: Context,
  amount: string,
  recipient?: string,
  relayerName?: string,
  options?: NovaWithdrawSyncOptions,
  sendRpc = false,
  token: NovaTokenInput = "SOL",
  passphrase?: string,
): Promise<NovaWithdrawArtifact> {
  const tokenConfig = await resolveNovaTokenConfigFromChain(ctx, token);
  const amountRaw = parseNovaAmount(amount, tokenConfig);
  if (amountRaw <= 0n) {
    throw new Error("Nova withdraw amount must be greater than zero.");
  }
  const recipientOwner = recipient ? new PublicKey(recipient) : ctx.publicKey;
  const mint = new PublicKey(tokenConfig.mintAddress);
  const recipientPubkey = recipientOwner;
  const recipientAddress = recipientPubkey.toBase58();
  await ensureNovaRecipientTokenAccount(ctx, mint, recipientOwner);

  const client = new SubstreamCliClient(ctx);
  await client.init();
  const { relayerSync, ...novaSyncOptions } = options ?? {};

  const nova = client.module("nova");
  await nova.sync(tokenConfig.mintAddress, novaSyncOptions);
  const records = (await nova.commitments(tokenConfig.mintAddress)).sort(
    (a, b) => a.leafIndex - b.leafIndex,
  );
  const commitments = records.map((item) => item.commitment);
  const identity = await deriveNovaEncryptionIdentity(ctx, passphrase);
  const latest = await findNovaLatestNoteInRecords(
    ctx,
    records,
    {
      token: tokenConfig.token,
      identity,
      cache: client.cacheStore,
    },
  );
  if (!latest) {
    throw new Error("No Nova note found for this account.");
  }
  const note = latest.note;

  const relayerModule = client.module("relayer");
  await relayerModule.sync(relayerSync);
  const relayers = await relayerModule.list();
  const relayerInfo = await selectRelayer(relayers, {
    name: relayerName,
    versionRange: ctx.relayerVersionRange,
  });
  if (!relayerInfo) {
    throw new Error(
      relayerName
        ? `Failed to get relayer info for name: ${relayerName}`
        : "Failed to get relayer info",
    );
  }
  const relayerPubkey = new PublicKey(relayerInfo.relayerPubkey);
  const treasuryBps = await fetchNovaTreasuryBps(ctx);
  const fee = await expectedRelayerFee(
    amountRaw,
    relayerInfo.feeBps,
    tokenConfig.mintAddress,
    tokenConfig.decimals,
    ctx.tokenFeeds,
    { network: ctx.switchboardNetwork },
  );
  const treasury = (amountRaw * BigInt(treasuryBps)) / 10000n;
  const fees = fee + treasury;
  if (fees >= amountRaw) {
    throw new Error(
      `Insufficient Nova withdraw amount: requested ${amountRaw.toString()}, but fee ${fee.toString()} plus treasury ${treasury.toString()} leaves no recipient amount.`,
    );
  }
  if (amountRaw > note.amountRaw) {
    throw new Error(
      `Insufficient Nova balance: requested ${amountRaw.toString()}, available ${note.amountRaw.toString()}.`,
    );
  }

  const outputNote = await NovaNote.generateRaw(
    note.amountRaw - amountRaw,
    tokenConfig,
    note.keypair.privateKey,
  );
  const encryptedOutput = await makeNovaEncryptedOutput(
    ctx,
    outputNote,
    identity,
  );
  const extData = {
    recipient: recipientPubkey,
    relayer: relayerPubkey,
    extAmount: -amountRaw,
    fee,
    treasury,
    encryptedOutput,
    mintAddress: note.mintAddress,
  };
  const extDataHash = await calculateNovaWithdrawExtDataHashField(extData);
  const input = await buildNovaCircuitInput({
    inputNote: note,
    outputNote,
    commitments,
    extData: {
      extAmount: extData.extAmount,
      extDataHash,
      mintAddress: extData.mintAddress,
    },
  });
  const { proof } = await generateNovaProof(
    input,
    ctx.novaWasmPath,
    ctx.novaZkeyPath,
  );
  const tx = await buildNovaTransactionDataFromProof({
    inputNote: note,
    outputNote,
    commitments,
    extData: {
      extAmount: extData.extAmount,
      extDataHash,
      fee: extData.fee,
      treasury: extData.treasury,
      encryptedOutput: extData.encryptedOutput,
      mintAddress: extData.mintAddress,
    },
    proof,
    recipient: recipientAddress,
    relayer: relayerPubkey.toBase58(),
    ...(sendRpc ? { rpcUrl: ctx.rpcUrl } : {}),
  });

  return {
    withdrawData: serializeNovaWithdrawData(tx),
    relayerUrl: relayerInfo.url,
  };
}

export async function submitNovaWithdrawToRelayer(
  artifact: NovaWithdrawArtifact,
): Promise<NovaWithdrawSubmitResult> {
  return submitNovaWithdrawRequest(artifact);
}

export async function withdraw(
  ctx: Context,
  amount: string,
  recipient?: string,
  relayerName?: string,
  options?: NovaWithdrawSyncOptions,
  sendRpc = false,
  token: NovaTokenInput = "SOL",
  passphrase?: string,
): Promise<NovaWithdrawSubmitResult> {
  const artifact = await prepareNovaWithdraw(
    ctx,
    amount,
    recipient,
    relayerName,
    options,
    sendRpc,
    token,
    passphrase,
  );
  return submitNovaWithdrawToRelayer(artifact);
}

export async function listNovaWithdrawals(
  ctx: Context,
  options?: NovaWithdrawalListOptions,
): Promise<NovaWithdrawalRecord[]> {
  const { token, offset, limit, ...syncOptions } = options ?? {};
  const client = new SubstreamCliClient(ctx);
  await client.init();

  const relayerModule = client.module("relayer");
  await relayerModule.sync(syncOptions);
  if (token === undefined) {
    return relayerModule.novaWithdrawals({ offset, limit });
  }

  const tokenConfig = await resolveNovaTokenConfigFromChain(ctx, token);
  return relayerModule.novaWithdrawals({
    mintAddress: tokenConfig.mintAddress,
    offset,
    limit,
  });
}
