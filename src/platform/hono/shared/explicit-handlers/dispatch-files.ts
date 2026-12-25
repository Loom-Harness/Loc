// Assembler of a context's dispatch and bus files: it alone decides their imports.

import { ref } from "../../../../generator/_imports/symbol.js";
import { refType, tsImportSlot, tsNamed, tsPrivate } from "../../../../generator/_imports/ts.js";
import {
  aggregateModule,
  authModule,
  barrel,
  contextFiles,
  dispatchModule,
  repositoryModule,
  resourceModule,
} from "../../../../generator/typescript/layout.js";
import { DB, TT } from "../../../../generator/typescript/ts-symbols.js";
import { dispatchedRecord } from "../../../../ir/plan/command-bus.js";
import type { HatchHost } from "../../../../ir/plan/handler-hatch.js";
import { type ResourceCalls, resourceCalls } from "../../../../ir/plan/index.js";
import { pagedReturn } from "../../../../ir/stdlib/generics.js";
import type { EnrichedBoundedContextIR, QueryHandlerIR } from "../../../../ir/types/loom-ir.js";
import { enumPool, valueObjectPool } from "../../../../ir/util/reachable-types.js";
import { blankTsLiterals } from "../../../../util/ts-scan.js";
import type { SentRecord } from "../workflow-send-builder.js";
import type { DispatchBlock } from "./dispatch.js";
import { emitRouteHandler } from "./route.js";
import type { Handler } from "./shared.js";

/** The handlers of `ctx` a record is dispatched to: the ones whose request
 *  record they are the one catcher of (a paged handler has no dispatch entry). */
function dispatchedHandlers(ctx: EnrichedBoundedContextIR): Handler[] {
  return [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])].filter(
    (h) =>
      !(h.returnType && pagedReturn(h.returnType)) && dispatchedRecord(ctx, h.name) !== undefined,
  );
}

/** The `dispatch<Record>` entries of one context, in handler order. */
function contextDispatchBlocks(
  ctx: EnrichedBoundedContextIR,
  usingMikro: boolean,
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
      usingMikro,
      sink,
      hatchHost,
      undefined,
      false,
      undefined,
      records,
    );
    const block = sink[0];
    if (sink.length !== 1 || block?.record !== dispatchedRecord(ctx, h.name)?.record) {
      throw new Error(`handler '${h.name}' is a bus entry but emitted no dispatch function`);
    }
    return { handler: h, block };
  });
}

/** `http/<context>-dispatch.ts`: one `dispatch<Record>` per request record
 *  the context's handlers are the one catcher of, whether or not a route sends
 *  it, with the record's type.  Undefined when the context has none. */
export function buildContextDispatchFile(
  ctx: EnrichedBoundedContextIR,
  contexts: readonly EnrichedBoundedContextIR[],
  resourceSourceTypes: Map<string, string>,
  usingMikro: boolean,
  hatchHost: HatchHost | undefined = undefined,
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
  sentRecords: ReadonlyMap<string, SentRecord> = new Map(),
): { path: string; content: string; entries: DispatchBlock[] } | undefined {
  const blocks = contextDispatchBlocks(ctx, usingMikro, hatchHost, sentRecords);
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
    ...plainNameImports(
      body,
      contexts,
      blocks.map(({ handler: h }) => resourceCalls(h.statements, [h.returnValue])),
      resourceSourceTypes,
    ),
  ];
  return {
    path: contextFiles(ctx.name).dispatch,
    content: `${[...imports, ...body].join("\n")}\n`,
    entries: blocks.map((b) => b.block),
  };
}

/** `<context>/bus.ts`: the context's typed bus.  `send` takes a tagged
 *  request (`{ type: "ShipOrder", record }`) and answers that record's
 *  handler result: one overload per bus entry, over an exhaustive `switch`
 *  whose `never` check fails `tsc` when an entry has no case.  Nothing is
 *  looked up by name at run time. */
