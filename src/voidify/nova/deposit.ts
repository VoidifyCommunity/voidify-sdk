import type { TransactionInstruction } from "@solana/web3.js";
import { Context } from "@/context.js";
import { SubstreamCliClient } from "@/substream/client.js";
import type { ChainSyncOptions } from "@/substream/chain/index.js";
import type { NovaDepositRecord } from "@/substream/types.js";
import { signAndSend } from "@/utils/tx.js";
import type { NovaTransactionData } from "./types.js";
import {
  buildNovaCircuitInput,
  buildNovaTransactionDataFromProof,
  generateNovaProof,
  makeNovaEncryptedOutput,
} from "./prover.js";
import {
  deriveNovaEncryptionIdentity,
  NovaNote,
  parseNovaAmount,
  resolveNovaTokenConfigFromChain,
  type NovaTokenInput,
} from "./note.js";
import { findNovaLatestNoteInRecords } from "./latest-note.js";
import { calculateNovaDepositExtDataHashField } from "./internal/ext-data.js";
import { buildDepositNovaInstructions } from "./internal/instructions.js";

export interface NovaDepositResult {
  signature: string;
  note: string;
  commitment: string;
}

export interface NovaDepositListOptions extends ChainSyncOptions {
  token?: NovaTokenInput;
  offset?: number;
  limit?: number;
}

export async function depositNovaIx(
  ctx: Context,
  tx: NovaTransactionData,
): Promise<TransactionInstruction[]> {
  return buildDepositNovaInstructions(ctx, tx);
}

export async function deposit(
  ctx: Context,
  amount: string,
  token: NovaTokenInput = "SOL",
  passphrase?: string,
): Promise<NovaDepositResult> {
  const identity = await deriveNovaEncryptionIdentity(ctx, passphrase);
  const tokenConfig = await resolveNovaTokenConfigFromChain(ctx, token);
  const depositAmountRaw = parseNovaAmount(amount, tokenConfig);

  const client = new SubstreamCliClient(ctx);
  await client.init();
  const nova = client.module("nova");
  await nova.sync(tokenConfig.mintAddress);
  const records = (await nova.commitments(tokenConfig.mintAddress)).sort(
    (a, b) => a.leafIndex - b.leafIndex,
  );
  const commitments = records.map((item) => item.commitment);

  const latest = await findNovaLatestNoteInRecords(
    ctx,
    records,
    {
      token: tokenConfig.token,
      identity,
      cache: client.cacheStore,
    },
  );
  const inputNote = latest?.note ?? (await NovaNote.empty(tokenConfig));
  const outputNote = await NovaNote.generateRaw(
    inputNote.amountRaw + depositAmountRaw,
    tokenConfig,
    identity.utxoPrivateKey,
  );

  const encryptedOutput = await makeNovaEncryptedOutput(
    ctx,
    outputNote,
    identity,
  );
  const extData = {
    extAmount: depositAmountRaw,
    fee: 0n,
    treasury: 0n,
    encryptedOutput,
    mintAddress: outputNote.mintAddress,
  };
  const extDataHash = await calculateNovaDepositExtDataHashField(extData);
  const input = await buildNovaCircuitInput({
    inputNote,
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
    inputNote,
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
    recipient: ctx.publicKey.toBase58(),
  });
  const signature = await signAndSend(ctx, await depositNovaIx(ctx, tx));

  return {
    signature,
    note: outputNote.serialize(),
    commitment: outputNote.commitment,
  };
}

export async function listNovaDeposits(
  ctx: Context,
  options?: NovaDepositListOptions,
): Promise<NovaDepositRecord[]> {
  const { token, offset, limit, ...syncOptions } = options ?? {};
  const client = new SubstreamCliClient(ctx);
  await client.init();

  const nova = client.module("nova");
  if (token === undefined) {
    await nova.sync(undefined, syncOptions);
    return nova.deposits(undefined, { offset, limit });
  }

  const tokenConfig = await resolveNovaTokenConfigFromChain(ctx, token);
  await nova.sync(tokenConfig.mintAddress, syncOptions);
  return nova.deposits(tokenConfig.mintAddress, { offset, limit });
}
