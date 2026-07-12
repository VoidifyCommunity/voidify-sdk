import { PublicKey } from "@solana/web3.js";
import type { NovaTransactionData } from "./types.js";
import {
  NovaNote,
  encryptNovaOutput,
  encryptNovaOutputWithIdentity,
  type NovaEncryptionIdentity,
  mintAddressField,
  NATIVE_SOL_MINT_ADDRESS,
} from "./note.js";
import { Context } from "@/context.js";
import { BN254_FIELD_SIZE, fieldBytes, poseidonHash } from "@/utils/field.js";
import { cleanupSnarkjsCurve, proofToBytes } from "@/utils/proof.js";

export const NOVA_TREE_LEVELS = 26;

export interface NovaMerkleProof {
  root: string;
  pathElements: string[];
  pathIndex: number;
}

export interface NovaCircuitInput {
  root: string;
  publicAmount: string;
  extDataHash: string;
  mintAddress: string;
  inputNullifier: [string];
  inAmount: [string];
  inPrivateKey: [string];
  inBlinding: [string];
  inPathIndices: [number];
  inPathElements: [string[]];
  outputCommitment: [string];
  outAmount: [string];
  outBlinding: [string];
  outPubkey: [string];
}

export interface NovaProofArtifact {
  proof: unknown;
  publicSignals?: unknown;
}

export interface NovaExtDataInput {
  extAmount: bigint;
  extDataHash: bigint | string;
  mintAddress?: PublicKey | string;
}

export interface NovaTransactionExtDataInput extends NovaExtDataInput {
  fee: bigint;
  treasury: bigint;
  encryptedOutput: Uint8Array;
}

export interface BuildNovaCircuitInputArgs {
  inputNote: NovaNote;
  outputNote: NovaNote;
  commitments: string[];
  extData: NovaExtDataInput;
}

export interface BuildNovaTransactionDataArgs {
  inputNote: NovaNote;
  outputNote: NovaNote;
  commitments: string[];
  extData: NovaTransactionExtDataInput;
  proof: unknown;
  recipient?: string;
  relayer?: string;
  rpcUrl?: string;
}

export async function buildNovaCircuitInput(
  args: BuildNovaCircuitInputArgs,
): Promise<NovaCircuitInput> {
  const tree = await NovaMerkleTree.create(args.commitments);
  let pathIndex: number;
  let inputProof: NovaMerkleProof;

  if (args.inputNote.amountRaw === 0n) {
    inputProof = tree.emptyProof();
    pathIndex = inputProof.pathIndex;
  } else {
    pathIndex = tree.indexOf(args.inputNote.commitment);
    if (pathIndex === -1) {
      throw new Error(
        `Nova input note commitment not found: ${args.inputNote.commitment}`,
      );
    }
    inputProof = tree.path(pathIndex);
  }

  const inputNullifier = await args.inputNote.nullifier(pathIndex);
  const extDataHash = BigInt(args.extData.extDataHash);
  const publicAmount = publicAmountField(args.extData.extAmount);
  const mintAddress = args.extData.mintAddress ?? NATIVE_SOL_MINT_ADDRESS;

  return {
    root: tree.root(),
    publicAmount: publicAmount.toString(),
    extDataHash: extDataHash.toString(),
    mintAddress: mintAddressField(mintAddress).toString(),
    inputNullifier: [inputNullifier],
    inAmount: [args.inputNote.amountRaw.toString()],
    inPrivateKey: [args.inputNote.keypair.privateKey.toString()],
    inBlinding: [args.inputNote.blinding.toString()],
    inPathIndices: [inputProof.pathIndex],
    inPathElements: [inputProof.pathElements],
    outputCommitment: [args.outputNote.commitment],
    outAmount: [args.outputNote.amountRaw.toString()],
    outBlinding: [args.outputNote.blinding.toString()],
    outPubkey: [args.outputNote.keypair.publicKey.toString()],
  };
}

export async function buildNovaTransactionDataFromProof(
  args: BuildNovaTransactionDataArgs,
): Promise<NovaTransactionData> {
  const input = await buildNovaCircuitInput(args);
  const proofBytes = await proofToBytes(args.proof);
  const mintAddress = new PublicKey(
    args.extData.mintAddress ?? NATIVE_SOL_MINT_ADDRESS,
  ).toBase58();

  return {
    proof: {
      inputNullifier: fieldBytes(input.inputNullifier[0]),
      proof: Uint8Array.from(proofBytes),
      root: fieldBytes(input.root),
      publicAmount: fieldBytes(input.publicAmount),
      extDataHash: fieldBytes(input.extDataHash),
      outputCommitment: fieldBytes(input.outputCommitment[0]),
    },
    extDataMinified: {
      extAmount: args.extData.extAmount,
      fee: args.extData.fee,
      treasury: args.extData.treasury,
    },
    encryptedOutput: args.extData.encryptedOutput,
    mintAddress,
    recipient: args.recipient,
    relayer: args.relayer,
    rpcUrl: args.rpcUrl,
  };
}

