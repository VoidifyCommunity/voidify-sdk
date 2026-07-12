import { bigIntToBytes, bytesToBigInt, randomBytes } from "./bytes.js";

export const BN254_FIELD_SIZE = BigInt(
  "21888242871839275222246405745257275088548364400416034343698204186575808495617",
);

interface Poseidon {
  (values: bigint[]): unknown;
  F: {
    toString(value: unknown): string;
  };
}

let poseidonPromise: Promise<Poseidon> | null = null;

export async function poseidonHash(
  values: Array<bigint | string>,
): Promise<bigint> {
  const poseidon = await getPoseidon();
  const hash = poseidon(values.map((value) => BigInt(value)));
  return BigInt(poseidon.F.toString(hash));
}

export function randomFieldElement(): bigint {
  return bytesToBigInt(randomBytes(31)) % BN254_FIELD_SIZE;
}

export function normalizeField(value: bigint | string): bigint {
  const normalized = BigInt(value) % BN254_FIELD_SIZE;
  return normalized >= 0n ? normalized : normalized + BN254_FIELD_SIZE;
}

export function fieldBytes(value: bigint | string): Uint8Array {
  return Uint8Array.from(bigIntToBytes(normalizeField(value)));
}

export function bytesToBigIntLE(bytes: Uint8Array): bigint {
  return bytesToBigInt(Uint8Array.from(bytes).reverse());
}

async function getPoseidon(): Promise<Poseidon> {
  poseidonPromise ??= import("circomlibjs").then(
    (module) => module.buildPoseidon() as Promise<Poseidon>,
  );
  return poseidonPromise;
}
