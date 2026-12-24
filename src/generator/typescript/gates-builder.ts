// The gates module of one aggregate, `<context>/<agg>.gates.ts`: the generated
// functions a body acts on a row through (`kit/node/platform/row.ts`).
//
//   await newOrder(work, input)               the create gate, then the row
//   await shipOrder(work, order, "DHL")       an operation, gated or not: the row
//                                             the store's `save` takes, or
//                                             `{ row, result }` when it answers
//   await updateNote(work, note, { size: 3 }) the merge-patch update
//   await destroyOrder(work, order)           what the store's `remove` takes
//   await mayShipOrder(work)                  the gates that read no row, for an
//                                             entry that refuses before it loads
//
// All take the entry's `work` first (`kit/node/platform/work.ts`) and all are
// awaited, whether or not their gate needs it today: a gate the model gains
// changes no call.  A gate judges `work.caller`, and what it asks the database
// runs in the work's own transaction.
//
// The domain class keeps its signatures and never sees a principal.  A loaded
// row carries no operation, so a body, a hand-written one included, has no other
// way to run one.  The gates and their rungs come from the plan
// (`src/ir/plan/gate-ladder.ts`).

import { hasCreate } from "../../ir/enrich/wire-projection.js";
import {
  createLadder,
  destroyLadder,
  type GateCheck,
  ladderGates,
  operationLadder,
  rungReadsParam,
} from "../../ir/plan/gate-ladder.js";
import type {
  BoundedContextIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  OperationIR,
} from "../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { canonicalCreate, canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import { disallowedDetail } from "../../ir/util/denial-detail.js";
import { existsReadsIn } from "../../ir/util/in-app-exists.js";
import { isMergePatchUpdate } from "../../ir/util/merge-patch.js";
import {
  createBodyUsesCurrentUser,
  operationBodyUsesCurrentUser,
  type RequiresStmtIR,
} from "../../ir/util/op-gates.js";
import { enumPool, valueObjectPool } from "../../ir/util/reachable-types.js";
import { gateForAnyPrincipal } from "../../ir/util/row-scope.js";
import { lines } from "../../util/code-builder.js";
import { lowerFirst, upperFirst } from "../../util/naming.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { aggregateModule, barrel } from "./layout.js";
import { renderTsExpr, renderTsType } from "./render-expr.js";
import { T, TT } from "./ts-symbols.js";

const N = DOMAIN_NAMES.ts;

/** What the module calls its exports.  A caller reads the names from here. */
export interface GateNames {
  /** The row without a mark: what a loaded and a new one both are. */
  readonly readOnly: string;
  readonly loaded: string;
  /** The class instance and the loaded row at once: what a store hands out. */
  readonly stored: string;
  readonly changed: string;
  readonly fresh: string;
  readonly removed: string;
  readonly create: string;
  readonly destroy: string;
  readonly mayDestroy: string;
  /** Tells a row of the aggregate from any other value. */
  readonly is: string;
  /** Per operation: the function that runs it, its early check, its patch. */
  readonly operation: ReadonlyMap<
    string,
    { readonly run: string; readonly may: string; readonly patch: string }
  >;
}

/** The operations a body may run. */
const publicOperations = (agg: EnrichedAggregateIR): readonly OperationIR[] =>
  agg.operations.filter((op) => op.visibility === "public");

/** The model names a gate or a parameter spells plainly. */
const modelNames = (ctx: BoundedContextIR) => ({
  types: [...valueObjectPool(ctx), ...enumPool(ctx)].map((d) => d.name),
  services: (ctx.domainServices ?? []).map((s) => s.name),
});

/** The names of `agg`'s gates module.  A model may declare operations whose
 *  functions would meet (`ship` and `mayShip`), or a type the module imports
 *  (an enum `LoadedOrder`); the later one, the module's own, steps aside. */
