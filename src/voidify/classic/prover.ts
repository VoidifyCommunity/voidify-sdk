import { MerkleTree } from "fixed-merkle-tree";
import { PublicKey } from "@solana/web3.js";
import { publicKeyToLoHi } from "@/utils/bytes.js";
import { cleanupSnarkjsCurve } from "@/utils/proof.js";

const ZERO_ELEMENT = BigInt(
  "0x28940deeacd1ca2831336874e87429db0e728a67a472b7ac8195c43c2fb13009",
).toString();

export async function generateClassicMerkleProof(
  commitment: string,
  commitments: string[],
) {
  const { buildPoseidon } = await import("circomlibjs");
  const poseidon = await buildPoseidon();

  const leaves = commitments;
  const tree = new MerkleTree(20, leaves, {
    hashFunction: (a, b) =>
      poseidon.F.toString(poseidon([BigInt(a), BigInt(b)])),
    zeroElement: ZERO_ELEMENT,
  });

  const root = tree.root;
  const leafIndex = leaves.findIndex((l) => l === commitment);
  if (leafIndex === -1) {
    throw new Error(
      "Commitment not found in the on-chain tree. " +
        "Ensure the deposit was confirmed before generating a proof.",
    );
  }

  const { pathElements, pathIndices } = tree.path(leafIndex);
  return { pathElements, pathIndices, root };
}

export async function generateClassicProof(
  nullifier: string,
  secret: string,
  amount: string,
  commitment: string,
  nullifierHash: string,
  recipient: PublicKey,
  relayer: PublicKey,
  fee: bigint,
  refund: bigint,
  commitments: string[],
  wasmPath: string,
  zkeyPath: string,
) {
  const { root, pathElements, pathIndices } = await generateClassicMerkleProof(
    commitment,
    commitments,
  );

  const { lo: recipientLo, hi: recipientHi } = publicKeyToLoHi(recipient);
  const { lo: relayerLo, hi: relayerHi } = publicKeyToLoHi(relayer);

  const input = {
    root,
    nullifierHash,
    recipient_lo: recipientLo.toString(),
    recipient_hi: recipientHi.toString(),
    relayer_lo: relayerLo.toString(),
    relayer_hi: relayerHi.toString(),
    fee: fee.toString(),
    refund: refund.toString(),
    nullifier,
    secret,
    amount,
    pathElements,
    pathIndices,
  };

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
    const { proof } = await snarkjs.groth16.fullProve(
      input,
      wasmPath,
      zkeyPath,
    );
    return { root, proof };
  } catch (error) {
    throw new Error("Failed to generate zero-knowledge proof.", {
      cause: error,
    });
  } finally {
    await cleanupSnarkjsCurve();
  }
}
