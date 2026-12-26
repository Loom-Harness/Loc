// Hand-written body the corpus ships for the node behavioural leg.
import { relabelCrate } from "./crate.gates";
import { readCrate } from "./read-crate";
import type { TouchCrateCtx, TouchCrateRequest, TouchCrateResult } from "./touch-crate-handler-contract";

export async function touchCrateImpl(request: TouchCrateRequest, ctx: TouchCrateCtx): Promise<TouchCrateResult> {
  const { crates } = ctx.repositories;
  await crates.save(await relabelCrate(ctx.work, await readCrate(crates, request)));
  return 1;
}
