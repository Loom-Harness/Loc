// Hand-written body the corpus ships for the node behavioural leg.  It keeps the row of its
// first call, and ships that same row in its second.
import type { HoldCtx, HoldRequest, HoldResult } from "./hold-handler-contract";
import { type LoadedParcel, shipParcel } from "./parcel.gates";

let kept: LoadedParcel | undefined;

export async function holdImpl(request: HoldRequest, ctx: HoldCtx): Promise<HoldResult> {
  const { parcels } = ctx.repositories;
  if (request.how === "load") kept = await parcels.getById(request.parcel);
  else await parcels.save(await shipParcel(ctx.work, kept!));
  return request.parcel;
}
