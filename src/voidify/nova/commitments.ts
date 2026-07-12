import { Context } from "@/context.js";
import { SubstreamCliClient } from "@/substream/client.js";
import type { ChainSyncOptions } from "@/substream/chain/index.js";
import type { NovaCommitmentRecord } from "@/substream/types.js";
import { base64ToBytes, bigIntToBytes } from "@/utils/bytes.js";
import { VoidifyProgram } from "../program.js";
import {
  decryptNovaOutput,
  NovaNote,
  resolveNovaTokenConfigFromChain,
  type NovaTokenInput,
} from "./note.js";

export interface NovaCommitmentsOptions extends ChainSyncOptions {
  token?: NovaTokenInput;
  offset?: number;
  limit?: number;
}

export interface NovaDecryptCommitmentOptions extends NovaCommitmentsOptions {
  passphrase?: string;
}

export interface NovaCommitmentSelector {
  commitment?: string;
  index?: number;
}

export interface NovaDecryptedCommitment {
  record: NovaCommitmentRecord;
  note: NovaNote;
}

export type NovaNoteStatus =
  | {
      status: "invalid";
      reason: string;
      note: NovaNote;
    }
  | {
      status: "used";
      reason: string;
      note: NovaNote;
      record: NovaCommitmentRecord;
      commitmentIndex: number;
      nullifier: string;
    }
  | {
      status: "available";
      note: NovaNote;
      record: NovaCommitmentRecord;
      commitmentIndex: number;
      nullifier: string;
    };

export async function listNovaCommitments(
  ctx: Context,
  options?: NovaCommitmentsOptions,
): Promise<NovaCommitmentRecord[]> {
  const { token, offset, limit, ...syncOptions } = options ?? {};
  const client = new SubstreamCliClient(ctx);
  await client.init();
  const nova = client.module("nova");
  if (token === undefined) {
    await nova.sync(undefined, syncOptions);
    return nova.commitments(undefined, { offset, limit });
  }
  const tokenConfig = await resolveNovaTokenConfigFromChain(ctx, token);
  await nova.sync(tokenConfig.mintAddress, syncOptions);
  return nova.commitments(tokenConfig.mintAddress, { offset, limit });
}

export async function getNovaCommitment(
  ctx: Context,
  selector: NovaCommitmentSelector,
  options?: NovaCommitmentsOptions,
): Promise<NovaCommitmentRecord | null> {
  validateNovaCommitmentSelector(selector);
  return findNovaCommitmentRecord(
    await listNovaCommitments(ctx, options),
    selector,
  );
}

export function findNovaCommitmentRecord(
  records: NovaCommitmentRecord[],
  selector: NovaCommitmentSelector,
): NovaCommitmentRecord | null {
  validateNovaCommitmentSelector(selector);
  return (
    records.find((item) => {
      if (
        selector.commitment !== undefined &&
        item.commitment !== selector.commitment
      ) {
        return false;
      }
      if (selector.index !== undefined && item.index !== selector.index) {
        return false;
      }
      return true;
    }) ?? null
  );
}

export function filterNovaCommitmentsByMint(
  records: NovaCommitmentRecord[],
  mintAddress: string,
): NovaCommitmentRecord[] {
  return records.filter((record) => record.mint === mintAddress);
}

export async function decryptNovaCommitmentRecord(
  ctx: Context,
  record: NovaCommitmentRecord,
  passphrase?: string,
): Promise<NovaDecryptedCommitment> {
  return {
    record,
    note: await decryptNovaOutput(
      ctx,
      base64ToBytes(record.encryptedOutput),
      passphrase,
    ),
  };
}

export async function decryptNovaCommitment(
  ctx: Context,
  selector: NovaCommitmentSelector,
  options?: NovaDecryptCommitmentOptions,
): Promise<NovaDecryptedCommitment | null> {
  const record = await getNovaCommitment(ctx, selector, options);
  if (!record) return null;
  return decryptNovaCommitmentRecord(ctx, record, options?.passphrase);
}

export async function verifyNovaNote(
  ctx: Context,
  noteOrString: NovaNote | string,
  options?: NovaCommitmentsOptions,
): Promise<NovaNoteStatus> {
  const note =
    typeof noteOrString === "string"
      ? await NovaNote.deserialize(noteOrString)
      : noteOrString;
  const record = findNovaCommitmentRecord(
    filterNovaCommitmentsByMint(
      await listNovaCommitments(ctx, {
        ...options,
        token: note.mintAddress,
      }),
      note.mintAddress,
    ),
    { commitment: note.commitment },
  );

  if (!record) {
    return {
      status: "invalid",
      note,
      reason:
        "Invalid Nova note: commitment not found in the pool. Verify the note is correct and the deposit transaction has been confirmed.",
    };
  }

  const commitmentIndex = record.leafIndex;
  const nullifier = await note.nullifier(commitmentIndex);
  const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
  const nullifierPda = voidify.novaNullifier(bigIntToBytes(BigInt(nullifier)));
  const nullifierAccount = await ctx.connection.getAccountInfo(nullifierPda);

  if (nullifierAccount !== null) {
    return {
      status: "used",
      note,
      record,
      commitmentIndex,
      nullifier,
      reason:
        "Nova note already used: this note has been withdrawn. Each Nova note can be used only once.",
    };
  }

  return {
    status: "available",
    note,
    record,
    commitmentIndex,
    nullifier,
  };
}

function validateNovaCommitmentSelector(
  selector: NovaCommitmentSelector,
): void {
  if (selector.commitment === undefined && selector.index === undefined) {
    throw new Error("Nova commitment selector requires commitment or index.");
  }
  if (
    selector.index !== undefined &&
    (!Number.isInteger(selector.index) || selector.index < 0)
  ) {
    throw new Error(`Invalid Nova commitment index: ${selector.index}`);
  }
}
