// Hand-written body the corpus ships for the node behavioural leg.
import { relabelCrate } from "./crate.gates";
import { readCrate } from "./read-crate";
import type { TouchCrateCtx, TouchCrateRequest, TouchCrateResult } from "./touch-crate-handler-contract";

export async function touchCrateImpl(request: TouchCrateRequest, ctx: TouchCrateCtx): Promise<TouchCrateResult> {
  const { crates } = ctx.repositories;
  if (request.how === "late") {
    // The find across tenants comes after a write, which it would answer uncommitted.
    await crates.save(await relabelCrate(ctx.work, await crates.getById(request.id)));
    return (await crates.findLabelledIgnoringTenantOwned(request.label)).length;
  }
  await crates.save(await relabelCrate(ctx.work, await readCrate(crates, request)));
  return 1;
}
