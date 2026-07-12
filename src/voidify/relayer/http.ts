import { isRecord } from "@/utils/guards.js";

export interface RelayerSubmitResponse {
  signature: string;
  signatures: string[];
}

export interface RelayerRequest {
  url: string;
  body: string;
  failurePrefix: string;
}

export async function submitRelayerRequest(
  request: RelayerRequest,
): Promise<RelayerSubmitResponse> {
  const response = await fetch(request.url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: request.body,
  });

  if (!response.ok) {
    const errorBody = await response.text().catch(() => "<unreadable body>");
    throw new Error(
      `${request.failurePrefix}: ${response.status} ${response.statusText}\n${formatErrorBody(errorBody)}`,
    );
  }

  const responseText = await response.text();
  let result: unknown;
  try {
    result = JSON.parse(responseText) as unknown;
  } catch (error) {
    throw new Error(
      `Relayer returned non-JSON response: ${responseText.slice(0, 200)}`,
      { cause: error },
    );
  }

  if (!isRecord(result) || result.success !== true) {
    throw new Error(relayerErrorMessage(result));
  }
  if (typeof result.signature !== "string" || result.signature.length === 0) {
    throw new Error(relayerErrorMessage(result));
  }

  const signature = result.signature;
  const signatures = Array.isArray(result.signatures)
    ? result.signatures.filter(
        (item: unknown): item is string => typeof item === "string",
      )
    : [signature];
  return { signature, signatures };
}

function formatErrorBody(errorBody: string): string {
  try {
    const parsed = JSON.parse(errorBody) as unknown;
    if (isRecord(parsed) && typeof parsed.error === "string") {
      return parsed.error;
    }
    return JSON.stringify(parsed, null, 2) ?? errorBody;
  } catch {
    return errorBody;
  }
}

function relayerErrorMessage(result: unknown): string {
  if (isRecord(result) && result.error) return String(result.error);
  return "Relayer returned unsuccessful response";
}
