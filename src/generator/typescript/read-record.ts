// Read audit on node (`observe onRead | onDisclose`).
//
// The serializer of an observed aggregate names the row it serializes, with the
// tagged values that passed their masks:
//
//   export function visitWire(root: Visit, currentUser: User | null, served: ServedRows) {
//     const body = wire({ … });
//     served.add(recordWardsReads, { shape: "Visit", id: root.id, … });
//     return body;
//   }
//
// Only `recordingReads` hands out a `ServedRows` (`kit/node/platform/recording-reads.ts`),
// so an exit that answers the row wraps its serializer call in one
// (`recordedAnswer`), and one that does not fails `tsc`.  What the observers
// write is one function per context, `<context>/read-recorder.ts`.
//
// What an answer can disclose, and whose data it is, is the plan's
// (`src/ir/plan/disclosures.ts`).  Whether a field was disclosed is its mask's
// answer, asked as the serializer asks it (`maskPasses`), never the value's: an
// empty field that passed its mask tells the reader there is nothing.

import { auditRowTenant } from "../../ir/plan/audit-snapshot.js";
import { type DisclosedField, recordedRow } from "../../ir/plan/disclosures.js";
import {
  hasReadObservers,
  type ReadObserverReach,
  readObserverAppendTargets,
  readObserverReach,
} from "../../ir/plan/read-observers.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EntityPartIR,
  ExprIR,
  ReadObserverIR,
} from "../../ir/types/loom-ir.js";
import { exprUsesCurrentUser, stmtUsesCurrentUser } from "../../ir/types/loom-ir.js";
import {
  responseMaskPlan,
  responseWireFor,
  type WireMaskPlan,
} from "../../ir/util/response-wire.js";
import { walkStmtsDeep } from "../../ir/util/walk.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import { lines } from "../../util/code-builder.js";
import { upperFirst } from "../../util/naming.js";
import { ref } from "../_imports/symbol.js";
import { refType, tsNamed } from "../_imports/ts.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import {
  aggregateModule,
  barrel,
  contextModules,
  NODE_MODULES,
  obsModule,
  repositoryModule,
} from "./layout.js";
import { domainTypeRef, renderModuleExpr } from "./render-module-expr.js";
import { OBSERVER_APPENDED, renderTsStatements } from "./render-stmt.js";
import { maskPasses } from "./repository-wire-builder.js";
import { T, TT } from "./ts-symbols.js";

const N = DOMAIN_NAMES.ts;
const kit = (name: string): string => ref(tsNamed(NODE_MODULES.recordingReads, name));
const kitType = (name: string): string => refType(tsNamed(NODE_MODULES.recordingReads, name));

/** The serializer's parameter, and what an exit binds for it. */
const SERVED = "__served";

/** Whether the serializer of `agg` takes the rows its answer holds. */
export const recordsRow = (agg: AggregateIR, ctx: BoundedContextIR): boolean =>
  hasReadObservers(ctx) && recordedRow(agg, ctx) !== undefined;

const recorderName = (ctx: string): string => `record${upperFirst(ctx)}Reads`;

// ---------------------------------------------------------------------------
// The serializer's half
// ---------------------------------------------------------------------------

/** `, served: ServedRows` for the serializer of an observed aggregate. */
export const servedParam = (): string => `, ${SERVED}: ${kitType("ServedRows")}`;

/** The statement that names the row `root`, serialized as `body`. */
export function servedRowLines(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  /** The serializer's parameter. */
  root: string,
): string[] {
  const row = recordedRow(agg, ctx);
  if (!row) return [];
  const tenant = auditRowTenant(agg);
  const plan = responseMaskPlan(ctx.payloads, agg, agg.parts);
  const disclosed = row.fields.flatMap((f) =>
    f.members.map((m) => disclosure(f, m, agg, plan, root)),
  );
  const fields = responseWireFor(ctx.payloads, agg).map(({ name }) =>
    unlessHidden(name, plan, JSON.stringify(name)),
  );
  return [
    `  ${SERVED}.add(${ref(tsNamed(contextModules(ctx.name).readRecorder, recorderName(ctx.name)))}, {`,
    `    shape: ${JSON.stringify(agg.name)},`,
    `    id: ${root}.id as string,`,
    `    fields: [${fields.join(", ")}],`,
    `    disclosed: [${disclosed.length > 0 ? `\n${disclosed.map((d) => `      ${d},\n`).join("")}    ` : ""}],`,
    ...(tenant === undefined
      ? []
      : [
          `    tenant: ${tenant.kind === "self" ? `${root}.id as string` : `${root}.${N.prop(tenant.field)}`},`,
        ]),
    "  });",
  ];
}

/** The list element `item`, present where the mask on `name` lets the caller
 *  read it. */
