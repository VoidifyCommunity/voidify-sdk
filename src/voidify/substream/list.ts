import { PublicKey } from "@solana/web3.js";
import { Context } from "@/context.js";
import {
  SubstreamRegistrationView,
  VoidifyProgram,
} from "../program.js";

export async function listSubstreams(
  ctx: Context,
  owner?: string,
): Promise<SubstreamRegistrationView[] | SubstreamRegistrationView | null> {
  const voidifyProgram = new VoidifyProgram(ctx.connection, ctx.programId);
  if (owner) {
    return voidifyProgram.getSubstreamRegistration(new PublicKey(owner));
  }
  return voidifyProgram.listSubstreamRegistrations();
}
