export const RELAYER_INSUFFICIENT_SOL_ERROR_CODE =
  "RELAYER_INSUFFICIENT_SOL" as const;

export const RELAYER_INSUFFICIENT_SOL_ERROR_MESSAGE =
  "Relayer has insufficient SOL to pay transaction fees and account rent.";

export type RelayerErrorCode = typeof RELAYER_INSUFFICIENT_SOL_ERROR_CODE;

export function relayerErrorDetails(error: unknown): string {
  return collectErrorDetails(error, new Set<object>()).join("\n");
}

export function isRelayerInsufficientSolError(error: unknown): boolean {
  const details = relayerErrorDetails(error);
  return [
    /insufficient lamports/i,
    /insufficient funds for (?:fee|rent)/i,
    /insufficient funds.*(?:fee payer|transaction fee|account rent)/i,
    /fee payer.*insufficient/i,
    /attempt to debit an account but found no record of a prior credit/i,
  ].some((pattern) => pattern.test(details));
}

function collectErrorDetails(value: unknown, seen: Set<object>): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value === "string") return value ? [value] : [];
  if (typeof value !== "object") return [String(value)];
  if (seen.has(value)) return [];
  seen.add(value);

  const details: string[] = [];
  const error = value as {
    message?: unknown;
    logs?: unknown;
    transactionLogs?: unknown;
    transactionMessage?: unknown;
    cause?: unknown;
  };

  if (typeof error.message === "string" && error.message) {
    details.push(error.message);
  }
  if (
    typeof error.transactionMessage === "string" &&
    error.transactionMessage
  ) {
    details.push(error.transactionMessage);
  }
  for (const logs of [error.logs, error.transactionLogs]) {
    if (Array.isArray(logs)) {
      details.push(...logs.map(String));
    }
  }
  details.push(...collectErrorDetails(error.cause, seen));

  return details.length > 0 ? details : [String(value)];
}
