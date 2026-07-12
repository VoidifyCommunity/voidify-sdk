export interface NovaExtDataMinifiedInput {
  extAmount: bigint;
  fee: bigint;
  treasury: bigint;
}

export interface NovaProofInput {
  inputNullifier: Uint8Array;
  proof: Uint8Array;
  root: Uint8Array;
  publicAmount: Uint8Array;
  extDataHash: Uint8Array;
  outputCommitment: Uint8Array;
}

export interface NovaTransactionData {
  proof: NovaProofInput;
  extDataMinified: NovaExtDataMinifiedInput;
  encryptedOutput: Uint8Array;
  mintAddress: string;
  recipient?: string;
  relayer?: string;
  rpcUrl?: string;
}

export interface NovaWithdrawArtifact {
  withdrawData: string;
  relayerUrl: string;
}

export interface NovaWithdrawSubmitResult {
  signature: string;
  signatures: string[];
}
