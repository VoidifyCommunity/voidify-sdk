import { createInterface } from "node:readline";
import type { Command } from "commander";

export interface NovaPassphraseOptions {
  passphrase?: string | boolean;
}

export function addNovaPassphraseOption<T extends Command>(command: T): T {
  command.option(
    "--passphrase [value]",
    "Passphrase for Nova note encryption; omit value to enter it interactively",
  );
  return command;
}

export async function resolveNovaPassphrase(
  options: NovaPassphraseOptions,
): Promise<string | undefined> {
  if (options.passphrase === undefined) return undefined;
  if (options.passphrase === true) {
    return promptHidden("Nova passphrase: ");
  }
  if (typeof options.passphrase !== "string") {
    throw new Error("Invalid --passphrase value");
  }
  return validatePassphrase(options.passphrase);
}

async function promptHidden(prompt: string): Promise<string> {
  const input = process.stdin;
  const output = process.stderr;
  if (!input.isTTY || !output.isTTY) {
    throw new Error(
      "--passphrase without a value requires an interactive terminal",
    );
  }

  return new Promise((resolve, reject) => {
    const rl = createInterface({ input, output, terminal: true });
    const cleanup = () => {
      rl.close();
    };

    rl.on("SIGINT", () => {
      cleanup();
      reject(new Error("Passphrase prompt cancelled"));
    });

    rl.question(prompt, (value) => {
      try {
        cleanup();
        resolve(validatePassphrase(value));
      } catch (error) {
        reject(error);
      }
    });
  });
}

function validatePassphrase(passphrase: string): string {
  if (passphrase.length === 0) {
    throw new Error("Nova passphrase must not be empty");
  }
  return passphrase;
}
