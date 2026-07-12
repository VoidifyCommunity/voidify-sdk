import { Command, Option } from "commander";
import { runAction } from "@/cli/action.js";
import { createServiceContext, type GlobalOptions } from "@/cli/helpers.js";
import { parseInteger, parsePaginationOptions } from "@/cli/parse.js";
import { withCliProgress } from "@/cli/progress.js";
import { syncOptions } from "@/cli/sync.js";
import {
  decryptNovaCommitmentRecord,
  findNovaCommitmentRecord,
  listNovaCommitments,
} from "@/voidify/nova/commitments.js";
import { findNovaLatestNote } from "@/voidify/nova/latest-note.js";
import {
  addNovaPassphraseOption,
  resolveNovaPassphrase,
} from "./passphrase.js";

export function buildNovaPoolCommand(program: Command): Command {
  const commitments = new Command("pool").description("Nova pool records");

  commitments
    .command("list")
    .description("List Nova commitment events")
    .option(
      "--token <symbol-or-mint>",
      "Filter by token symbol or mint address",
    )
    .option("--offset <number>", "Pagination offset")
    .option("--limit <number>", "Page size")
    .action(
      runAction("List Nova commitments failed", async (options) => {
        const ctx = await createServiceContext(program.opts<GlobalOptions>());
        const rows = await withCliProgress(
          "Sync Nova commitments",
          (progress) =>
            listNovaCommitments(ctx, {
              ...(options.token !== undefined ? { token: options.token } : {}),
              ...parsePaginationOptions(options),
              ...syncOptions(progress),
            }),
        );
        console.log("Nova commitment events:", { rows });
      }),
    );

  addNovaPassphraseOption(
    commitments
      .command("latest")
      .description("Find the latest Nova note from synced commitments")
      .option("--token <symbol>", "Token symbol", "SOL")
      .option("--show-secret", "Print the serialized note secret"),
  ).action(
    runAction("Find latest Nova commitment failed", async (options) => {
      const passphrase = await resolveNovaPassphrase(options);
      const ctx = await createServiceContext(program.opts<GlobalOptions>());
      const latest = await withCliProgress(
        "Sync Nova commitments",
        (progress) =>
          findNovaLatestNote(
            ctx,
            options.token,
            syncOptions(progress),
            passphrase,
          ),
      );

      if (!latest) {
        console.log("Nova latest commitment:", {
          status: "not_found",
          token: options.token,
          reason: "No Nova note found for this wallet/passphrase.",
        });
        return;
      }

      console.log("Nova latest commitment:", {
        status: "found",
        token: latest.note.token,
        amount: latest.note.amount,
        commitment: latest.note.commitment,
        commitmentIndex: latest.index,
        nullifier: await latest.note.nullifier(latest.index),
        ...(options.showSecret ? { note: latest.note.serialize() } : {}),
      });
    }),
  );

  addNovaPassphraseOption(
    commitments
      .command("decrypt [commitment]")
      .description("Decrypt a Nova encrypted output from synced commitments")
      .addOption(
        new Option(
          "--commitment <commitment>",
          "Commitment to decrypt",
        ).hideHelp(),
      )
      .option("--token <symbol-or-mint>", "Token symbol or mint address", "SOL")
      .option("--index <number>", "Commitment event index to decrypt"),
  ).action(
    runAction(
      "Decrypt Nova commitment failed",
      async (commitment: string | undefined, options) => {
        const targetCommitment = commitment ?? options.commitment;
        if (targetCommitment === undefined && options.index === undefined) {
          throw new Error(
            "Commitment or --index is required.\nExamples:\n  voidify nova pool decrypt <commitment>\n  voidify nova pool decrypt --index 12",
          );
        }

        const index =
          options.index !== undefined
            ? parseInteger(options.index, "--index", { min: 0 })
            : undefined;
        const passphrase = await resolveNovaPassphrase(options);
        const ctx = await createServiceContext(program.opts<GlobalOptions>());
        const record = await withCliProgress(
          "Sync Nova commitments",
          async (progress) =>
            findNovaCommitmentRecord(
              await listNovaCommitments(ctx, {
                token: options.token,
                ...syncOptions(progress),
              }),
              { commitment: targetCommitment, index },
            ),
        );

        if (!record) {
          throw new Error("Nova commitment record not found");
        }

        const { note } = await decryptNovaCommitmentRecord(
          ctx,
          record,
          passphrase,
        );

        console.log("Nova commitment decrypted:", {
          note: note.serialize(),
          token: note.token,
          amount: note.amount,
          commitment: note.commitment,
          eventIndex: record.index,
          leafIndex: record.leafIndex,
        });
      },
    ),
  );

  return commitments;
}
