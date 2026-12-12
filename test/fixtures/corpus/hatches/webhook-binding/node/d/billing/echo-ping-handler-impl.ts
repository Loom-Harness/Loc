// Hand-written body the corpus ships for the node behavioural leg: it answers
// the JSON field and the header-bound field, so the fixture observes both.
import type { DeliveryRepository } from "./delivery.repository";
import type * as Events from "./events";

export interface EchoPingCtx {
  repositories: { deliveries: DeliveryRepository };
  emit(event: Events.DomainEvent): void;
}

export async function echoPingImpl(
  request: { note: string; trace: string | null },
  _ctx: EchoPingCtx,
): Promise<string> {
  return `${request.note}/${request.trace ?? "none"}`;
}
