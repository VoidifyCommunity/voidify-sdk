import { PACKET_DATA_SIZE, type VersionedTransaction } from "@solana/web3.js";

export function assertTransactionFits(tx: VersionedTransaction): void {
  let messageSize: number;
  try {
    messageSize = tx.message.serialize().length;
  } catch (error) {
    if (!isEncodingOverrun(error)) throw error;
    const size = describeTransactionSize(tx);
    throw new Error(
      [
        `Transaction message exceeds Solana packet size: ${formatBytes(size.messageSize)} message / max ${PACKET_DATA_SIZE} bytes.`,
        `Estimated transaction size: ${formatBytes(size.transactionSize)} raw / ${formatBytes(size.encodedSize)} base64.`,
        `Message details: ${size.staticAccountKeys} static accounts, ${size.compiledInstructions} instructions, ${size.addressTableLookups} address lookup tables, ${size.lookupWritableIndexes} writable lookup indexes, ${size.lookupReadonlyIndexes} readonly lookup indexes.`,
        "Split the operation into smaller transactions before submitting it.",
      ].join(" "),
      { cause: error },
    );
  }

  const rawSize = tx.serialize().length;
  if (rawSize <= PACKET_DATA_SIZE) return;

  const encodedSize = Math.ceil(rawSize / 3) * 4;
  const maxEncodedSize = Math.ceil(PACKET_DATA_SIZE / 3) * 4;
  throw new Error(
    [
      `Transaction exceeds Solana packet size: ${rawSize} bytes raw / ${encodedSize} bytes base64`,
      `(max: ${PACKET_DATA_SIZE} raw / ${maxEncodedSize} base64).`,
      `Message size: ${formatBytes(messageSize)}.`,
      "Split the operation into smaller transactions before submitting it.",
    ].join(" "),
  );
}

interface TransactionSizeDetails {
  messageSize: number | null;
  transactionSize: number | null;
  encodedSize: number | null;
  staticAccountKeys: number;
  compiledInstructions: number;
  addressTableLookups: number;
  lookupWritableIndexes: number;
  lookupReadonlyIndexes: number;
}

function describeTransactionSize(
  tx: VersionedTransaction,
): TransactionSizeDetails {
  const message = tx.message;
  const staticAccountKeys =
    "staticAccountKeys" in message ? message.staticAccountKeys.length : 0;
  const compiledInstructions =
    "compiledInstructions" in message ? message.compiledInstructions.length : 0;
  const addressTableLookups =
    "addressTableLookups" in message ? message.addressTableLookups : [];
  const messageSize =
    "staticAccountKeys" in message ? estimateV0MessageSize(message) : null;
  const transactionSize =
    messageSize === null
      ? null
      : shortvecLength(tx.signatures.length) +
        tx.signatures.length * 64 +
        messageSize;

  return {
    messageSize,
    transactionSize,
    encodedSize:
      transactionSize === null ? null : Math.ceil(transactionSize / 3) * 4,
    staticAccountKeys,
    compiledInstructions,
    addressTableLookups: addressTableLookups.length,
    lookupWritableIndexes: addressTableLookups.reduce(
      (sum, lookup) => sum + lookup.writableIndexes.length,
      0,
    ),
    lookupReadonlyIndexes: addressTableLookups.reduce(
      (sum, lookup) => sum + lookup.readonlyIndexes.length,
      0,
    ),
  };
}

function estimateV0MessageSize(
  message: VersionedTransaction["message"] & {
    staticAccountKeys: unknown[];
    compiledInstructions: Array<{
      accountKeyIndexes: unknown[];
      data: Uint8Array;
    }>;
    addressTableLookups: Array<{
      writableIndexes: unknown[];
      readonlyIndexes: unknown[];
    }>;
  },
): number {
  const headerSize = 1 + 3;
  const staticAccountsSize =
    shortvecLength(message.staticAccountKeys.length) +
    message.staticAccountKeys.length * 32;
  const blockhashSize = 32;
  const instructionsSize =
    shortvecLength(message.compiledInstructions.length) +
    message.compiledInstructions.reduce((sum, instruction) => {
      return (
        sum +
        1 +
        shortvecLength(instruction.accountKeyIndexes.length) +
        instruction.accountKeyIndexes.length +
        shortvecLength(instruction.data.length) +
        instruction.data.length
      );
    }, 0);
  const lookupTablesSize =
    shortvecLength(message.addressTableLookups.length) +
    message.addressTableLookups.reduce((sum, lookup) => {
      return (
        sum +
        32 +
        shortvecLength(lookup.writableIndexes.length) +
        lookup.writableIndexes.length +
        shortvecLength(lookup.readonlyIndexes.length) +
        lookup.readonlyIndexes.length
      );
    }, 0);

  return (
    headerSize +
    staticAccountsSize +
    blockhashSize +
    instructionsSize +
    lookupTablesSize
  );
}

function shortvecLength(value: number): number {
  let remaining = value;
  let length = 0;
  do {
    remaining >>= 7;
    length += 1;
  } while (remaining > 0);
  return length;
}

function formatBytes(value: number | null): string {
  return value === null ? "unknown" : `${value} bytes`;
}

function isEncodingOverrun(error: unknown): boolean {
  return (
    error instanceof RangeError && error.message.includes("encoding overruns")
  );
}
