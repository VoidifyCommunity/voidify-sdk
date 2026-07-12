import { formatUnits, parseUnits } from "@/utils/amount.js";
import { Context } from "@/context.js";
import { PublicKey } from "@solana/web3.js";
import {
  normalizeField,
  poseidonHash,
  randomFieldElement,
} from "@/utils/field.js";
import {
  bigIntToBytes,
  bytesToArrayBuffer,
  bytesToBigInt,
  concatBytes,
  sha256Bytes,
  textToBytes,
} from "@/utils/bytes.js";
import {
  NATIVE_SOL_MINT_ADDRESS,
  NovaNoteError,
  NovaTokenInput,
  resolveNovaTokenConfig,
} from "./token-config.js";
export * from "./token-config.js";

export const NOVA_SIGN_MESSAGE = "Voidify Nova account sign in";

const NOVA_ENCRYPTION_DOMAIN = "voidify:nova:encryption:v1";
const NOVA_PASSPHRASE_DOMAIN = "voidify:nova:passphrase:v1";
const NOVA_UTXO_DOMAIN = "voidify:nova:utxo:v1";
const NOVA_ENCRYPTED_OUTPUT_VERSION = 1;
const AES_GCM_IV_LENGTH = 12;
const AES_GCM_TAG_LENGTH = 16;
const U64_MAX = (1n << 64n) - 1n;
const ENCRYPTED_OUTPUT_PAYLOAD_LENGTH = 73;

export function parseNovaAmount(
  uiAmount: string,
  token: NovaTokenInput = "SOL",
): bigint {
  const tokenConfig = resolveNovaTokenConfig(token);
  try {
    return parseUnits(uiAmount, tokenConfig.decimals);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("too many fractional digits")) {
      throw new NovaNoteError(
        `Amount for ${tokenConfig.token} supports at most ${tokenConfig.decimals} decimal places: "${uiAmount}"`,
        { cause: error },
      );
    }
    throw error;
  }
}

export class NovaKeypair {
  readonly privateKey: bigint;
  readonly publicKey: bigint;

  private constructor(privateKey: bigint, publicKey: bigint) {
    this.privateKey = privateKey;
    this.publicKey = publicKey;
  }

  static async create(privateKey?: bigint | string): Promise<NovaKeypair> {
    const normalized =
      privateKey !== undefined
        ? normalizeField(privateKey)
        : randomFieldElement();
    return new NovaKeypair(normalized, await poseidonHash([normalized]));
  }

  async sign(commitment: bigint, merklePathIndex: number): Promise<bigint> {
    return poseidonHash([this.privateKey, commitment, BigInt(merklePathIndex)]);
  }
}

export class NovaNote {
  readonly token: string;
  readonly amount: string;
  readonly amountRaw: bigint;
  readonly keypair: NovaKeypair;
  readonly blinding: bigint;
  readonly commitment: string;
  readonly mintAddress: string;

  private constructor(
    token: string,
    amount: string,
    amountRaw: bigint,
    keypair: NovaKeypair,
    blinding: bigint,
    commitment: string,
    mintAddress: string,
    readonly decimals: number,
  ) {
    this.token = token;
    this.amount = amount;
    this.amountRaw = amountRaw;
    this.keypair = keypair;
    this.blinding = blinding;
    this.commitment = commitment;
    this.mintAddress = mintAddress;
  }

  static async generate(
    uiAmount: string,
    token: NovaTokenInput = "SOL",
    privateKey?: bigint | string,
  ): Promise<NovaNote> {
    const tokenConfig = resolveNovaTokenConfig(token);
    const amountRaw = parseNovaAmount(uiAmount, tokenConfig);
    return NovaNote.generateRaw(amountRaw, tokenConfig, privateKey);
  }

  static async generateRaw(
    amountRaw: bigint,
    token: NovaTokenInput = "SOL",
    privateKey?: bigint | string,
  ): Promise<NovaNote> {
    if (amountRaw < 0n) {
      throw new NovaNoteError("Nova note amount must be non-negative");
    }
    const tokenConfig = resolveNovaTokenConfig(token);
    const normalized = formatUnits(amountRaw, tokenConfig.decimals);
    const keypair = await NovaKeypair.create(privateKey);
    const blinding = randomFieldElement();
    const commitment = await NovaNote.computeCommitment(
      amountRaw,
      keypair.publicKey,
      blinding,
      tokenConfig.mintAddress,
    );

    return new NovaNote(
      tokenConfig.token,
      normalized,
      amountRaw,
      keypair,
      blinding,
      commitment,
      tokenConfig.mintAddress,
      tokenConfig.decimals,
    );
  }

  static async empty(token: NovaTokenInput = "SOL"): Promise<NovaNote> {
    const tokenConfig = resolveNovaTokenConfig(token);
    const amountRaw = 0n;
    const normalized = formatUnits(amountRaw, tokenConfig.decimals);
    const keypair = await NovaKeypair.create();
    const blinding = randomFieldElement();
    const commitment = await NovaNote.computeCommitment(
      amountRaw,
      keypair.publicKey,
      blinding,
      tokenConfig.mintAddress,
    );

    return new NovaNote(
      tokenConfig.token,
      normalized,
      amountRaw,
      keypair,
      blinding,
      commitment,
      tokenConfig.mintAddress,
      tokenConfig.decimals,
    );
  }