export function gateNames(agg: EnrichedAggregateIR, ctx: BoundedContextIR): GateNames {
  const A = agg.name;
  const model = modelNames(ctx);
  const taken = new Set(["writable", "events", A, ...model.types, ...model.services]);
  const take = (name: string): string => {
    let free = name;
    while (taken.has(free)) free += "_";
    taken.add(free);
    return free;
  };
  const fixed = {
    readOnly: take(`ReadOnly${A}`),
    loaded: take(`Loaded${A}`),
    stored: take(`Stored${A}`),
    changed: take(`Changed${A}`),
    fresh: take(`New${A}`),
    removed: take(`Removed${A}`),
    create: take(`new${A}`),
    destroy: take(`destroy${A}`),
    mayDestroy: take(`mayDestroy${A}`),
    is: take(`is${A}`),
  };
  const ops = publicOperations(agg);
  const run = new Map(ops.map((op) => [op.name, take(`${lowerFirst(op.name)}${A}`)]));
  return {
    ...fixed,
    operation: new Map(
      ops.map((op) => [
        op.name,
        {
          run: run.get(op.name)!,
          may: take(`may${upperFirst(op.name)}${A}`),
          patch: take(`${A}${upperFirst(op.name)}`),
        },
      ]),
    ),
  };
}

/** The gates of one act on their rungs: `early` reads no row, so an entry runs
 *  it before the load too. */
interface Rungs {
  readonly early: readonly RequiresStmtIR[];
  readonly late: readonly RequiresStmtIR[];
}
const rungsOf = (ladder: readonly GateCheck[]): Rungs => ({
  early: ladderGates(ladder, "requires"),
  late: ladderGates(ladder, "row-requires"),
});

/** Whether evaluating one of `exprs` asks the database. */
const queries = (exprs: readonly ExprIR[]): boolean =>
  exprs.some((e) => existsReadsIn(e).length > 0);
const exprsOf = (gates: readonly RequiresStmtIR[]): ExprIR[] =>
  gates.map((g) => gateForAnyPrincipal(g.expr));
const readsUser = (gates: readonly RequiresStmtIR[]): boolean =>
  exprsOf(gates).some(exprUsesCurrentUser);

/** The names a function binds or calls beside the operation's own parameters. */
const FRAME = [
  "work",
  "_work",
  "db",
  "own",
  "patch",
  "onAllowed",
  "events",
  "writable",
  "input",
  "result",
  "gatedAsync",
  "ForbiddenError",
  "DisallowedError",
];

