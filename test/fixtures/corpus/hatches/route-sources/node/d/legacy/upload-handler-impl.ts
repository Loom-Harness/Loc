// Hand-written body the corpus ships for the node behavioural leg: it answers
// the caption's length times 100 plus the size of the uploaded part, so the
// test sees both the multipart text field and the file.
import type { UploadCtx, UploadRequest, UploadResult } from "./upload-handler-contract";

export async function uploadImpl(request: UploadRequest, _ctx: UploadCtx): Promise<UploadResult> {
  return request.caption.length * 100 + request.cv.byteLength;
}
