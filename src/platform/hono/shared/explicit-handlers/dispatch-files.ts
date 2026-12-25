// Assembler of a context's dispatch and bus files: it alone decides their imports.

import { spellMarkers } from "../../../../generator/_imports/symbol.js";
import { tsImportSlot, tsPrivate } from "../../../../generator/_imports/ts.js";
import {
  aggregateModule,
  authModule,
  barrel,
  contextFiles,
  dispatchModule,
  NODE_MODULES,
  repositoryModule,
  resourceModule,
} from "../../../../generator/typescript/layout.js";
import { DB, TT } from "../../../../generator/typescript/ts-symbols.js";
import { dispatchedRecord } from "../../../../ir/plan/command-bus.js";
import type { HatchHost } from "../../../../ir/plan/handler-hatch.js";
import { resourceCalls } from "../../../../ir/plan/index.js";
import { pagedReturn } from "../../../../ir/stdlib/generics.js";
import type { EnrichedBoundedContextIR, QueryHandlerIR } from "../../../../ir/types/loom-ir.js";
import { enumPool, valueObjectPool } from "../../../../ir/util/reachable-types.js";
import { blankTsLiterals } from "../../../../util/ts-scan.js";
import type { SentRecord } from "../workflow-send-builder.js";
import type { DispatchBlock } from "./dispatch.js";
import { emitRouteHandler } from "./route.js";
import type { Handler } from "./shared.js";

/** The handlers of `ctx` a record is dispatched to: the ones whose request
 *  record they are the one catcher of (a paged run is read in its route and has no
 *  dispatch entry; a hand-written paged handler has one). */