export async function generateNovaProof(
  input: NovaCircuitInput,
  wasmPath: string,
  zkeyPath: string,
): Promise<NovaProofArtifact> {
  let snarkjs: typeof import("snarkjs");
  try {
    snarkjs = await import("snarkjs");
  } catch (error) {
    throw new Error(
      "Failed to load snarkjs library. Please ensure it is installed.",
      { cause: error },
    );
  }

  try {
    const circuitSignals: import("snarkjs").CircuitSignals = { ...input };
    const { proof, publicSignals } = await snarkjs.groth16.fullProve(
      circuitSignals,
      wasmPath,
      zkeyPath,
    );
    return { proof, publicSignals };
  } catch (error) {
    throw new Error("Failed to generate Nova zero-knowledge proof.", {
      cause: error,
    });
  } finally {
    await cleanupSnarkjsCurve();
  }
}

export async function makeNovaEncryptedOutput(
  ctx: Context,
  outputNote: NovaNote,
  identity?: NovaEncryptionIdentity,
  passphrase?: string,
): Promise<Uint8Array> {
  if (identity) return encryptNovaOutputWithIdentity(identity, outputNote);
  return encryptNovaOutput(ctx, outputNote, passphrase);
}

export function publicAmountField(extAmount: bigint): bigint {
  if (extAmount >= 0n) return extAmount % BN254_FIELD_SIZE;
  return (
    (BN254_FIELD_SIZE - (-extAmount % BN254_FIELD_SIZE)) % BN254_FIELD_SIZE
  );
}

class NovaMerkleTree {
  private readonly zeros: string[];
  private readonly layers: string[][];
  private readonly leafCount: number;

  private constructor(zeros: string[], layers: string[][], leafCount: number) {
    this.zeros = zeros;
    this.layers = layers;
    this.leafCount = leafCount;
  }

  static async create(leaves: string[]): Promise<NovaMerkleTree> {
    const zeros = await novaZeroes();
    const layers: string[][] = [leaves.map(String)];

    for (let level = 1; level <= NOVA_TREE_LEVELS; level++) {
      const prev = layers[level - 1]!;
      const next: string[] = [];
      for (let i = 0; i < Math.max(1, Math.ceil(prev.length / 2)); i++) {
        const left = prev[i * 2] ?? zeros[level - 1]!;
        const right = prev[i * 2 + 1] ?? zeros[level - 1]!;
        next.push(
          (await poseidonHash([BigInt(left), BigInt(right)])).toString(),
        );
      }
      layers.push(next);
    }

    return new NovaMerkleTree(zeros, layers, leaves.length);
  }

  root(): string {
    if (this.leafCount === 0) {
      return this.zeros[NOVA_TREE_LEVELS - 1]!;
    }
    return this.layers[NOVA_TREE_LEVELS]?.[0] ?? this.zeros[NOVA_TREE_LEVELS]!;
  }

  indexOf(commitment: string): number {
    return this.layers[0]!.indexOf(commitment);
  }

  emptyProof(): NovaMerkleProof {
    return {
      root: this.root(),
      pathIndex: 0,
      pathElements: this.zeros.slice(0, NOVA_TREE_LEVELS),
    };
  }

  path(index: number): NovaMerkleProof {
    const pathElements: string[] = [];
    let currentIndex = index;
    for (let level = 0; level < NOVA_TREE_LEVELS; level++) {
      const siblingIndex =
        currentIndex % 2 === 0 ? currentIndex + 1 : currentIndex - 1;
      pathElements.push(
        this.layers[level]![siblingIndex] ?? this.zeros[level]!,
      );
      currentIndex = Math.floor(currentIndex / 2);
    }

    return { root: this.root(), pathIndex: index, pathElements };
  }
}

let zeroesPromise: Promise<string[]> | null = null;

async function novaZeroes(): Promise<string[]> {
  zeroesPromise ??= (async () => {
    const zeros = [
      "18354103466287688108780081494996851291024970544384847442536407193358076817417",
    ];
    for (let i = 1; i <= NOVA_TREE_LEVELS; i++) {
      zeros[i] = (
        await poseidonHash([zeros[i - 1]!, zeros[i - 1]!])
      ).toString();
    }
    return zeros;
  })();
  return zeroesPromise;
}