export function buildContextBusFile(
  ctx: EnrichedBoundedContextIR,
  entries: readonly DispatchBlock[],
  usingMikro: boolean,
): { path: string; content: string } {
  const usesUser = entries.some((e) => e.usesUser);
  const userType = `import("${authModule("user-types")}").User`;
  const home = dispatchModule(ctx.name);
  const record = (e: DispatchBlock): string => refType(tsNamed(home, e.record));
  const request = (e: DispatchBlock): string => `{ type: "${e.record}"; record: ${record(e)} }`;
  const imports = [
    "// Auto-generated.  Do not edit by hand.",
    tsImportSlot(barrel("events")),
    tsImportSlot("drizzle-orm/node-postgres"),
    tsImportSlot(barrel("schema")),
    tsImportSlot(home),
  ];
  const db = usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`;
  const user = usesUser ? `, currentUser?: ${userType}` : "";
  const out: string[] = [...imports, ""];
  const results = tsPrivate("BusResults");
  out.push(`type ${DB} = ${db};`, "");
  out.push(`/** Every request the ${ctx.name} bus accepts, tagged by its record. */`);
  out.push("export type BusRequest =");
  entries.forEach((e, i) => {
    out.push(`  | ${request(e)}${i === entries.length - 1 ? ";" : ""}`);
  });
  out.push("");
  // The result of each record, read off its dispatch function.  `send` answers
  // `BusResults[R["type"]]`, so a caller sees its record's own result type
  // without an overload set (which would declare `send` once per record).
  out.push(`type ${results} = {`);
  for (const e of entries) {
    out.push(`  ${e.record}: Awaited<ReturnType<typeof ${refType(tsNamed(home, e.fn))}>>;`);
  }
  out.push("};", "");
  out.push(
    `export async function send<R extends BusRequest>(db: ${DB}, events: ${TT.DomainEventDispatcher}, request: R${user}): Promise<${results}[R["type"]]> {`,
  );
  out.push(`  const bus: BusRequest = request;`);
  out.push(`  const tag = bus.type;`);
  out.push(`  switch (tag) {`);
  for (const e of entries) {
    out.push(
      `    case "${e.record}":`,
      `      return (await ${ref(tsNamed(home, e.fn))}(db, events, bus.record${e.usesUser ? ", currentUser" : ""})) as ${results}[R["type"]];`,
    );
  }
  out.push(`    default: {`);
  out.push(`      const unreachable: never = tag;`);
  out.push(`      return unreachable;`);
  out.push(`    }`);
  out.push(`  }`);
  out.push(`}`);
  return { path: contextFiles(ctx.name).bus, content: `${out.join("\n")}\n` };
}

/** The imports of the names handler bodies still spell as text: the statement
 *  and expression renderers they share with the workflows write an aggregate,
 *  a value object, a domain service and a resource client bare. */
export function plainNameImports(
  body: readonly string[],
  contexts: readonly EnrichedBoundedContextIR[],
  calls: readonly ResourceCalls[],
  resourceSourceTypes: ReadonlyMap<string, string>,
): string[] {
  const bodyStr = blankTsLiterals(body.join("\n"));
  const names = (of: (c: EnrichedBoundedContextIR) => readonly { name: string }[]): string[] => [
    ...new Set(contexts.flatMap((c) => of(c).map((d) => d.name))),
  ];
  const matching = (all: readonly string[], shape: (n: string) => string): string[] =>
    all.filter((n) => new RegExp(shape(n)).test(bodyStr));
  const line = (used: readonly string[], module: string): string[] =>
    used.length === 0 ? [] : [`import { ${used.join(", ")} } from "${module}";`];
  const aggregates = names((c) => c.aggregates);
  const helpers = new Map<string, Set<string>>();
  const helper = (module: string, name: string): void => {
    helpers.set(module, (helpers.get(module) ?? new Set<string>()).add(name));
  };
  for (const c of calls) {
    for (const op of c.resourceOps) {
      const sourceType = resourceSourceTypes.get(op.resourceName);
      if (sourceType) helper(resourceModule(sourceType), `${op.resourceName}$${op.verb}`);
    }
    for (const op of c.remoteApiOps)
      helper(resourceModule("api-clients"), `${op.resourceName}$${op.operationId}`);
  }
  return [
    ...(/\bEvents\./.test(bodyStr) ? [`import type * as Events from "${barrel("events")}";`] : []),
    ...matching(aggregates, (n) => `\\bnew\\s+${n}\\(|\\b${n}\\.\\w`).flatMap((n) =>
      line([n], aggregateModule(n)),
    ),
    ...matching(aggregates, (n) => `\\bnew\\s+${n}Repository\\(`).flatMap((n) =>
      line([`${n}Repository`], repositoryModule(n)),
    ),
    ...line(
      matching(
        names((c) => [...valueObjectPool(c), ...enumPool(c)]),
        (n) => `\\b${n}\\b`,
      ),
      barrel("value-objects"),
    ),
    ...line(
      matching(
        names((c) => c.domainServices),
        (n) => `\\b${n}\\.\\w`,
      ).sort(),
      barrel("services"),
    ),
    ...[...helpers]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .flatMap(([module, used]) => line([...used].sort(), module)),
  ];
}
