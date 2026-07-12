import { PublicKey } from "@solana/web3.js";
import {
  encodeI64LE,
  encodeU64LE,
  encodeVecU8,
  sha256Bytes,
} from "@/utils/bytes.js";
import { BN254_FIELD_SIZE, bytesToBigIntLE } from "@/utils/field.js";

export interface NovaDepositExtDataHashInput {
  extAmount: bigint;
  encryptedOutput: Uint8Array;
  mintAddress: PublicKey | string;
}

export interface NovaWithdrawExtDataHashInput extends NovaDepositExtDataHashInput {
  recipient: PublicKey;
  relayer: PublicKey;
  fee: bigint;
  treasury: bigint;
}

export async function calculateNovaDepositExtDataHashField(
  extData: NovaDepositExtDataHashInput,
): Promise<bigint> {
  return hashToField([
    encodeI64LE(extData.extAmount),
    encodeVecU8(extData.encryptedOutput),
    mintBytes(extData.mintAddress),
  ]);
}

export async function calculateNovaWithdrawExtDataHashField(
  extData: NovaWithdrawExtDataHashInput,
): Promise<bigint> {
  return hashToField([
    Buffer.from(extData.recipient.toBytes()),
    Buffer.from(extData.relayer.toBytes()),
    encodeI64LE(extData.extAmount),
    encodeVecU8(extData.encryptedOutput),
    encodeU64LE(extData.fee),
    encodeU64LE(extData.treasury),
    mintBytes(extData.mintAddress),
  ]);
}

function mintBytes(mintAddress: PublicKey | string): Buffer {
  const mint =
    mintAddress instanceof PublicKey ? mintAddress : new PublicKey(mintAddress);
  return Buffer.from(mint.toBytes());
}

async function hashToField(chunks: Uint8Array[]): Promise<bigint> {
  const hash = await sha256Bytes(Buffer.concat(chunks));
  return bytesToBigIntLE(hash) % BN254_FIELD_SIZE;
}
