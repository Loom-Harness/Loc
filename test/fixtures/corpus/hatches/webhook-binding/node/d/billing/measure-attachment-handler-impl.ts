// Hand-written body the corpus ships for the node behavioural leg: it answers
// the decoded size of the base64 `bytes` field the JSON body carried.
import type { MeasureAttachmentCtx, MeasureAttachmentRequest, MeasureAttachmentResult } from "./measure-attachment-handler-contract";

export async function measureAttachmentImpl(request: MeasureAttachmentRequest, _ctx: MeasureAttachmentCtx): Promise<MeasureAttachmentResult> {
  return request.blob.byteLength;
}
