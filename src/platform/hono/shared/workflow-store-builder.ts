// The workflow instances' row store — `host/workflows.store.ts`.
//
// The only module that reads or writes an instance: a saga's state row, or the
// event stream an event-sourced workflow folds.  Two openers per workflow:
//
//   openFulfilmentInstances(db, caller).all() / .get(id)     // what a caller may read
//   openFulfilmentRun(db, caller).load(key) / .save(state)   // the one a body works on
//   openLedgerRun(db, caller).load(key) / .append(key, …)    // … of an event-sourced one
//
// Under a tenancy an instance belongs to the tenant that started it
// (`workflowInstanceRowScope`), and both openers take the scope of whoever runs
// them.  The tenant is part of an instance's key and never leaves the store: no
// state or row a caller holds has it, so a body cannot write another tenant's
// instance.  Without a tenancy neither opener takes a scope.
//
// A run's `load` holds the instance until the body's transaction ends, so two
// reactions of one instance take turns: a body computes from what it loaded, and
// without the turn the later save drops the earlier reaction's, or the later
// append meets a version already taken.  The turn is an advisory lock, because an
// instance not started yet has no row or event to lock.
// A request start holds its transaction from the load too (`workflowWritePoint`),
// so it takes its turn with the reactions.
//
// Every read (`all`, `get`, `load`) answers the state a body computes with, a
// `money` as a `Decimal` and a value object as itself, for a state row and a stream
// alike; the instance's serializer takes exactly this.

import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { DOMAIN_NAMES, tsTableConst } from "../../../generator/_symbols/plan.js";
import {
  eventRowClassOf,
  mikroWorkflowRowClass,
} from "../../../generator/typescript/emit/mikroorm.js";
import { authModule, barrel, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { STORE_WORK } from "../../../generator/typescript/open-repository.js";
import { renderTsType } from "../../../generator/typescript/render-expr.js";
import {
  hydrateFieldExpr,
  storedUnlikeDomain,
} from "../../../generator/typescript/repository-find-hydrate.js";
import { projectFieldEntries } from "../../../generator/typescript/repository-save-builder.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { hasStateRow } from "../../../ir/plan/index.js";
import {
  INSTANCE_NO_TENANT,
  INSTANCE_UNKNOWN_TENANT,
  type WorkflowInstanceRowScope,
  workflowInstanceRowScope,
} from "../../../ir/plan/route-scope.js";
import type {
  BoundedContextIR,
  EnrichedBoundedContextIR,
  FieldIR,
  WorkflowIR,
} from "../../../ir/types/loom-ir.js";
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { lines } from "../../../util/code-builder.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { WORK } from "./body-frame.js";
import {
  emitWorkflowFoldHelpers,
  emitWorkflowStreamSerializers,
  esHelperNames,
  stateTypeName,
} from "./workflow-eventsourced-builder.js";

const N = DOMAIN_NAMES.ts;

/** Who a store is opened for. */
const STORE_CALLER = refType(tsNamed(authModule("callers"), "StoreCaller"));

const storeName = (name: string): string => ref(tsNamed(NODE_MODULES.workflowStore, name));
const instancesOpener = (wf: { name: string }): string => `open${N.type(wf.name)}Instances`;
const runOpener = (wf: { name: string }): string => `open${N.type(wf.name)}Run`;

/** `open<W>Instances(work)`: the instances the caller of `work` may read. */
export const openWorkflowInstances = (wf: WorkflowIR, work = WORK): string =>
  `${storeName(instancesOpener(wf))}(${work})`;

/** `open<W>Run(work)`: the instances a body works on, in the tenant it runs in. */
export const openWorkflowRun = (wf: WorkflowIR): string => `${storeName(runOpener(wf))}(${WORK})`;

/** The type of the state a body reads and assigns, `<W>State`. */
export const workflowStateType = (wf: WorkflowIR): string =>
  refType(tsNamed(NODE_MODULES.workflowStore, stateTypeName(wf)));

export interface WorkflowStoreArgs {
  readonly usingMikro: boolean;
  /** The context a workflow's stream belongs to, when `ctx` merges several. */
  readonly streamContextOf?: (workflow: string) => string | undefined;
  /** The workflow's database, on a deployable keeping state in several. */
  readonly databaseOf: (wf: WorkflowIR) => string | undefined;
}

/** `host/workflows.store.ts`, or undefined where no workflow keeps an instance. */
export function buildWorkflowStoreFile(
  ctx: EnrichedBoundedContextIR,
  args: WorkflowStoreArgs,
): string | undefined {
  const kept = ctx.workflows.filter((wf) => !!wf.correlationField);
  if (kept.length === 0) return undefined;
  const streams = kept.some((wf) => wf.eventSourced);
  const body = [
    ...(kept.some((wf) => workflowInstanceRowScope(wf)) ? [...tenantLines(), ""] : []),
    ...holdLines(args.usingMikro),
    "",
    ...(streams ? [...emitWorkflowStreamSerializers(ctx), ""] : []),
    ...kept.flatMap((wf) => [
      ...eachOn(wf.eventSourced ? streamStore(wf, ctx, args) : rowStore(wf, ctx, args)),
      "",
    ]),
  ];
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    ...handImports(body.join("\n"), ctx, args),
    "",
    ...body,
  );
}

