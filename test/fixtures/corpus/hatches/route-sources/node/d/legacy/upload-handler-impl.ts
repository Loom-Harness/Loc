// Hand-written body the corpus ships for the node behavioural leg: it answers
// the caption's length times 100 plus the size of the uploaded part, so the
// test sees both the multipart text field and the file.
import type * as Events from "./events";
import type { NoteRepository } from "./note.repository";

export interface UploadCtx {
  repositories: { notes: NoteRepository };
  emit(event: Events.DomainEvent): void;
}

export async function uploadImpl(
  request: { cv: Uint8Array; caption: string },
  _ctx: UploadCtx,
): Promise<number> {
  return request.caption.length * 100 + request.cv.byteLength;
}
