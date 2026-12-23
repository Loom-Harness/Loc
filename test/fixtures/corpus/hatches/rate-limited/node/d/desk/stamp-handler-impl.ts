// Hand-written body the corpus ships for the node behavioural leg: the
// generated wrapper runs the gate and the count before it.
import type {
  StampHandlerCtx,
  StampHandlerRequest,
  StampHandlerResult,
} from "./stamp-handler-contract";

export async function stampHandlerImpl(
  request: StampHandlerRequest,
  _ctx: StampHandlerCtx,
): Promise<StampHandlerResult> {
  return `stamped ${request.key}`;
}
