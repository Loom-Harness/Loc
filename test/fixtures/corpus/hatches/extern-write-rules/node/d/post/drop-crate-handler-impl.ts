// Hand-written body the corpus ships for the node behavioural leg.
import { destroyCrate } from "./crate.gates";
import type { DropCrateCtx, DropCrateRequest, DropCrateResult } from "./drop-crate-handler-contract";
import { readCrate } from "./read-crate";

export async function dropCrateImpl(request: DropCrateRequest, ctx: DropCrateCtx): Promise<DropCrateResult> {
  const { crates } = ctx.repositories;
  await crates.remove(await destroyCrate(ctx.work, await readCrate(crates, request)));
  return 1;
}
