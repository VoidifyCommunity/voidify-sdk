import type { VersionedTransaction } from "@solana/web3.js";

export type TxMode = "send" | "build";

export type TxResult<M extends TxMode = "send"> = M extends "build"
  ? VersionedTransaction
  : string;
