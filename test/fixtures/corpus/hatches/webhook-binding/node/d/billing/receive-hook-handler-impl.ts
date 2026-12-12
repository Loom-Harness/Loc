// Hand-written body the corpus ships for the node behavioural leg: a
// Stripe-shaped webhook check.  The signature is the hex HMAC-SHA256 of the
// exact request body under a fixed test secret; a forged one answers the
// declared `InvalidSignature` before anything is saved.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { DeliveryRepository } from "./delivery.repository";
import type * as Events from "./events";
import type * as Ids from "./ids";
import { Delivery } from "./delivery";

export interface ReceiveHookCtx {
  repositories: { deliveries: DeliveryRepository };
  emit(event: Events.DomainEvent): void;
}

const SECRET = "whsec_loom_test";

export async function receiveHookImpl(
  request: { payload: Uint8Array; signature: string },
  ctx: ReceiveHookCtx,
): Promise<{ type: "DeliveryId"; value: Ids.DeliveryId } | { type: "InvalidSignature" }> {
  const expected = createHmac("sha256", SECRET).update(request.payload).digest();
  const given = Buffer.from(request.signature, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { type: "InvalidSignature" };
  }
  const delivery = Delivery.create({
    signature: request.signature,
    size: request.payload.byteLength,
  });
  await ctx.repositories.deliveries.save(delivery);
  return { type: "DeliveryId", value: delivery.id };
}
