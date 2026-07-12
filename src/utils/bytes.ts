import { PublicKey } from "@solana/web3.js";

export const bigIntToBytes = (bigInt: bigint, length = 32): Buffer => {
  const hexString = bigInt.toString(16).padStart(length * 2, "0");
  return Buffer.from(hexString, "hex");
};

export function bytesToBigInt(bytes: Uint8Array | Buffer): bigint {
  const hex = bytesToHex(bytes);
  return BigInt("0x" + hex);
}

export function bytesToHex(bytes: Uint8Array | Buffer): string {
  return Buffer.from(bytes).toString("hex");
}

export function bytesToBase64(bytes: Uint8Array | Buffer): string {
  return Buffer.from(bytes).toString("base64");
}

export function base64ToBytes(base64: string): Uint8Array {
  return Uint8Array.from(Buffer.from(base64, "base64"));
}

export function hexToBytes(hex: string): Buffer {
  const cleanHex = hex.startsWith("0x") ? hex.slice(2) : hex;
  return Buffer.from(cleanHex, "hex");
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export async function sha256Bytes(input: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytesToArrayBuffer(input)),
  );
}

export function textToBytes(input: string): Uint8Array {
  return new TextEncoder().encode(input);
}

export function utf8ByteLength(input: string): number {
  return textToBytes(input).length;
}

export function concatBytes(...chunks: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(
    chunks.reduce((length, chunk) => length + chunk.length, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

export function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

export function encodeVecU8(bytes: Uint8Array): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32LE(bytes.length, 0);
  return Buffer.concat([length, Buffer.from(bytes)]);
}

export function encodeI64LE(value: bigint): Buffer {
  if (value < -0x8000_0000_0000_0000n || value > 0x7fff_ffff_ffff_ffffn) {
    throw new RangeError(`i64 out of range: ${value}`);
  }
  const bytes = Buffer.alloc(8);
  bytes.writeBigInt64LE(value, 0);
  return bytes;
}

export function encodeU64LE(value: bigint): Buffer {
  if (value < 0n || value > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError(`u64 out of range: ${value}`);
  }
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(value, 0);
  return bytes;
}

export function generateRandomFieldElement(): bigint {
  const bytes = randomBytes(31);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return BigInt("0x" + hex);
}

export function publicKeyToLoHi(publicKey: PublicKey): {
  lo: bigint;
  hi: bigint;
} {
  const bytes = publicKey.toBytes();
  const hi = BigInt("0x" + Buffer.from(bytes.slice(0, 16)).toString("hex"));
  const lo = BigInt("0x" + Buffer.from(bytes.slice(16, 32)).toString("hex"));
  return { lo, hi };
}
