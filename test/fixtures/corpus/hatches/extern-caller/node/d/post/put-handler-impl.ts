// Hand-written body the corpus ships for the node behavioural leg.  `tsc` refuses each
// assignment to the caller (`@ts-expect-error` fails the build where one compiles), and
// at run time the assignment throws, so nothing after it runs.
import type { PutCtx, PutRequest, PutResult } from "./put-handler-contract";
import { newParcel, shipParcel } from "./parcel.gates";

export async function putImpl(request: PutRequest, ctx: PutCtx): Promise<PutResult> {
  switch (request.how) {
    case "role":
      // @ts-expect-error read-only
      ctx.currentUser!.role = "admin";
      break;
    case "work":
      // @ts-expect-error read-only
      ctx.work.caller.user.role = "admin";
      break;
    case "permissions":
      // @ts-expect-error read-only
      ctx.currentUser!.permissions.push("ship");
      break;
    case "tenant":
      // @ts-expect-error read-only
      ctx.currentUser!.operatingTenant = "00000000-0000-4000-8000-0000000000b2";
      break;
    // Past the compiler: neither the caller nor the work it stands on changes.
    case "scope":
      (ctx.work.caller as { tenant: string | null }).tenant = "00000000-0000-4000-8000-0000000000b2";
      break;
    case "caller":
      (ctx.work as { caller: unknown }).caller = { ...ctx.work.caller, tenant: "00000000-0000-4000-8000-0000000000b2" };
      break;
  }
  const parcel = await newParcel(ctx.work, { item: request.item });
  if (["ship", "role", "work", "permissions"].includes(request.how)) await shipParcel(ctx.work, parcel);
  await ctx.repositories.parcels.insert(parcel);
  return parcel.id;
}
