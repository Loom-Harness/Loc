// Hand-written body the corpus ships for the node behavioural leg: the
// generated wrapper runs the gate and the count before it.
import type {
  StampNoteCtx,
  StampNoteRequest,
  StampNoteResult,
} from "./stamp-note-handler-contract";

export async function stampNoteImpl(
  request: StampNoteRequest,
  _ctx: StampNoteCtx,
): Promise<StampNoteResult> {
  return `stamped ${request.key}`;
}
