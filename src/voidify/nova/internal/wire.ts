import type {
  NovaTransactionData,
  NovaWithdrawArtifact,
  NovaWithdrawSubmitResult,
} from "../types.js";
import { submitRelayerRequest } from "../../relayer/http.js";

export function serializeNovaWithdrawData(tx: NovaTransactionData): string {
  return JSON.stringify({
    proof: {
      inputNullifier: Array.from(tx.proof.inputNullifier),
      proof: Array.from(tx.proof.proof),
      root: Array.from(tx.proof.root),
      publicAmount: Array.from(tx.proof.publicAmount),
      extDataHash: Array.from(tx.proof.extDataHash),
      outputCommitment: Array.from(tx.proof.outputCommitment),
    },
    extDataMinified: {
      extAmount: tx.extDataMinified.extAmount.toString(),
      fee: tx.extDataMinified.fee.toString(),
      treasury: tx.extDataMinified.treasury.toString(),
    },
    encryptedOutput: Array.from(tx.encryptedOutput),
    mintAddress: tx.mintAddress,
    recipient: tx.recipient,
    relayer: tx.relayer,
    rpcUrl: tx.rpcUrl,
  });
}

export async function submitNovaWithdrawRequest(
  artifact: NovaWithdrawArtifact,
): Promise<NovaWithdrawSubmitResult> {
  return submitRelayerRequest({
    url: `${artifact.relayerUrl.replace(/\/$/, "")}/api/relay/nova/withdraw`,
    body: artifact.withdrawData,
    failurePrefix: "Failed to send Nova withdraw data",
  });
}
