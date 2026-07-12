import {
  ComputeBudgetProgram,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { toBN } from "@/utils/amount.js";
import type { NovaTransactionData } from "./types.js";

const NOVA_COMPUTE_UNIT_LIMIT = 1_000_000;

export function novaComputeBudgetIx(): TransactionInstruction {
  return ComputeBudgetProgram.setComputeUnitLimit({
    units: NOVA_COMPUTE_UNIT_LIMIT,
  });
}

function bytes32(value: Uint8Array, label: string): number[] {
  if (value.length !== 32) {
    throw new Error(`Invalid ${label}: expected 32 bytes, got ${value.length}`);
  }
  return Array.from(value);
}

function proofBytes(value: Uint8Array): number[] {
  if (value.length !== 256) {
    throw new Error(`Invalid proof: expected 256 bytes, got ${value.length}`);
  }
  return Array.from(value);
}

function novaProofArgs(tx: NovaTransactionData) {
  const proof = tx.proof;
  return {
    inputNullifier: bytes32(proof.inputNullifier, "inputNullifier"),
    proof: proofBytes(proof.proof),
    root: bytes32(proof.root, "root"),
    publicAmount: bytes32(proof.publicAmount, "publicAmount"),
    extDataHash: bytes32(proof.extDataHash, "extDataHash"),
    outputCommitment: bytes32(proof.outputCommitment, "outputCommitment"),
  } as const;
}

function novaDepositExtData(tx: NovaTransactionData) {
  return {
    extAmount: toBN(tx.extDataMinified.extAmount),
    encryptedOutput: Buffer.from(tx.encryptedOutput),
    mintAddress: new PublicKey(tx.mintAddress),
  } as const;
}

export function novaDepositArgs(tx: NovaTransactionData) {
  const proof = novaProofArgs(tx);
  return [
    proof.inputNullifier,
    novaDepositExtData(tx),
    proof.extDataHash,
    proof.proof,
    proof.root,
    proof.publicAmount,
    proof.outputCommitment,
  ] as const;
}

export function novaWithdrawArgs(tx: NovaTransactionData) {
  const proof = novaProofArgs(tx);
  return [
    proof.inputNullifier,
    {
      recipient: new PublicKey(tx.recipient ?? PublicKey.default),
      relayer: new PublicKey(tx.relayer ?? PublicKey.default),
      extAmount: toBN(tx.extDataMinified.extAmount),
      encryptedOutput: Buffer.from(tx.encryptedOutput),
      fee: toBN(tx.extDataMinified.fee),
      treasury: toBN(tx.extDataMinified.treasury),
      mintAddress: new PublicKey(tx.mintAddress),
    },
    proof.extDataHash,
    proof.proof,
    proof.root,
    proof.publicAmount,
    proof.outputCommitment,
  ] as const;
}