  static async fromEncryptedPayload(
    payload: NovaEncryptedOutputPayload,
    privateKey: bigint | string,
  ): Promise<NovaNote> {
    const decimals =
      payload.decimals ?? resolveNovaTokenConfig(payload.token).decimals;
    const amountRaw = normalizeAmountRaw(payload.amountRaw);
    const normalized = formatUnits(amountRaw, decimals);
    const keypair = await NovaKeypair.create(privateKey);
    const blinding = normalizeField(payload.blinding);
    const mintAddress = payload.mintAddress;
    const commitment = await NovaNote.computeCommitment(
      amountRaw,
      keypair.publicKey,
      blinding,
      mintAddress,
    );

    return new NovaNote(
      payload.token,
      normalized,
      amountRaw,
      keypair,
      blinding,
      commitment,
      mintAddress,
      decimals,
    );
  }

  static async deserialize(noteString: string): Promise<NovaNote> {
    const parts = noteString.split("-");
    if (parts.length !== 6) {
      throw new NovaNoteError(
        `Invalid Nova note format: expected 6 parts, got ${parts.length}`,
      );
    }

    const [prefix, kind, token, amountRawString, privateKey, blinding] = parts;
    if (prefix !== "voidify" || kind !== "nova") {
      throw new NovaNoteError(
        `Invalid Nova note prefix: expected 'voidify-nova', got '${prefix}-${kind}'`,
      );
    }

    const tokenConfig = resolveNovaTokenConfig(token);
    const amountRaw = parseNovaAmount(amountRawString, tokenConfig);
    const decimals = tokenConfig.decimals;
    const normalized = formatUnits(amountRaw, decimals);
    const keypair = await NovaKeypair.create(privateKey);
    const normalizedBlinding = normalizeField(blinding);
    const commitment = await NovaNote.computeCommitment(
      amountRaw,
      keypair.publicKey,
      normalizedBlinding,
      tokenConfig.mintAddress,
    );

    return new NovaNote(
      tokenConfig.token,
      normalized,
      amountRaw,
      keypair,
      normalizedBlinding,
      commitment,
      tokenConfig.mintAddress,
      decimals,
    );
  }

  serialize(): string {
    const parts: NovaSerializedNotePayload = [
      "voidify",
      "nova",
      this.token,
      this.amount,
      this.keypair.privateKey.toString(),
      this.blinding.toString(),
    ];
    return parts.join("-");
  }

  async nullifier(index: number): Promise<string> {
    const signature = await this.keypair.sign(BigInt(this.commitment), index);
    return (
      await poseidonHash([BigInt(this.commitment), BigInt(index), signature])
    ).toString();
  }

  toJSON() {
    return {
      token: this.token,
      amount: this.amount,
      amountRaw: this.amountRaw.toString(),
      privateKey: this.keypair.privateKey.toString(),
      publicKey: this.keypair.publicKey.toString(),
      blinding: this.blinding.toString(),
      commitment: this.commitment,
      mintAddress: this.mintAddress,
      decimals: this.decimals,
    };
  }

  private static async computeCommitment(
    amount: bigint,
    publicKey: bigint,
    blinding: bigint,
    mintAddress: string,
  ): Promise<string> {
    return (
      await poseidonHash([
        amount,
        publicKey,
        blinding,
        mintAddressField(mintAddress),
      ])
    ).toString();
  }
}

export interface NovaEncryptionIdentity {
  encryptionKey: Uint8Array;
  utxoPrivateKey: bigint;
}

export interface NovaEncryptedOutputPayload {
  token: string;
  amountRaw: string;
  blinding: string;
  mintAddress: string;
  decimals?: number;
}

type NovaSerializedNotePayload = [
  string,
  string,
  string,
  string,
  string,
  string,
];

export async function deriveNovaEncryptionIdentity(
  ctx: Context,
  passphrase?: string,
): Promise<NovaEncryptionIdentity> {
  const message = new TextEncoder().encode(NOVA_SIGN_MESSAGE);
  const signature = await ctx.signMessage(message);
  const walletEncryptionKey = await sha256Bytes(
    concatBytes(textToBytes(NOVA_ENCRYPTION_DOMAIN), signature),
  );
  const encryptionKey =
    passphrase === undefined
      ? walletEncryptionKey
      : await sha256Bytes(
          concatBytes(
            textToBytes(NOVA_PASSPHRASE_DOMAIN),
            walletEncryptionKey,
            textToBytes(passphrase),
          ),
        );
  const utxoHash = await sha256Bytes(
    concatBytes(textToBytes(NOVA_UTXO_DOMAIN), encryptionKey),
  );

  return {
    encryptionKey,
    utxoPrivateKey: normalizeField(bytesToBigInt(utxoHash)),
  };
}

