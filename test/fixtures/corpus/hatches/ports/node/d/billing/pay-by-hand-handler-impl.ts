// Hand-written body the corpus ships for the node behavioural leg: it charges
// through `ctx.ports`, then reads back the key the provider saw.  The charge is
// keyed under `ctx.idempotencyKey`, so the key starts with it; when it does
// not, the body answers a ref that says so and the fixture's check fails.
import type { Billing$PaymentGateway } from "../platform/resources/ports";
import type { PortCallsOf } from "../platform/resources/port-kit";
import type { DeadLetterRepository } from "./deadLetter.repository";
import type * as Events from "./events";
import type { OrderRepository } from "./order.repository";
import type { ReceiptRepository } from "./receipt.repository";

export interface PayByHandCtx {
  repositories: {
    receipts: ReceiptRepository;
    orders: OrderRepository;
    deadLetters: DeadLetterRepository;
  };
  emit(event: Events.DomainEvent): void;
  ports: { PaymentGateway: PortCallsOf<Billing$PaymentGateway> };
  idempotencyKey: string;
}

export async function payByHandImpl(
  request: { token: string },
  ctx: PayByHandCtx,
): Promise<{ type: "ChargeRef"; ref: string } | { type: "CardDeclined"; reason: string }> {
  const charged = await ctx.ports.PaymentGateway.charge(request.token, 900);
  if (charged.type !== "ChargeRef") return charged;
  const key = await ctx.ports.PaymentGateway.lastKey();
  const keyed = key.startsWith(`${ctx.idempotencyKey}:PaymentGateway.charge:`);
  return { type: "ChargeRef", ref: keyed ? charged.ref : `unkeyed ${key}` };
}
