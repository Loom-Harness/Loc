// Hand-written body the corpus ships for the node behavioural leg: the
// generated wrapper runs the gate and the count before it.
import type {
  StampByHandCtx,
  StampByHandRequest,
  StampByHandResult,
} from "./stamp-by-hand-handler-contract";

export async function stampByHandImpl(
  request: StampByHandRequest,
  _ctx: StampByHandCtx,
): Promise<StampByHandResult> {
  return `stamped ${request.key}`;
}
