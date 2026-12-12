// Hand-written body the corpus ships for the node behavioural leg: it answers
// the decoded size of the base64 `bytes` field the JSON body carried.
import type { DeliveryRepository } from "./delivery.repository";
import type * as Events from "./events";

export interface MeasureAttachmentCtx {
  repositories: { deliveries: DeliveryRepository };
  emit(event: Events.DomainEvent): void;
}

export async function measureAttachmentImpl(
  request: { blob: Uint8Array },
  _ctx: MeasureAttachmentCtx,
): Promise<number> {
  return request.blob.byteLength;
}