export async function encryptNovaOutput(
  ctx: Context,
  note: NovaNote,
  passphrase?: string,
): Promise<Uint8Array> {
  return encryptNovaOutputWithIdentity(
    await deriveNovaEncryptionIdentity(ctx, passphrase),
    note,
  );
}

export async function encryptNovaOutputWithIdentity(
  identity: NovaEncryptionIdentity,
  note: NovaNote,
): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(AES_GCM_IV_LENGTH));
  const key = await crypto.subtle.importKey(
    "raw",
    bytesToArrayBuffer(identity.encryptionKey),
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const plaintext = encodeNovaEncryptedOutputPayload(note);
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: bytesToArrayBuffer(iv) },
      key,
      bytesToArrayBuffer(plaintext),
    ),
  );
  const tag = encrypted.slice(encrypted.length - AES_GCM_TAG_LENGTH);
  const ciphertext = encrypted.slice(0, encrypted.length - AES_GCM_TAG_LENGTH);

  return concatBytes(
    Uint8Array.of(NOVA_ENCRYPTED_OUTPUT_VERSION),
    iv,
    tag,
    ciphertext,
  );
}

export async function decryptNovaOutput(
  ctx: Context,
  encryptedOutput: Uint8Array,
  passphrase?: string,
): Promise<NovaNote> {
  const { encryptionKey, utxoPrivateKey } = await deriveNovaEncryptionIdentity(
    ctx,
    passphrase,
  );
  return decryptNovaOutputWithIdentity(
    { encryptionKey, utxoPrivateKey },
    encryptedOutput,
  );
}

export async function decryptNovaOutputWithIdentity(
  identity: NovaEncryptionIdentity,
  encryptedOutput: Uint8Array,
): Promise<NovaNote> {
  const version = encryptedOutput[0];
  if (version !== NOVA_ENCRYPTED_OUTPUT_VERSION) {
    throw new NovaNoteError(
      `Unsupported Nova encrypted output version: ${encryptedOutput[0]}`,
    );
  }
  if (encryptedOutput.length < 1 + AES_GCM_IV_LENGTH + AES_GCM_TAG_LENGTH + 1) {
    throw new NovaNoteError("Invalid Nova encrypted output: too short");
  }

  const ivStart = 1;
  const tagStart = ivStart + AES_GCM_IV_LENGTH;
  const ciphertextStart = tagStart + AES_GCM_TAG_LENGTH;
  const iv = encryptedOutput.slice(ivStart, tagStart);
  const tag = encryptedOutput.slice(tagStart, ciphertextStart);
  const ciphertext = encryptedOutput.slice(ciphertextStart);
  const key = await crypto.subtle.importKey(
    "raw",
    bytesToArrayBuffer(identity.encryptionKey),
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );

  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytesToArrayBuffer(iv) },
      key,
      bytesToArrayBuffer(concatBytes(ciphertext, tag)),
    );
    return NovaNote.fromEncryptedPayload(
      parseNovaEncryptedOutputPayload(new Uint8Array(plaintext)),
      identity.utxoPrivateKey,
    );
  } catch (error) {
    throw new NovaNoteError("Failed to decrypt Nova encrypted output", {
      cause: error,
    });
  }
}

export function mintAddressField(mintAddress: PublicKey | string): bigint {
  const publicKey =
    mintAddress instanceof PublicKey ? mintAddress : new PublicKey(mintAddress);
  return bytesToBigInt(publicKey.toBytes().slice(0, 31));
}

function normalizeAmountRaw(value: string): bigint {
  const amount = BigInt(value);
  if (amount < 0n) {
    throw new NovaNoteError("Invalid Nova output amount: must be non-negative");
  }
  return amount;
}

function encodeNovaEncryptedOutputPayload(note: NovaNote): Uint8Array {
  if (note.amountRaw > U64_MAX) {
    throw new NovaNoteError("Nova output amount exceeds u64");
  }
  const amount = Buffer.alloc(8);
  amount.writeBigUInt64BE(note.amountRaw);

  return concatBytes(
    Uint8Array.of(note.decimals),
    amount,
    bigIntToBytes(note.blinding),
    new PublicKey(note.mintAddress).toBytes(),
  );
}

function parseNovaEncryptedOutputPayload(
  raw: Uint8Array,
): NovaEncryptedOutputPayload {
  if (raw.length !== ENCRYPTED_OUTPUT_PAYLOAD_LENGTH) {
    throw new NovaNoteError(
      `Invalid Nova encrypted output payload length: expected ${ENCRYPTED_OUTPUT_PAYLOAD_LENGTH}, got ${raw.length}`,
    );
  }

  const decimals = raw[0]!;
  const mintAddress = new PublicKey(raw.slice(41, 73)).toBase58();
  return {
    token: mintAddress === NATIVE_SOL_MINT_ADDRESS ? "SOL" : mintAddress,
    amountRaw: Buffer.from(raw.slice(1, 9)).readBigUInt64BE().toString(),
    blinding: bytesToBigInt(raw.slice(9, 41)).toString(),
    mintAddress,
    decimals,
  };
}
