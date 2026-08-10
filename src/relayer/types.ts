import type { RelayerErrorCode } from "./errors.js";

export interface WithdrawRequestBody {
  proof: number[];
  root: number[];
  nullifierHash: number[];
  recipient: string;
  amount: string;
  fee: string;
  treasury: string;
  rpcUrl?: string;
}

export interface WithdrawResponse {
  success: boolean;
  signature?: string;
  signatures?: string[];
  code?: RelayerErrorCode;
  error?: string;
}

export interface NovaWithdrawRequestBody {
  proof: {
    inputNullifier: number[];
    proof: number[];
    root: number[];
    publicAmount: number[];
    extDataHash: number[];
    outputCommitment: number[];
  };
  extDataMinified: {
    extAmount: string;
    fee: string;
    treasury: string;
  };
  encryptedOutput: number[];
  mintAddress: string;
  recipient: string;
  relayer?: string;
  rpcUrl?: string;
}

export interface RelayerInfo {
  publicKey: string;
  stakeAmount: string;
  feeBps: number;
  url: string;
  isActive: boolean;
}
