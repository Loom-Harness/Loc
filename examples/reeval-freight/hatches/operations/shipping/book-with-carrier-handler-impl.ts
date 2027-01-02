// Books one leg with the carrier. A refusal is an answer; an unreachable carrier throws,
// so the delivery of the event fails and is tried again with the same key.
import type {
  BookWithCarrierCtx,
  BookWithCarrierRequest,
  BookWithCarrierResult,
} from "./book-with-carrier-handler-contract";

const carrier = process.env.CARRIER_URL ?? "http://carrier:9090";

export async function bookWithCarrierImpl(request: BookWithCarrierRequest, _ctx: BookWithCarrierCtx): Promise<BookWithCarrierResult> {
  const answer = await fetch(`${carrier}/bookings`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": request.key },
    body: JSON.stringify({ carrier: request.carrier, origin: request.origin, destination: request.destination }),
    signal: AbortSignal.timeout(5000),
  });
  if (answer.status === 409) {
    const { reason } = (await answer.json()) as { reason: string };
    return { type: "Refused", reason };
  }
  if (!answer.ok) throw new Error(`carrier answered ${answer.status}`);
  const { ref } = (await answer.json()) as { ref: string };
  return { type: "Confirmation", ref };
}
