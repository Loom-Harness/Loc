import { tsImportSlot } from "../../../../generator/_imports/ts.js";
import { barrel, contextFiles } from "../../../../generator/typescript/layout.js";
import { dispatchedRecord } from "../../../../ir/plan/command-bus.js";
import type { HatchHost } from "../../../../ir/plan/handler-hatch.js";
import type { EnrichedBoundedContextIR, QueryHandlerIR } from "../../../../ir/types/loom-ir.js";
import type { SentRecord } from "../workflow-send-builder.js";
import type { DispatchBlock } from "./dispatch.js";
import { emitRouteHandler } from "./route.js";
import { type Handler, hasDispatchEntry } from "./shared.js";

/** The handlers of `ctx` a record is dispatched to: the ones whose request
 *  record they are the one catcher of. */
function dispatchedHandlers(ctx: EnrichedBoundedContextIR): Handler[] {
  return [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])].filter((h) =>
    hasDispatchEntry(h, ctx),
  );
}

/** The `dispatch<Record>` entries of one context, in handler order. */
function contextDispatchBlocks(
  ctx: EnrichedBoundedContextIR,
  hatchHost: HatchHost | undefined,
  records: ReadonlyMap<string, SentRecord>,
): { handler: Handler; block: DispatchBlock }[] {
  return dispatchedHandlers(ctx).map((h) => {
    const sink: DispatchBlock[] = [];
    const isQuery = (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR);
    // The route text is discarded: only the handler body, spliced out into the
    // dispatch entry, is kept.
    emitRouteHandler(
      { name: "", routeStatuses: {} },
      {
        method: isQuery ? "GET" : "POST",
        path: "/",
        binding: { kind: "handler", context: ctx.name, handler: h.name },
      },
      h,
      ctx,
      sink,
      hatchHost,
      undefined,
      false,
      undefined,
      records,
    );
    const block = sink[0];
    if (sink.length !== 1 || block?.record !== dispatchedRecord(ctx, h.name)?.record) {
      throw new Error(`handler '${h.name}' catches a record but emitted no dispatch function`);
    }
    return { handler: h, block };
  });
}

/** `<context>/dispatch.ts`: one `dispatch<Record>` per request record
 *  the context's handlers are the one catcher of, whether or not a route sends
 *  it, and one `page<Record>` per paged query, each with the record's type.  Undefined when the context has none. */
export function buildContextDispatchFile(
  ctx: EnrichedBoundedContextIR,
  hatchHost: HatchHost | undefined = undefined,
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
  sentRecords: ReadonlyMap<string, SentRecord> = new Map(),
): { path: string; content: string } | undefined {
  const blocks = contextDispatchBlocks(ctx, hatchHost, sentRecords);
  if (blocks.length === 0) return undefined;
  const body = blocks.flatMap(({ block }) => [
    "",
    block.recordDecl,
    "",
    ...(database === undefined ? block.lines : block.onDatabase(database)),
  ]);
  const imports = [
    "// Auto-generated.  Do not edit by hand.",
    tsImportSlot(barrel("ids")),
    tsImportSlot(barrel("events")),
    tsImportSlot(barrel("schema")),
    tsImportSlot(barrel("value-objects")),
    tsImportSlot(barrel("services")),
  ];
  return {
    path: contextFiles(ctx.name).dispatch,
    content: `${[...imports, ...body].join("\n")}\n`,
  };
}
