// The one call to the card provider.  A refusal is an answer, not a failure.
import { cardsBaseUrl } from "../platform/resources/restApi";
import type {
  ChargeCardCtx,
  ChargeCardRequest,
  ChargeCardResult,
} from "./charge-card-handler-contract";

export async function chargeCardImpl(request: ChargeCardRequest, _ctx: ChargeCardCtx): Promise<ChargeCardResult> {
  const res = await fetch(`${cardsBaseUrl}/charges`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: request.token, amount: request.amount.toFixed(2) }),
    signal: AbortSignal.timeout(8000),
  });
  const body = (await res.json()) as { ref?: string; reason?: string };
  if (res.status === 402) return { type: "PaymentDeclined", reason: body.reason ?? "The card was declined." };
  if (!res.ok || !body.ref) throw new Error(`card provider answered ${res.status}`);
  return { type: "ChargeRef", ref: body.ref };
}