function unlessHidden(name: string, plan: WireMaskPlan | undefined, item: string): string {
  const mask = plan?.fields.find((f) => f.name === name);
  return mask ? `...(${maskPasses(mask.pred)} ? [${item}] : [])` : item;
}

/** What the served member `member` of `root` discloses of `f`, as elements of a
 *  list: one per row of a contained part on the way. */
function disclosure(
  f: DisclosedField,
  member: string,
  agg: AggregateIR,
  plan: WireMaskPlan | undefined,
  root: string,
): string {
  const steps = member.split(".");
  const leaf = steps.pop()!;
  const spell = (
    row: string,
    holder: AggregateIR | EntityPartIR,
    masks: WireMaskPlan | undefined,
    rest: readonly string[],
  ): string => {
    const [step, ...more] = rest;
    if (step === undefined) {
      const of = subject(f, row, holder, agg, root);
      const item = `${kit("disclosed")}(${JSON.stringify(f.field)}, ${JSON.stringify(f.tags)}, ${of})`;
      return unlessHidden(leaf, masks, item);
    }
    const c = holder.contains.find((x) => x.name === step);
    const part = agg.parts.find((p) => p.name === c?.partName);
    if (!c || !part) throw new Error(`internal: '${agg.name}' serves no part at '${member}'`);
    const at = `${row}.${N.prop(step)}`;
    const below = masks?.nested.find((n) => n.name === step)?.plan;
    if (!c.collection) return `...(${at} == null ? [] : [${spell(at, part, below, more)}])`;
    const each = `p${steps.length - rest.length}`;
    return `...${at}.flatMap((${each}) => [${spell(each, part, below, more)}])`;
  };
  return spell(root, agg, plan, steps);
}

/** `["Patient", id]`: the row the value is about.  A reference that names nobody
 *  leaves the row that holds the value. */
function subject(
  f: DisclosedField,
  row: string,
  holder: AggregateIR | EntityPartIR,
  agg: AggregateIR,
  root: string,
): string {
  const self = `[${JSON.stringify(agg.name)}, ${root}.id as string]`;
  if (f.subject?.kind !== "field") return self;
  const { field, type } = f.subject;
  const own = holder.fields.find((x) => x.name === field);
  const at = `${own ? row : root}.${N.prop(field)}`;
  const optional = (own ?? agg.fields.find((x) => x.name === field))?.optional === true;
  const named = `[${JSON.stringify(type)}, ${at} as string]`;
  return optional ? `${at} == null ? ${self} : ${named}` : named;
}

// ---------------------------------------------------------------------------
// The exit's half
// ---------------------------------------------------------------------------

/** The serializer's argument at an exit. */
export const servedArg = `, ${SERVED}`;

/** `answer`, a value whose serializers name the rows it holds, recorded before
 *  it is handed on.  An answer that names none stays as it is. */
export function recordedAnswer(answer: string, name: string, at: ReadsOn): string {
  if (!answer.includes(servedArg)) return answer;
  const handle = at === "transaction" ? "{ db: tx, events: __deferred }" : "{ db, events }";
  return `await ${kit("recordingReads")}(${handle}, ${JSON.stringify(name)}, async (${SERVED}) => ${answer})`;
}

/** Whether an exit answers inside the body's own transaction or on the
 *  request's handle. */
export type ReadsOn = "request" | "transaction";

// ---------------------------------------------------------------------------
// The recorder
// ---------------------------------------------------------------------------

const RAISED = "raised";

/** `<context>/read-recorder.ts`: what the read observers of `ctx` write for the
 *  rows of one answer, or null when it has none.  `auth`: the deployable signs
 *  callers in, so a read can have no person behind it. */
