import { buildBn128, utils } from "ffjavascript";

interface CurveGroup {
  fromObject(value: unknown): unknown;
  neg(value: unknown): unknown;
  toRprUncompressed(target: Uint8Array, offset: number, value: unknown): void;
}

interface Bn128Curve {
  G1: CurveGroup;
  G2: CurveGroup;
}

interface Groth16ProofShape {
  pi_a: unknown;
  pi_b: unknown;
  pi_c: unknown;
}

const { unstringifyBigInts } = utils as {
  unstringifyBigInts(value: unknown): Groth16ProofShape;
};

interface TerminableCurve {
  terminate?: () => Promise<void>;
}

interface SnarkjsGlobal {
  curve_bn128?: TerminableCurve | null;
}

export async function cleanupSnarkjsCurve(): Promise<void> {
  const curve = (globalThis as typeof globalThis & SnarkjsGlobal).curve_bn128;
  if (!curve?.terminate) return;

  await curve.terminate();
}

function g1UncompressedNegated(curve: Bn128Curve, p1Raw: unknown): Buffer {
  const p1 = curve.G1.fromObject(p1Raw);
  const negP1 = curve.G1.neg(p1);
  const buff = new Uint8Array(64);
  curve.G1.toRprUncompressed(buff, 0, negP1);
  return Buffer.from(buff);
}

function g1Uncompressed(curve: Bn128Curve, p1Raw: unknown): Buffer {
  const p1 = curve.G1.fromObject(p1Raw);

  const buff = new Uint8Array(64);
  curve.G1.toRprUncompressed(buff, 0, p1);

  return Buffer.from(buff);
}

function g2Uncompressed(curve: Bn128Curve, p2Raw: unknown): Buffer {
  const p2 = curve.G2.fromObject(p2Raw);

  const buff = new Uint8Array(128);
  curve.G2.toRprUncompressed(buff, 0, p2);

  return Buffer.from(buff);
}

export const proofToBytes = async (proof: unknown): Promise<number[]> => {
  const proofProc = unstringifyBigInts(proof);

  try {
    const curve = (await buildBn128()) as Bn128Curve;
    const pi_a = g1UncompressedNegated(curve, proofProc.pi_a);
    const pi_b = g2Uncompressed(curve, proofProc.pi_b);
    const pi_c = g1Uncompressed(curve, proofProc.pi_c);

    const allBytes = Buffer.concat([pi_a, pi_b, pi_c]);

    if (allBytes.length !== 256) {
      throw new Error(`Expected 256 bytes, but got ${allBytes.length}`);
    }

    return Array.from(allBytes);
  } finally {
    await cleanupSnarkjsCurve();
  }
};
