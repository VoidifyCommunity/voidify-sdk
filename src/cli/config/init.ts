import { defaults } from "./types.js";

export type InitType = "default" | "relayer" | "substream" | "full";

const REQUIRED = (desc: string): string => `<TODO: ${desc}>`;

const FILE_KEYPAIR_PATH_HINT = "absolute path to your solana-keygen JSON file";

function fileKeypairPlaceholder(role: string): {
  type: "file";
  path: string;
} {
  return {
    type: "file",
    path: REQUIRED(`${role} - ${FILE_KEYPAIR_PATH_HINT}`),
  };
}

export function buildTemplate(type: InitType): Record<string, unknown> {
  switch (type) {
    case "default":
      return {
        rpcUrl: defaults.rpcUrl,
        programId: REQUIRED("voidify program ID"),
        tokens: { ...defaults.tokens },
        keypair: fileKeypairPlaceholder("user keypair"),
        substream: { ...defaults.substream },
        proof: { ...defaults.proof },
        relayerVersionRange: defaults.relayerVersionRange,
      };

    case "relayer":
      return {
        rpcUrl: defaults.rpcUrl,
        programId: REQUIRED("voidify program ID"),
        tokens: { ...defaults.tokens },
        keypair: fileKeypairPlaceholder("relayer keypair"),
        relayerServer: { ...defaults.relayerServer },
        relayerVersionRange: defaults.relayerVersionRange,
      };

    case "substream":
      return {
        rpcUrl: defaults.rpcUrl,
        programId: REQUIRED("voidify program ID"),
        stakingProgramId: null,
        keypair: fileKeypairPlaceholder("substream server keypair"),
        substreamServer: { ...defaults.substreamServer },
      };

    case "full":
      return {
        rpcUrl: defaults.rpcUrl,
        programId: REQUIRED("voidify program ID"),
        stakingProgramId: null,
        tokens: { ...defaults.tokens },
        keypair: fileKeypairPlaceholder("keypair for this config"),
        substream: { ...defaults.substream },
        proof: { ...defaults.proof },
        substreamServer: { ...defaults.substreamServer },
        relayerServer: { ...defaults.relayerServer },
        relayerVersionRange: defaults.relayerVersionRange,
      };
  }
}

export function postInitHint(type: InitType): string {
  switch (type) {
    case "default":
      return [
        "Next steps:",
        "  - programId      <- voidify main program",
        "  - keypair.path   <- your keypair JSON file path",
        "  (substream / proof already use defaults; no changes needed)",
        "",
        "Applicable commands: deposit / withdraw / note.",
      ].join("\n");
    case "relayer":
      return [
        "Next steps:",
        "  - programId                  <- voidify main program",
        "  - keypair.path               <- keypair for the relayer service itself",
        "  - tokens.<symbol>.feedId     <- Switchboard on-demand feed ID for each mint",
        "",
        "Applicable commands: relayer start / relayer list.",
      ].join("\n");
    case "substream":
      return [
        "Next steps:",
        "  - programId               <- voidify main program (used to filter on-chain events)",
        "  - stakingProgramId        <- staking program (required when staking scopes exist)",
        "  - keypair.path            <- keypair for this substream server registration owner",
        "  - substreamServer.dbPath  <- server's local SQLite DB file path",
        "",
        "Applicable command: substream start (starts a local Substream HTTP service).",
      ].join("\n");
    case "full":
      return [
        "Next steps: full template; fill in values as needed. Leave optional values as null when unused.",
        "  required: programId, keypair.path, tokens.<symbol>.feedId",
        "  optional: stakingProgramId (required when syncing staking scopes)",
        "  prices: Switchboard feed IDs are used to calculate relayer network fees",
        "",
        "Reminder: one config should use one keypair. Create separate config files and switch with -c when roles differ.",
      ].join("\n");
  }
}
