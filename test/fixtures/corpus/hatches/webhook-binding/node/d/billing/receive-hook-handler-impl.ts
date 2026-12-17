// Hand-written body the corpus ships for the node behavioural leg: a
// Stripe-shaped webhook check.  The `Signatures` port answers whether the
// signature matches the exact request body; a forged one answers the declared
// `InvalidSignature` before anything is saved.
import type { PortCallsOf } from "../platform/resources/port-kit";
import type { Billing$Signatures } from "../platform/resources/ports";
import type { DeliveryRepository } from "./delivery.repository";
import type * as Events from "./events";
import type * as Ids from "./ids";
import { Delivery } from "./delivery";

export interface ReceiveHookCtx {
  repositories: { deliveries: DeliveryRepository };
  emit(event: Events.DomainEvent): void;
  ports: { Signatures: PortCallsOf<Billing$Signatures> };
  idempotencyKey: string;
}

export async function receiveHookImpl(
  request: { payload: Uint8Array; signature: string },
  ctx: ReceiveHookCtx,
): Promise<{ type: "DeliveryId"; value: Ids.DeliveryId } | { type: "InvalidSignature" }> {
  if (!(await ctx.ports.Signatures.verify(request.payload, request.signature))) {
    return { type: "InvalidSignature" };
  }
  const delivery = Delivery.create({
    signature: request.signature,
    size: request.payload.byteLength,
  });
  await ctx.repositories.deliveries.save(delivery);
  return { type: "DeliveryId", value: delivery.id };
}