function dispatchedHandlers(ctx: EnrichedBoundedContextIR): Handler[] {
  return [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])].filter(
    (h) =>
      (h.extern || !(h.returnType && pagedReturn(h.returnType))) &&
      dispatchedRecord(ctx, h.name) !== undefined,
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
  const resourceHelperByModule = new Map<string, Set<string>>();
  const apiHelpers = new Set<string>();
  for (const { handler: h } of blocks) {
    const calls = resourceCalls(h.statements, [h.returnValue]);
    for (const op of calls.remoteApiOps) apiHelpers.add(`${op.resourceName}$${op.operationId}`);
    for (const op of calls.resourceOps) {
      const sourceType = resourceSourceTypes.get(op.resourceName);
      if (!sourceType) continue;
      const mod = resourceModule(sourceType);
      const set = resourceHelperByModule.get(mod) ?? new Set<string>();
      set.add(`${op.resourceName}$${op.verb}`);
      resourceHelperByModule.set(mod, set);
    }
  }
  const body = blocks.flatMap(({ block }) => [
    "",
    block.recordDecl,
    "",
    ...(database === undefined ? block.lines : block.onDatabase(database)),
  ]);
  const stripLiterals = (src: string): string => blankTsLiterals(src);
  const bodyStr = stripLiterals(body.join("\n"));
  const bodyImports = handlerBodyImports(
    bodyStr,
    stripLiterals(spellMarkers(body.join("\n"))),
    contexts,
    usingMikro,
    resourceHelperByModule,
    apiHelpers,
  );
  const imports: string[] = ["// Auto-generated.  Do not edit by hand."];
  // The library names a model type can also take (`DomainError`,
  // `NodePgDatabase`, `DomainEventDispatcher`, …) are referenced through their
  // symbols, so the module finalizer imports them under an alias beside a
  // same-named domain type; only the names no model type can take are
  // imported by hand.
  imports.push(
    tsImportSlot(barrel("ids")),
    ...(/\bdeferredDispatcher\(/.test(bodyStr)
      ? [EVENTS_WITH_DEFERRED.replace(", type DomainEventDispatcher", "")]
      : []),
    ...(/\bEvents\./.test(bodyStr) ? [EVENTS_NAMESPACE] : []),
    // The database handle's type is a symbol too; only the schema slot stays.
    ...dbImports(usingMikro).filter((l) => !l.startsWith("import type {")),
    ...bodyImports.aggs,
    ...bodyImports.repos,
    ...bodyImports.valueObjects,
    ...bodyImports.services,
    ...bodyImports.resources,
  );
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
  const request = (e: DispatchBlock): string => `{ type: "${e.record}"; record: ${e.record} }`;
  const named = entries.flatMap((e) => [e.fn, `type ${e.record}`]).sort();
  const imports = [
    "// Auto-generated.  Do not edit by hand.",
    `import type { DomainEventDispatcher } from "${barrel("events")}";`,
    ...dbImports(usingMikro),
    `import { ${named.join(", ")} } from "${dispatchModule(ctx.name)}";`,
  ];
  const db = usingMikro ? TT.EntityManager : `NodePgDatabase<typeof ${TT.schema}>`;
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
    out.push(`  ${e.record}: Awaited<ReturnType<typeof ${e.fn}>>;`);
  }
  out.push("};", "");
  out.push(
    `export async function send<R extends BusRequest>(db: ${DB}, events: DomainEventDispatcher, request: R${user}): Promise<${results}[R["type"]]> {`,
  );
  out.push(`  const bus: BusRequest = request;`);
  out.push(`  const tag = bus.type;`);
  out.push(`  switch (tag) {`);
  for (const e of entries) {
    out.push(
      `    case "${e.record}":`,
      `      return (await ${e.fn}(db, events, bus.record${e.usesUser ? ", currentUser" : ""})) as ${results}[R["type"]];`,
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

/** The database handle's type imports: the `db` parameter's type, and the
 *  schema its `typeof` names (an inline audited op-call's row also inserts
 *  through a schema table, which makes it a value import). */
function dbImports(usingMikro: boolean): string[] {
  return usingMikro
    ? []
    : [
        'import type { NodePgDatabase } from "drizzle-orm/node-postgres";',
        tsImportSlot(barrel("schema")),
      ];
}

/** The import lines a module holding handler bodies derives from what the
 *  body text references, by group, so a routes module and a dispatch module
 *  order them as their own header needs. */
interface BodyImports {
  errors: string[];
  events: string[];
  db: string[];
  aggs: string[];
  repos: string[];
  valueObjects: string[];
  services: string[];
  resources: string[];
}

/** The events-barrel imports a module holding handler bodies writes. */
const EVENTS_WITH_DEFERRED = `import { deferredDispatcher, type DomainEventDispatcher } from "${barrel("events")}";`;
const EVENTS_TYPE_ONLY = `import type { DomainEventDispatcher } from "${barrel("events")}";`;
const EVENTS_NAMESPACE = `import type * as Events from "${barrel("events")}";`;

export function handlerBodyImports(
  bodyStr: string,
  /** The body with its symbols spelled: the names a model type can also take
   *  are referenced through their symbols (`ts-symbols.ts`). */
  symbolStr: string,
  contexts: readonly EnrichedBoundedContextIR[],
  usingMikro: boolean,
  resourceHelperByModule: ReadonlyMap<string, ReadonlySet<string>>,
  apiHelpers: ReadonlySet<string>,
): BodyImports {
  const hasRef = (name: string): boolean => new RegExp(`\\b${name}\\b`).test(bodyStr);
  const allAggNames = contexts.flatMap((c) => c.aggregates.map((a) => a.name));
  const aggsReferenced = allAggNames.filter((n) =>
    new RegExp(`\\bnew\\s+${n}\\(|\\b${n}\\.\\w`).test(bodyStr),
  );
  const reposReferenced = allAggNames.filter((n) =>
    new RegExp(`\\bnew\\s+${n}Repository\\(`).test(bodyStr),
  );
  const voEnumNames = contexts.flatMap((c) => [
    ...valueObjectPool(c).map((v) => v.name),
    ...enumPool(c).map((e) => e.name),
  ]);
  const voEnumReferenced = [...new Set(voEnumNames)].filter(hasRef);
  const errorClasses = [
    "DomainError",
    "AggregateNotFoundError",
    "DisallowedError",
    "ForbiddenError",
    "ExternHandlerError",
    "NotImplementedError",
    "ConcurrencyError",
    "SavePreconditionError",
    "ReferencedInUseError",
  ].filter((name) => new RegExp(`\\b${name}\\b`).test(symbolStr));
  const out: BodyImports = {
    errors: [],
    events: [],
    db: [],
    aggs: [],
    repos: [],
    valueObjects: [],
    services: [],
    resources: [],
  };
  if (errorClasses.length > 0) {
    out.errors.push(`import { ${errorClasses.join(", ")} } from "${NODE_MODULES.errors}";`);
  }
  // An expected-failure handler buffers its aggregate events
  // (`deferredDispatcher`) and may collect workflow emits (`Events.`).
  const usesDeferred = /\bdeferredDispatcher\(/.test(bodyStr);
  const withDeferred = EVENTS_WITH_DEFERRED;
  const typeOnly = EVENTS_TYPE_ONLY;
  const eventsNsLine = EVENTS_NAMESPACE;
  const eventsNs = /\bEvents\./.test(bodyStr) ? `\n${eventsNsLine}` : "";
  out.events.push(`${usesDeferred ? withDeferred : typeOnly}${eventsNs}`);
  out.db.push(...dbImports(usingMikro));
  for (const aggName of [...new Set(aggsReferenced)]) {
    out.aggs.push(`import { ${aggName} } from "${aggregateModule(aggName)}";`);
  }
  for (const aggName of [...new Set(reposReferenced)]) {
    out.repos.push(`import { ${aggName}Repository } from "${repositoryModule(aggName)}";`);
  }
  if (voEnumReferenced.length > 0) {
    out.valueObjects.push(
      `import { ${voEnumReferenced.join(", ")} } from "${barrel("value-objects")}";`,
    );
  }
  // Domain-service namespaces a handler body calls (`Registration.…`), imported
  // from the generated `domain/services.ts`.
  const servicesReferenced = [
    ...new Set(contexts.flatMap((c) => c.domainServices.map((sv) => sv.name))),
  ].filter((n) => new RegExp(`\\b${n}\\.\\w`).test(bodyStr));
  if (servicesReferenced.length > 0) {
    out.services.push(
      `import { ${servicesReferenced.sort().join(", ")} } from "${barrel("services")}";`,
    );
  }
  // Resource-op verb helpers, grouped by client module, one named import per
  // (resource, verb) the handler bodies actually call.
  for (const [mod, helpers] of [...resourceHelperByModule].sort(([a], [b]) => (a < b ? -1 : 1))) {
    out.resources.push(`import { ${[...helpers].sort().join(", ")} } from "${mod}";`);
  }
  if (apiHelpers.size > 0) {
    out.resources.push(
      `import { ${[...apiHelpers].sort().join(", ")} } from "${resourceModule("api-clients")}";`,
    );
  }
  return out;
}
