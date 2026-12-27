// Hand-written body the corpus ships for the node behavioural leg: it answers
// the JSON field and the header-bound field, so the fixture observes both.
import type { EchoPingCtx, EchoPingRequest, EchoPingResult } from "./echo-ping-handler-contract";

export async function echoPingImpl(request: EchoPingRequest, _ctx: EchoPingCtx): Promise<EchoPingResult> {
  return `${request.note}/${request.trace ?? "none"}`;
}