/** The imports of the names the fold helpers spell bare. */
function handImports(
  body: string,
  ctx: EnrichedBoundedContextIR,
  { usingMikro, streamContextOf }: WorkflowStoreArgs,
): string[] {
  const code = blankTsLiterals(body);
  // A model type may share the name of one the store declares (`TabStored`).
  const names = (all: readonly string[]): string[] =>
    [...new Set(all)].filter(
      (n) =>
        new RegExp(`(?<![.\\w])${n}\\b`).test(code) &&
        !new RegExp(`^export type ${n} =`, "m").test(code),
    );
  const from = (module: string, found: readonly string[]): string[] =>
    found.length > 0 ? [`import { ${found.join(", ")} } from "${module}";`] : [];
  return [
    tsImportSlot(barrel("ids")),
    ...(/\bEvents\.\w/.test(code) ? [`import type * as Events from "${barrel("events")}";`] : []),
    ...from(
      barrel("value-objects"),
      names([...valueObjectPool(ctx), ...enumPool(ctx)].map((d) => d.name)),
    ),
    ...(usingMikro
      ? from(barrel("entities"), [
          ...names(ctx.workflows.filter(hasStateRow).map(mikroWorkflowRowClass)),
          ...names(
            ctx.workflows.map((w) => eventRowClassOf(streamContextOf?.(w.name) ?? ctx.name)),
          ),
        ])
      : [
          ...from(
            "drizzle-orm",
            ["and", "eq"].filter((n) => new RegExp(`(?<![.\\w])${n}\\(`).test(code)),
          ),
          `import * as schema from "${barrel("schema")}";`,
        ]),
  ];
}

/** The tenant a caller works in, as an instance stores it. */
function tenantLines(): string[] {
  return [
    "/** The tenant `within` works in.  An instance no tenant started, by a shared",
    " *  event or a timer, holds the empty name. */",
    `function tenantOf(within: ${STORE_CALLER}): string {`,
    `  return within.tenant ?? ${JSON.stringify(INSTANCE_NO_TENANT)};`,
    "}",
  ];
}

/** `holdInstance(conn, …)`: wait for the instance and keep it to the end of the
 *  transaction. */
function holdLines(usingMikro: boolean): string[] {
  return [
    "/** Wait until no other transaction works on the instance these name, and hold it",
    " *  until this one ends. */",
    `async function holdInstance(conn: ${realHandle(usingMikro)}, ...name: string[]): Promise<void> {`,
    usingMikro
      ? `  await conn.execute("select pg_advisory_xact_lock(hashtextextended(?, 0))", [JSON.stringify(name)]);`
      : `  await conn.execute(${T.sql}\`select pg_advisory_xact_lock(hashtextextended(\${JSON.stringify(name)}, 0))\`);`,
    "}",
  ];
}

const holdLine = (wf: WorkflowIR, scoped: boolean): string =>
  `      await holdInstance(conn, ${JSON.stringify(wf.name)}, ${scoped ? "tenant, " : ""}key);`;

