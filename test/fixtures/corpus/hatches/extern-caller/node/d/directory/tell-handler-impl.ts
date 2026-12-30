// Hand-written body the corpus ships for the node behavioural leg.  `tsc` refuses the shared
// event (`@ts-expect-error` fails the build where it compiles), and at run time it throws.
import type { TellCtx, TellRequest, TellResult } from "./tell-handler-contract";

export async function tellImpl(request: TellRequest, ctx: TellCtx): Promise<TellResult> {
  const told = { type: "Told" as const, text: request.text };
  if (request.how === "shared") {
    // @ts-expect-error a handler raises no shared event
    ctx.emit({ type: "Announced", text: request.text });
  } else ctx.emit(told);
  // Past the check, the event raised is a copy.
  if (request.how === "changed") Object.assign(told, { type: "Announced" });
  return request.text;
}
