import { PublicKey } from "@solana/web3.js";
import { Context } from "@/context.js";
import { bigIntToBytes } from "@/utils/bytes.js";
import { proofToBytes } from "@/utils/proof.js";
import type { ChainSyncOptions } from "@/substream/chain/index.js";
import { SubstreamCliClient } from "@/substream/client.js";
import { VoidifyProgram } from "../program.js";
import { Note } from "./note.js";
import { generateClassicProof } from "./prover.js";
import { expectedRelayerFee } from "../relayer/network-fee.js";
import { selectRelayer } from "../relayer/select.js";
import { submitRelayerRequest } from "../relayer/http.js";
import { NATIVE_SOL_MINT_ADDRESS } from "../nova/note.js";

export interface WithdrawArtifact {
  withdrawData: string;
  relayerUrl: string;
}

export interface WithdrawSyncOptions {
  depositSync?: ChainSyncOptions;
  relayerSync?: ChainSyncOptions;
}

export async function prepareWithdraw(
  ctx: Context,
  note_str: string,
  recipient?: string,
  relayerName?: string,
  options?: WithdrawSyncOptions,
  sendRpc = false,
): Promise<WithdrawArtifact> {
  const note = await Note.deserialize(note_str);

  const recipientPubkey = recipient ? new PublicKey(recipient) : ctx.publicKey;
  const recipientAddress = recipientPubkey.toBase58();

  const voidifyProgram = new VoidifyProgram(ctx.connection, ctx.programId);

  const nullifierBytes = bigIntToBytes(BigInt(note.nullifierHash));
  const nullifierPda = voidifyProgram.nullifier(nullifierBytes);
  const nullifierAccount = await ctx.connection.getAccountInfo(nullifierPda);
  if (nullifierAccount !== null) {
    throw new Error(
      "Note already used: this note has been withdrawn. Each deposit note can be used only once.",
    );
  }

  const client = new SubstreamCliClient(ctx);
  await client.init();

  const depositModule = client.module("deposit");
  await depositModule.sync(note.amountRaw, options?.depositSync);
  const deposits = await depositModule.list(note.amountRaw);
  const commitments = [...deposits]
    .sort((a, b) => a.index - b.index)
    .map((d) => d.commitment);

  if (commitments.length === 0) {
    throw new Error("Failed to get commitments.");
  }

  if (!commitments.includes(note.commitment)) {
    throw new Error(
      "Invalid note: deposit not found in the pool. Verify the note is correct and the deposit transaction has been confirmed.",
    );
  }

  const relayerModule = client.module("relayer");
  await relayerModule.sync(options?.relayerSync);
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
  const treasuryConfig =
    await voidifyProgram.program.account.treasuryConfig.fetch(
      voidifyProgram.treasuryConfig(),
    );
  const fee = await expectedRelayerFee(
    note.amountRaw,
    relayerInfo.feeBps,
    NATIVE_SOL_MINT_ADDRESS,
    9,
    ctx.tokenFeeds,
    { network: ctx.switchboardNetwork },
  );
  const treasury =
    (note.amountRaw * BigInt(treasuryConfig.treasuryBps)) / BigInt(10000);
  if (fee + treasury >= note.amountRaw) {
    throw new Error(
      `Insufficient classic withdraw amount: requested ${note.amountRaw.toString()}, but fee ${fee.toString()} plus treasury ${treasury.toString()} leaves no recipient amount.`,
    );
  }

  const { root, proof } = await generateClassicProof(
    note.nullifier,
    note.secret,
    note.amountRaw.toString(),
    note.commitment,
    note.nullifierHash,
    recipientPubkey,
    relayerPubkey,
    fee,
    treasury,
    commitments,
    ctx.wasmPath,
    ctx.zkeyPath,
  );

  const withdrawData = JSON.stringify({
    proof: await proofToBytes(proof),
    root: Array.from(bigIntToBytes(BigInt(root))),
    nullifierHash: Array.from(bigIntToBytes(BigInt(note.nullifierHash))),
    recipient: recipientAddress,
    amount: note.amountRaw.toString(),
    fee: fee.toString(),
    treasury: treasury.toString(),
    ...(sendRpc ? { rpcUrl: ctx.rpcUrl } : {}),
  });

  return { withdrawData, relayerUrl: relayerInfo.url };
}

export async function submitWithdrawToRelayer(
  artifact: WithdrawArtifact,
): Promise<string> {
  const result = await submitRelayerRequest({
    url: `${artifact.relayerUrl.replace(/\/$/, "")}/api/relay/withdraw`,
    body: artifact.withdrawData,
    failurePrefix: "Failed to send withdraw data",
  });
  return result.signature;
}

export async function withdraw(
  ctx: Context,
  note_str: string,
  recipient?: string,
  relayerName?: string,
  options?: WithdrawSyncOptions,
  sendRpc = false,
): Promise<string> {
  const artifact = await prepareWithdraw(
    ctx,
    note_str,
    recipient,
    relayerName,
    options,
    sendRpc,
  );
  return submitWithdrawToRelayer(artifact);
}