export function renderGatesModule(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  /** The context's database, on a deployable with several. */
  database?: string,
): string {
  const A = agg.name;
  const names = gateNames(agg, ctx);
  const own = N.binding(lowerFirst(A));
  const row = FRAME.includes(own) ? `${own}Row` : own;
  const held = `${names.loaded} | ${names.changed}`;
  const anyRow = `${held} | ${names.fresh}`;
  // No model name holds a `$`, so the type parameter hides none.
  const taken = "Row$";
  const acted = `${TT.Acted}<${taken}, ${names.fresh}, ${names.changed}>`;
  /** The work the act belongs to.  One that reads no user takes any caller's,
   *  one that is nobody included. */
  const frame = (readsUser: boolean, used: boolean): string =>
    `${used ? "work" : "_work"}: ${TT.HandedWork}<${readsUser ? `${TT.Actor}<${TT.User}>` : `${TT.Caller}<unknown>`}>`;
  /** `pred` as a condition.  One that asks the database runs as a store call of the
   *  work.  The handle is opaque here; the store the query opens takes it back as
   *  its own library's. */
  const on = database === undefined ? "" : `.on(${JSON.stringify(database)})`;
  const holds = (e: ExprIR, pred: string): string =>
    queries([e]) ? `(await ${T.own}(work)${on}.run(async (db) => ${pred}))` : pred;
  const { readOnly } = names;
  const ops = publicOperations(agg);
  const body: string[] = [];

  // A parameter that would shadow a name the function needs is bound with a
  // trailing underscore; callers pass it by position.
  const shadowing = new Set([...FRAME, row]);
  const local = (name: string): string =>
    shadowing.has(N.binding(name)) ? `${N.binding(name)}_` : N.binding(name);

  const check = (
    g: RequiresStmtIR,
    paramExpr: (name: string) => string,
    /** The act takes a patch: a masked field is judged only when it is sent. */
    patch = false,
  ): string => {
    const expr = gateForAnyPrincipal(g.expr);
    const pred = holds(
      expr,
      renderTsExpr(expr, {
        thisName: row,
        principalExpr: "work.caller.user",
        existsHandle: "db as never",
        paramExpr,
      }),
    );
    const sent =
      patch && g.maskWriteOf !== undefined
        ? `patch.${N.field(g.maskWriteOf)} !== undefined && `
        : "";
    // Widened: a refused claim would narrow the principal, and a later gate that
    // compares the claim to another literal would not compile (TS2367).
    return `if (${sent}!((${pred}) as boolean)) throw new ${T.ForbiddenError}(${JSON.stringify(`Forbidden: ${g.source}`)});`;
  };
  /** `may<Act><Agg>`: the early rung on its own. */
  const early = (
    name: string,
    gates: readonly RequiresStmtIR[],
    params: readonly string[],
  ): void => {
    if (gates.length === 0) return;
    const reads = readsUser(gates);
    const sig = [frame(reads, reads || queries(exprsOf(gates))), ...params];
    body.push(
      "",
      "/** What refuses before the row is loaded, so a refused caller cannot tell",
      " *  whether it exists.  The act checks it again. */",
      `export async function ${name}(${sig.join(", ")}): Promise<void> {`,
      ...gates.map((g) => `  ${check(g, local)}`),
      "}",
    );
  };

  body.push(
    `/** ${A} as a body holds it: everything to read, nothing to change. */`,
    `export type ${readOnly} = ${TT.ReadOnlyRow}<${A}, ${operationMembers(ops)}>;`,
    `export type ${names.loaded} = ${TT.Loaded}<${readOnly}>;`,
    "/** What the repository hands out: a body acts on it here, or calls it. */",
    `export type ${names.stored} = ${A} & ${names.loaded};`,
    `export type ${names.changed} = ${TT.Changed}<${readOnly}>;`,
    `export type ${names.fresh} = ${TT.New}<${readOnly}>;`,
    "",
    `export const ${names.is} = (value: unknown): value is ${names.loaded} => value instanceof ${A};`,
  );
  if (ops.length > 0) {
    body.push(`const writable = (${row}: ${anyRow}): ${A} => ${row} as unknown as ${A};`);
  }

  // An event-sourced aggregate has a factory only through its `create` action.
  const eventLogged = agg.persistedAs === "eventLog";
  if (eventLogged ? agg.creates?.[0] !== undefined : hasCreate(agg)) {
    const create = canonicalCreate(agg) ?? (eventLogged ? agg.creates?.[0] : undefined);
    const gates = ladderGates(createLadder(create), "requires");
    const passesUser = createBodyUsesCurrentUser(agg);
    // An input a request may leave out reaches the gate as null, as a row holds it.
    const optional = new Set(
      (create?.params ?? []).filter((p) => p.type.kind === "optional").map((p) => p.name),
    );
    const input = (name: string): string =>
      optional.has(name) ? `(input.${N.field(name)} ?? null)` : `input.${N.field(name)}`;
    body.push(
      "",
      `export async function ${names.create}(${[
        frame(readsUser(gates) || passesUser, gates.length > 0 || passesUser),
        `input: ${TT.CreateInput}<typeof ${A}>`,
      ].join(", ")}): Promise<${names.fresh}> {`,
      ...(gates.length > 0
        ? [
            // The one place that says a reaction's create runs no gate.
            `  if (work.caller.kind !== "reaction") {`,
            ...gates.map((g) => `    ${check(g, input)}`),
            "  }",
          ]
        : []),
      `  return ${A}.create(input${passesUser ? ", work.caller.user" : ""}) as unknown as ${names.fresh};`,
      "}",
    );
  }

  for (const op of ops) {
    const own = names.operation.get(op.name)!;
    const ladder = operationLadder(op, { readsIfMatch: false });
    const gates = rungsOf(ladder);
    const all = [...gates.early, ...gates.late];
    // A `when` that queries is not in the domain method, so it runs here.
    const state = op.when && queries([op.when]) ? op.when : undefined;
    const exprs = [...exprsOf(all), ...(state ? [state] : [])];
    const patch = isMergePatchUpdate(op);
    const passesUser = operationBodyUsesCurrentUser(op);
    const params = op.params.map((p) => `${local(p.name)}: ${renderTsType(p.type)}`);
    early(own.may, gates.early, rungReadsParam(ladder, "requires") ? params : []);
    if (patch) {
      body.push(
        "",
        "/** The fields to change; one left out keeps its value. */",
        `export interface ${own.patch} {`,
        ...op.params.map((p) => `  ${N.field(p.name)}?: ${renderTsType(p.type)} | undefined;`),
        "}",
      );
    }
    const pauses = gates.late.length > 0 || state !== undefined;
    const run = [
      ...(patch
        ? op.params.map(
            (p) =>
              `const ${local(p.name)} = patch.${N.field(p.name)} === undefined ? writable(${row}).${N.field(p.name)} : patch.${N.field(p.name)};`,
          )
        : []),
      ...all.map((g) => check(g, local, patch)),
      ...(pauses ? ["onAllowed?.();"] : []),
      ...(state
        ? [
            `if (!(${holds(state, renderTsExpr(state, { thisName: row, paramExpr: local, existsHandle: "db as never" }))})) throw new ${T.DisallowedError}(${JSON.stringify(disallowedDetail(op.name, A))});`,
          ]
        : []),
      `${op.returnType ? "const result = " : ""}writable(${row}).${N.method(lowerFirst(op.name))}(${[
        ...op.params.map((p) => local(p.name)),
        ...(passesUser ? ["work.caller.user"] : []),
      ].join(", ")});`,
      op.returnType
        ? `return { row: ${row} as unknown as ${acted}, result };`
        : `return ${row} as unknown as ${acted};`,
    ];
    const answer = op.returnType
      ? `{ row: ${acted}; result: ${TT.ResultOf}<${A}, ${JSON.stringify(N.method(lowerFirst(op.name)))}> }`
      : acted;
    const reads = readsUser(all) || passesUser;
    const sig = [
      frame(reads, reads || queries(exprs)),
      `${row}: ${taken}`,
      ...(patch ? [`patch: ${own.patch}`] : params),
      ...(pauses ? ["onAllowed?: () => void"] : []),
    ].join(", ");
    body.push(
      "",
      ...(pauses
        ? ["/** `onAllowed` runs between the gates and the act: an entry's version check. */"]
        : []),
      `export function ${own.run}<${taken} extends ${anyRow}>(${sig}): Promise<${answer}> {`,
      `  return ${T.gatedAsync}(${row}, ${JSON.stringify(own.run)}, async () => {`,
      ...run.map((l) => `    ${l}`),
      "  });",
      "}",
    );
  }

  const destroy = canonicalDestroy(agg);
  if (destroy) {
    const gates = rungsOf(destroyLadder(destroy, { readsIfMatch: false }));
    const all = [...gates.early, ...gates.late];
    const reads = readsUser(all);
    early(names.mayDestroy, gates.early, []);
    body.push(
      "",
      `export type ${names.removed} = ${TT.Removed}<${readOnly}>;`,
      `export async function ${names.destroy}(${[
        frame(reads, reads || queries(exprsOf(all))),
        `${row}: ${held}`,
        ...(gates.late.length > 0 ? ["onAllowed?: () => void"] : []),
      ].join(", ")}): Promise<${names.removed}> {`,
      ...all.map((g) => `  ${check(g, local)}`),
      ...(gates.late.length > 0 ? ["  onAllowed?.();"] : []),
      `  return ${row} as unknown as ${names.removed};`,
      "}",
    );
  }

  const text = body.join("\n");
  const asks = /, events\)\./.test(text);
  return `${lines(
    "// Auto-generated.",
    // Bound plainly: a model may name an aggregate as the kit names a type.
    `import { ${A} } from "${aggregateModule(A)}";`,
    ...modelImports(text, ctx),
    "",
    // An `exists` read opens a store, which wants a dispatcher; it publishes nothing.
    asks ? `const events = ${T.NoopDomainEventDispatcher};\n` : null,
    text,
  )}\n`;
}

/** The members of the class that run an operation, as a union of names. */
function operationMembers(ops: readonly OperationIR[]): string {
  const members = ops.flatMap((op) => [
    N.method(lowerFirst(op.name)),
    ...(op.extern ? [`check${upperFirst(op.name)}`] : []),
  ]);
  return members.length === 0 ? "never" : members.map((m) => JSON.stringify(m)).join(" | ");
}

/** The imports of the model names `text` spells. */
function modelImports(text: string, ctx: EnrichedBoundedContextIR): string[] {
  const code = text.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  const model = modelNames(ctx);
  const used = (names: readonly string[]): string[] =>
    [...new Set(names)].filter((n) => new RegExp(`(?<![\\w.])${n}\\b`).test(code)).sort();
  const from = (names: readonly string[], module: string): string[] =>
    names.length > 0 ? [`import { ${names.join(", ")} } from "${module}";`] : [];
  return [
    ...from(used(model.types), barrel("value-objects")),
    ...from(used(model.services), barrel("services")),
    ...(/(?<![\w.])Decimal\b/.test(code) ? ['import Decimal from "decimal.js";'] : []),
  ];
}
