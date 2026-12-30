// Hand-written body the corpus ships for the node behavioural leg.  `tsc` refuses the shared
// event (`@ts-expect-error` fails the build where it compiles), and at run time it throws.
import type { TellCtx, TellRequest, TellResult } from "./tell-handler-contract";

export async function tellImpl(request: TellRequest, ctx: TellCtx): Promise<TellResult> {
  if (request.own) ctx.emit({ type: "Told", text: request.text });
  else {
    // @ts-expect-error a handler raises no shared event
    ctx.emit({ type: "Announced", text: request.text });
  }
  return request.text;
}