const realHandle = (usingMikro: boolean): string =>
  usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof schema>`;

/** The opened store's `on`: one call to the database, on the workflow's own.  An
 *  `EntityManager` answers a row it has loaded before from memory: on a fork of its own
 *  a call reads what is stored, still in the caller's transaction. */
function onLines(wf: WorkflowIR, { usingMikro, databaseOf }: WorkflowStoreArgs): string[] {
  const database = databaseOf(wf);
  const there = database === undefined ? "work" : `work.on(${JSON.stringify(database)})`;
  const conn = `${T.sqlOf}<${realHandle(usingMikro)}>(db)${usingMikro ? ".fork({ keepTransactionContext: true })" : ""}`;
  return [
    `  const on = <R>(call: (conn: ${realHandle(usingMikro)}) => Promise<R>): Promise<R> =>`,
    `    ${there}.run(async (db) => call(${conn}));`,
  ];
}

/** A rendered store whose members run on `conn`, each in a call of its own. */
function eachOn(store: readonly string[]): string[] {
  const out: string[] = [];
  let member = false;
  for (const line of store.flatMap((l) => l.split("\n"))) {
    if (/^ {4}(?:async )?\w+\(.*\{$/.test(line)) {
      member = true;
      out.push(line.replace(/^ {4}async /, "    "), "      return on(async (conn) => {");
    } else if (member && line === "    },") {
      member = false;
      out.push("      });", line);
    } else out.push(member && line !== "" ? `  ${line}` : line);
  }
  return out;
}

/** The tenants whose instances a caller reads, their own first: nobody reads a row
 *  whose tenant is unknown, and a tenant-less one only through a header gate on token
 *  permissions. */
function readableTenants(scope: WorkflowInstanceRowScope): string {
  const none = JSON.stringify(INSTANCE_NO_TENANT);
  const unknown = JSON.stringify(INSTANCE_UNKNOWN_TENANT);
  return scope.tenantlessReadable
    ? `  const tenants = [tenantOf(caller), ${none}].filter((o) => o !== ${unknown});`
    : `  const tenants = [tenantOf(caller)].filter((o) => o !== ${none} && o !== ${unknown});`;
}

/** An instance belongs to its starter's tenant, so nobody has none
 *  (`loom.anonymous-route-tenant-data` refuses such a start). */
const callerLine = `  const { caller } = work;\n  ${T.userOf}(caller);`;

function instancesHead(
  wf: WorkflowIR,
  scope: WorkflowInstanceRowScope | undefined,
  args: WorkflowStoreArgs,
): string[] {
  return [
    `/** The ${wf.name} instances${scope ? ` the caller of \`work\` may read: its tenant's own${scope.tenantlessReadable ? ", and those no tenant started" : ""}` : ""}. */`,
    `export function ${instancesOpener(wf)}(work: ${STORE_WORK}) {`,
    ...onLines(wf, args),
    ...(scope ? [callerLine, readableTenants(scope)] : []),
    "  return {",
  ];
}

function runHead(
  wf: WorkflowIR,
  scope: WorkflowInstanceRowScope | undefined,
  args: WorkflowStoreArgs,
): string[] {
  return [
    `/** The ${wf.name} instances a body works on${scope ? ", in the tenant the caller works in" : ""}. */`,
    `export function ${runOpener(wf)}(work: ${STORE_WORK}) {`,
    ...onLines(wf, args),
    ...(scope ? [callerLine, "  const tenant = tenantOf(caller);"] : []),
    "  return {",
  ];
}

const PREDATES = [
  "    /** An instance of `key` from before instances had a tenant is stored.  Nobody",
  "     *  resumes it. */",
  "    async predatesTenants(key: string): Promise<boolean> {",
];

// ---------------------------------------------------------------------------
// An event-sourced workflow: its instance is a stream
// ---------------------------------------------------------------------------

function streamStore(
  wf: WorkflowIR,
  ctx: EnrichedBoundedContextIR,
  args: WorkflowStoreArgs,
): string[] {
  const { usingMikro, streamContextOf } = args;
  const scope = workflowInstanceRowScope(wf);
  const h = esHelperNames(wf);
  const state = stateTypeName(wf);
  const helpers = emitWorkflowFoldHelpers(wf, ctx, {
    usingMikro,
    ...(streamContextOf ? { resolveStreamContext: streamContextOf } : {}),
  }).map((l) => (l === `type ${state} = {` ? `export ${l}` : l));
  // Asked only by a reaction, so the helper exists only where there is one.
  const asksUnscoped = helpers.some((l) => l.startsWith(`async function ${h.hasUnscoped}(`));
  return [
    ...helpers,
    "",
    ...(wf.instanceWireShape
      ? [
          ...instancesHead(wf, scope, args),
          `    all(): Promise<${state}[]> {`,
          `      return ${h.loadAll}(conn${scope ? ", tenants" : ""});`,
          "    },",
          `    async get(key: string): Promise<${state} | undefined> {`,
          ...(scope
            ? [
                "      for (const tenant of tenants) {",
                `        const stream = await ${h.load}(conn, key, tenant);`,
                `        if (stream.length > 0) return ${h.fold}(key, stream);`,
                "      }",
                "      return undefined;",
              ]
            : [
                `      const stream = await ${h.load}(conn, key);`,
                `      return stream.length > 0 ? ${h.fold}(key, stream) : undefined;`,
              ]),
          "    },",
          "  };",
          "}",
          "",
        ]
      : []),
    ...runHead(wf, scope, args),
    "    /** The state `key`'s stream folds to; `started` is false for an empty one. */",
    `    async load(key: string): Promise<{ state: ${state}; started: boolean }> {`,
    holdLine(wf, scope !== undefined),
    `      const stream = await ${h.load}(conn, key${scope ? ", tenant" : ""});`,
    `      return { state: ${h.fold}(key, stream), started: stream.length > 0 };`,
    "    },",
    ...(asksUnscoped ? [...PREDATES, `      return ${h.hasUnscoped}(conn, key);`, "    },"] : []),
    "    /** Append those of `events` this workflow folds. */",
    "    async append(key: string, events: Events.DomainEvent[]): Promise<void> {",
    `      await ${h.append}(conn, key, events.filter((e) => ${h.foldedSet}.has(e.type))${scope ? ", tenant" : ""});`,
    "    },",
    "  };",
    "}",
  ];
}

// ---------------------------------------------------------------------------
// A state-based workflow: its instance is a row
// ---------------------------------------------------------------------------

/** The state fields the store converts as it loads and saves a row. */
export function codecStateFields(wf: WorkflowIR, ctx: BoundedContextIR): FieldIR[] {
  return (wf.stateFields ?? []).filter(
    (f) => f.name !== wf.correlationField && storedUnlikeDomain(f.type, ctx),
  );
}

/** The type of a converted field in a body: absent is `null`, as in an aggregate. */
const inBodyType = (f: FieldIR): string =>
  f.type.kind === "optional"
    ? `${renderTsType(f.type.inner)} | null`
    : `${renderTsType(f.type)}${f.optional ? " | null" : ""}`;

function rowStore(
  wf: WorkflowIR,
  ctx: EnrichedBoundedContextIR,
  args: WorkflowStoreArgs,
): string[] {
  const { usingMikro } = args;
  const state = stateTypeName(wf);
  const table = `schema.${tsTableConst(wf.name)}`;
  const rowClass = mikroWorkflowRowClass(wf);
  const corr = wf.correlationField as string;
  const scope = workflowInstanceRowScope(wf);
  const tenant = scope?.field;
  // Converted at the store's boundary exactly as a repository converts an
  // aggregate's row; the stored leaves of a value object are no state of a body.
  const codec = codecStateFields(wf, ctx);
  const stored = codec.flatMap((f) => projectFieldEntries(f, "state", ctx));
  const hidden = [...(tenant ? [tenant] : []), ...stored.map((e) => e.fieldName)]
    .map((f) => JSON.stringify(f))
    .join(" | ");
  const less = (row: string, names: string): string =>
    names === "" ? row : `Omit<${row}, ${names}>`;
  // What an insert may leave out is optional on the drizzle type already; the
  // row class declares every column.
  const inserted = usingMikro
    ? `{ [K in keyof ${rowClass} as null extends ${rowClass}[K] ? never : K]: ${rowClass}[K] } & { [K in keyof ${rowClass} as null extends ${rowClass}[K] ? K : never]?: ${rowClass}[K] }`
    : `typeof ${table}.$inferInsert`;
  const domain =
    codec.length > 0 ? ` & { ${codec.map((f) => `${f.name}: ${inBodyType(f)}`).join("; ")} }` : "";
  const own = scope ? [`const { ${tenant}: _tenant, ...own } = row;`] : [];
  const kept = scope ? "own" : usingMikro ? "{ ...row }" : "row";

  const read = (where: string, mikro: string, orderBy = ""): string[] =>
    usingMikro
      ? [`const row = await conn.findOne(${rowClass}, ${mikro});`]
      : [`const [row] = await conn.select().from(${table}).where(${where})${orderBy}.limit(1);`];
  const byKey = `${T.eq}(${table}.${corr}, key)`;
  const at = (value: string): [string, string] =>
    scope
      ? [
          `${T.and}(${byKey}, ${T.eq}(${table}.${tenant}, ${value}))`,
          `{ ${corr}: key, ${tenant}: ${value} }`,
        ]
      : [byKey, `{ ${corr}: key }`];

  const list = usingMikro
    ? `await conn.find(${rowClass}, {${scope ? ` ${tenant}: { $in: tenants } ` : ""}})`
    : `await conn.select().from(${table})${scope ? `.where(${T.inArray}(${table}.${tenant}, tenants))` : ""}`;
  // What every read answers for a `row` it found: the state a body computes with.
  const fromRow = codec.map((f) => `${f.name}: ${hydrateFieldExpr(f, "row", ctx)}`).join(", ");
  const inState = fromRow === "" ? kept : `{ ...${scope ? "own" : "row"}, ${fromRow} }`;
  const instances = !wf.instanceWireShape
    ? []
    : [
        ...instancesHead(wf, scope, args),
        `    async all(): Promise<${state}[]> {`,
        `      const rows = ${list};`,
        ...(scope
          ? [
              "      return rows.map((row) => {",
              ...own.map((l) => `        ${l}`),
              `        return ${inState};`,
              "      });",
            ]
          : [
              inState === "row"
                ? "      return rows;"
                : `      return rows.map((row) => (${inState}));`,
            ]),
        "    },",
        `    async get(key: string): Promise<${state} | undefined> {`,
        // A key can name the caller's own instance and a tenant-less one; the
        // empty name sorts last.
        ...(scope && usingMikro
          ? [
              `      const [row] = await conn.find(${rowClass}, { ${corr}: key, ${tenant}: { $in: tenants } }, { orderBy: { ${tenant}: "desc" }, limit: 1 });`,
            ]
          : read(
              scope ? `${T.and}(${byKey}, ${T.inArray}(${table}.${tenant}, tenants))` : byKey,
              at("")[1],
              scope ? `.orderBy(${T.desc}(${table}.${tenant}))` : "",
            ).map((l) => `      ${l}`)),
        "      if (!row) return undefined;",
        ...own.map((l) => `      ${l}`),
        `      return ${inState};`,
        "    },",
        "  };",
        "}",
        "",
      ];

  // A value object's own name is no column.
  const objects = codec.map((f) => f.name).filter((n) => !stored.some((e) => e.fieldName === n));
  const toRow = [
    objects.length > 0 ? "...rest" : "...state",
    ...stored.map((e) => `${e.fieldName}: ${e.expr}`),
    ...(tenant ? [`${tenant}: tenant`] : []),
  ].join(", ");
  const target = scope ? `[${table}.${tenant}, ${table}.${corr}]` : `${table}.${corr}`;
  return [
    `export type ${state} = ${less(inserted, hidden)}${domain};`,
    ...instances,
    ...runHead(wf, scope, args),
    `    async load(key: string): Promise<${state} | undefined> {`,
    holdLine(wf, scope !== undefined),
    ...read(...at("tenant")).map((l) => `      ${l}`),
    "      if (!row) return undefined;",
    ...own.map((l) => `      ${l}`),
    `      return ${inState};`,
    "    },",
    ...(scope
      ? [
          ...PREDATES,
          ...read(...at(JSON.stringify(INSTANCE_UNKNOWN_TENANT))).map((l) => `      ${l}`),
          `      return row !== ${usingMikro ? "null" : "undefined"};`,
          "    },",
        ]
      : []),
    `    async save(state: ${state}): Promise<void> {`,
    ...(objects.length > 0
      ? [`      const { ${objects.map((n) => `${n}: _${n}`).join(", ")}, ...rest } = state;`]
      : []),
    `      const row = { ${toRow} };`,
    usingMikro
      ? `      await conn.upsert(${rowClass}, row);`
      : `      await conn.insert(${table}).values(row).onConflictDoUpdate({ target: ${target}, set: row });`,
    "    },",
    "  };",
    "}",
  ];
}
