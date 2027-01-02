// Cancels one booking. Cancelling twice is the same as cancelling once.
import type {
  CancelWithCarrierCtx,
  CancelWithCarrierRequest,
  CancelWithCarrierResult,
} from "./cancel-with-carrier-handler-contract";

const carrier = process.env.CARRIER_URL ?? "http://carrier:9090";

export async function cancelWithCarrierImpl(request: CancelWithCarrierRequest, _ctx: CancelWithCarrierCtx): Promise<CancelWithCarrierResult> {
  const answer = await fetch(`${carrier}/bookings/${encodeURIComponent(request.ref)}`, {
    method: "DELETE",
    signal: AbortSignal.timeout(5000),
  });
  if (!answer.ok && answer.status !== 404) throw new Error(`carrier answered ${answer.status}`);
}
