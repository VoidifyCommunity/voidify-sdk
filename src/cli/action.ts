export type CliActionHandler<TThis, TArgs extends unknown[]> = (
  this: TThis,
  ...args: TArgs
) => void | Promise<void>;

export function formatCliError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;

  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

/**
 * Wrap a Commander action with the CLI's shared error boundary.
 *
 * Errors are intentionally handled without calling process.exit(): Commander
 * can finish the active async action and Node will exit with the recorded code.
 */
export function runAction<TThis = unknown, TArgs extends unknown[] = unknown[]>(
  label: string,
  handler: CliActionHandler<TThis, TArgs>,
): (this: TThis, ...args: TArgs) => Promise<void> {
  return async function (this: TThis, ...args: TArgs): Promise<void> {
    try {
      await handler.apply(this, args);
    } catch (error) {
      console.error(`${label}:`, formatCliError(error));
      process.exitCode = 1;
    }
  };
}