export function renderReadRecorder(ctx: BoundedContextIR, auth: boolean): string | null {
  if (!hasReadObservers(ctx)) return null;
  const reach = readObserverReach(ctx);
  const observers = reach.map((r) => r.observer);
  const targets = [...new Set(observers.flatMap(readObserverAppendTargets))];
  const usesUser = observers.some(
    (o) => (o.guard ? exprUsesCurrentUser(o.guard) : false) || o.body.some(stmtUsesCurrentUser),
  );
  const raises = observers.some(emits);
  // Under a tenancy an entry belongs to the tenant whose row it is about.
  const owner = ctx.aggregates.some(
    (a) => a.name === AUDIT_ENTRY_AGGREGATE && a.fields.some((f) => f.name === "tenantId"),
  )
    ? `row.tenant ?? ${ref(tsNamed(obsModule("command"), "auditFrame"))}().operatingTenant ?? ""`
    : undefined;
  const rowType = targets.map((t) => refType(tsNamed(aggregateModule(t), t))).join(" | ");
  const command = (name: string): string => ref(tsNamed(obsModule("command"), name));
  const body = reach
    .flatMap((r) => observerLines(r, owner))
    .map((l) => (l === "" ? l : `    ${l}`));
  const usesSchema = `${TT.NodePgDatabase}<typeof schema>`;
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    `import type * as schema from "${barrel("schema")}";`,
    "",
    "/** What the context's read observers write for the rows of one answer, before",
    " *  the answer goes out. */",
    `export const ${recorderName(ctx.name)}: ${kitType("Recorder")} = (at, name, rows) =>`,
    `  ${command("runRead")}(name, async () => {`,
    ...(auth
      ? [
          "    // A read nobody caused (a reaction, a fold) discloses nothing to anyone.",
          `    if (!${command("readByPerson")}()) return;`,
        ]
      : []),
    `    const db = at.db as ${usesSchema};`,
    `    const events = at.events as ${TT.DomainEventDispatcher};`,
    ...(usesUser ? [`    const currentUser = ${T.requireCurrentUser}();`] : []),
    ...(targets.length > 0 ? [`    const ${OBSERVER_APPENDED}: (${rowType})[] = [];`] : []),
    ...(raises
      ? [`    const ${RAISED}: ${refType(tsNamed(barrel("events"), "DomainEvent"))}[] = [];`]
      : []),
    "    for (const row of rows) {",
    ...body.map((l) => (l === "" ? l : `  ${l}`)),
    "    }",
    ...writeLines(targets, raises),
    "  });",
    "",
  );
}

/** Whether an observer raises an event. */
function emits(o: ReadObserverIR): boolean {
  let found = false;
  for (const s of o.body)
    walkStmtsDeep(s, (x) => {
      if (x.kind === "emit") found = true;
    });
  return found;
}

function observerLines(
  { observer, event, shapes }: ReadObserverReach,
  owner: string | undefined,
): string[] {
  const stmts = renderTsStatements(
    observer.body,
    false,
    { emitTrace: false, aggregate: "", op: "", raised: RAISED },
    { thisName: "this", typeName: domainTypeRef },
    owner,
  ).replace(/^ {4}/gm, "  ");
  const guarded = observer.guard
    ? [`  if (${guardOf(observer.guard)}) {`, stmts.replace(/^/gm, "  "), "  }"]
    : [stmts];
  const head =
    event === "read"
      ? "{\n  const served = row;"
      : `for (const group of ${kit("bySubject")}(row${observer.tags ? `, ${JSON.stringify(observer.tags)}` : ""})) {\n  const served = { shape: row.shape, id: row.id, ...group };`;
  const only =
    shapes === "every"
      ? ""
      : `if (${shapes.map((s) => `row.shape === ${JSON.stringify(s)}`).join(" || ")}) `;
  return [`${only}${head}`, ...guarded, "}"].join("\n").split("\n");
}

const guardOf = (e: ExprIR): string => renderModuleExpr(e, { thisName: "this" });

/** The write of what the observers left.  Audit entries alone are one INSERT.
 *  Any other row goes through its own save, and an event with the rows, so
 *  those share a transaction. */
function writeLines(targets: readonly string[], raises: boolean): string[] {
  const repo = (t: string): string => ref(tsNamed(repositoryModule(t), `${t}Repository`));
  const cls = (t: string): string => ref(tsNamed(aggregateModule(t), t));
  const rows = (t: string): string =>
    targets.length === 1
      ? OBSERVER_APPENDED
      : `${OBSERVER_APPENDED}.filter((r) => r instanceof ${cls(t)})`;
  const append = (on: string): string =>
    `await new ${repo(AUDIT_ENTRY_AGGREGATE)}(${on}, events).appendAll(${rows(AUDIT_ENTRY_AGGREGATE)});`;
  if (!raises && targets.every((t) => t === AUDIT_ENTRY_AGGREGATE))
    return targets.length > 0 ? [`    ${append("db")}`] : [];
  return [
    ...(raises ? [`    let after = ${RAISED};`] : []),
    "    await db.transaction(async (tx) => {",
    ...targets.map((t) =>
      t === AUDIT_ENTRY_AGGREGATE
        ? `      ${append("tx")}`
        : `      for (const row of ${rows(t)}) await new ${repo(t)}(tx, events).save(row);`,
    ),
    ...(raises
      ? [`      after = (await events.recordDurable?.(${RAISED}, tx)) ?? ${RAISED};`]
      : []),
    "    });",
    ...(raises ? ["    for (const event of after) await events.dispatch(event);"] : []),
  ];
}

/** The rows an `AuditEntryRepository` writes in one INSERT. */
export function appendAllMethodLines(row: string, table: string): string[] {
  return [
    `  /** Every entry in one INSERT.  An entry is written once, so none is looked up. */`,
    `  async appendAll(entries: readonly ${AUDIT_ENTRY_AGGREGATE}[]): Promise<void> {`,
    "    if (entries.length === 0) return;",
    `    await this.db.insert(${table}).values(entries.map((entry) => (${row})));`,
    "  }",
    "",
  ];
}
