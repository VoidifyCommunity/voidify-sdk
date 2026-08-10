import { isRecord } from "@/utils/guards.js";

export interface RelayerSubmitResponse {
  signature: string;
  signatures: string[];
}

export class RelayerRequestError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(
    message: string,
    options: {
      status: number;
      code?: string;
      cause?: unknown;
    },
  ) {
    super(message, { cause: options.cause });
    this.name = "RelayerRequestError";
    this.status = options.status;
    this.code = options.code;
  }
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
    const failure = parseErrorBody(errorBody);
    throw new RelayerRequestError(
      `${request.failurePrefix}: ${response.status} ${response.statusText}\n${failure.message}`,
      {
        status: response.status,
        code: failure.code,
      },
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
    throw new RelayerRequestError(relayerErrorMessage(result), {
      status: response.status,
      code: relayerErrorCode(result),
    });
  }
  if (typeof result.signature !== "string" || result.signature.length === 0) {
    throw new RelayerRequestError(relayerErrorMessage(result), {
      status: response.status,
      code: relayerErrorCode(result),
    });
  }

  const signature = result.signature;
  const signatures = Array.isArray(result.signatures)
    ? result.signatures.filter(
        (item: unknown): item is string => typeof item === "string",
      )
    : [signature];
  return { signature, signatures };
}

function parseErrorBody(errorBody: string): {
  message: string;
  code?: string;
} {
  try {
    const parsed = JSON.parse(errorBody) as unknown;
    if (isRecord(parsed)) {
      return {
        message:
          typeof parsed.error === "string"
            ? parsed.error
            : (JSON.stringify(parsed, null, 2) ?? errorBody),
        code: relayerErrorCode(parsed),
      };
    }
    return { message: JSON.stringify(parsed, null, 2) ?? errorBody };
  } catch {
    return { message: errorBody };
  }
}

function relayerErrorMessage(result: unknown): string {
  if (isRecord(result) && result.error) return String(result.error);
  return "Relayer returned unsuccessful response";
}

function relayerErrorCode(result: unknown): string | undefined {
  if (!isRecord(result) || typeof result.code !== "string") return undefined;
  return result.code;
}
