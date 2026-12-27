import type { KeepByHandCtx, KeepByHandRequest } from "./keep-by-hand-handler-contract";

/** Raises the event with the file it was sent; the generated wrapper checks it. */
export async function keepByHandImpl(request: KeepByHandRequest, ctx: KeepByHandCtx): Promise<void> {
  ctx.emit({ type: "Kept", trail: request.trail, file: request.file });
}
