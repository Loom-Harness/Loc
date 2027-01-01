// The gates module of one aggregate, `<context>/<agg>.gates.ts`: the generated
// functions a body acts on a row through (`kit/node/platform/row.ts`).
//
//   await newOrder(work, input)               the create gate, then the row
//   await shipOrder(work, order, "DHL")       an operation, gated or not: the row
//                                             the store's `save` takes, or
//                                             `{ row, result }` when it answers
//   await updateNote(work, note, { size: 3 }) the merge-patch update
//   await destroyOrder(work, order)           what the store's `remove` takes
//   await mayShipOrder(work, { carrier })     the gates that read no row, for an
//                                             entry that refuses before it loads
//   await mayShipOrderRow(work, order)        the gates that read it, for a body with a
//                                             statement of its own before the act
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
  gateParams,
  ladderGates,
  operationLadder,
} from "../../ir/plan/gate-ladder.js";
import { destroyJudgesByLists, judgesByLists, savesAsRead } from "../../ir/plan/list-judged.js";
import { asksWriteRules, tenantWrites } from "../../ir/plan/tenant-writes.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  OperationIR,
} from "../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { canonicalCreate, canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import { disallowedDetail } from "../../ir/util/denial-detail.js";
import { errorTags } from "../../ir/util/entry-result.js";
import { existsReadsIn } from "../../ir/util/in-app-exists.js";
import { isMergePatchUpdate, provenancedPatchFields } from "../../ir/util/merge-patch.js";
import {
  createBodyUsesCurrentUser,
  maskWritePresenceParam,
  type RequiresStmtIR,
} from "../../ir/util/op-gates.js";
import { operationTakesCaller } from "../../ir/util/operation-calls.js";
import { enumPool, valueObjectPool } from "../../ir/util/reachable-types.js";
import { gateForAnyPrincipal } from "../../ir/util/row-scope.js";
import { lines } from "../../util/code-builder.js";
import { lowerFirst, upperFirst } from "../../util/naming.js";
import { refType, tsImportSlot, tsNamed } from "../_imports/ts.js";
import { renderHonoStoreLogCall } from "../_obs/render-hono.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { createTakesCreator } from "./emit/created-by.js";
import { aggregateGatesModule, aggregateModule, barrel } from "./layout.js";
import { openOnWork, repositoryRef } from "./open-repository.js";
import { renderModuleExpr, renderModuleType } from "./render-module-expr.js";
import { T, TT } from "./ts-symbols.js";
import { type GateText, gateStatements, tsNot, tsPlain } from "./ts-syntax.js";
import { refusalsAskViewer } from "./wire-policy-ts.js";

const N = DOMAIN_NAMES.ts;

/** What the module calls its exports.  A caller reads the names from here. */
export interface GateNames {
  /** The row without a mark: what a loaded and a new one both are. */
  readonly readOnly: string;
  readonly loaded: string;
  /** The class instance and the loaded row at once: what a store hands out. */
  readonly changed: string;
  readonly fresh: string;
  readonly removed: string;
  readonly create: string;
  readonly destroy: string;
  readonly mayDestroy: string;
  readonly mayDestroyRow: string;
  /** Tells a row of the aggregate from any other value. */
  readonly is: string;
  /** The row in any state, which no other module reads. */
  readonly any: string;
  /** Per operation: the function that runs it, its early check, its patch. */
  readonly operation: ReadonlyMap<
    string,
    {
      readonly run: string;
      readonly may: string;
      readonly mayRow: string;
      readonly patch: string;
    }
  >;
}

/** The operations a body may run. */
const bodyOperations = (agg: Pick<EnrichedAggregateIR, "operations">): readonly OperationIR[] =>
  // `row.patch(cmd)` is an operation lowering writes, private to the handlers.
  agg.operations.filter((op) => op.visibility !== "private" || op.patch);

/** The model names a gate or a parameter spells plainly. */
const modelNames = (ctx: BoundedContextIR) => ({
  types: [...valueObjectPool(ctx), ...enumPool(ctx)].map((d) => d.name),
  services: (ctx.domainServices ?? []).map((s) => s.name),
});

/** The row as a body holds it, `ReadOnlyOrder`: what a serializer takes, and what a
 *  hand-written handler returns. */
export const readOnlyRow = (
  agg: Pick<EnrichedAggregateIR, "name" | "operations">,
  ctx: BoundedContextIR,
): string => refType(tsNamed(aggregateGatesModule(agg.name), gateNames(agg, ctx).readOnly));

/** The names of `agg`'s gates module.  A model may declare operations whose
 *  functions would meet (`ship` and `mayShip`), or a type the module imports
 *  (an enum `LoadedOrder`); the later one, the module's own, steps aside. */
export function gateNames(
  agg: Pick<EnrichedAggregateIR, "name" | "operations">,
  ctx: BoundedContextIR,
): GateNames {
  const A = agg.name;
  const model = modelNames(ctx);
  const taken = new Set(["writable", A, ...model.types, ...model.services]);
  const take = (name: string): string => {
    let free = name;
    while (taken.has(free)) free += "_";
    taken.add(free);
    return free;
  };
  const fixed = {
    readOnly: take(`ReadOnly${A}`),
    loaded: take(`Loaded${A}`),
    changed: take(`Changed${A}`),
    fresh: take(`New${A}`),
    removed: take(`Removed${A}`),
    create: take(`new${A}`),
    destroy: take(`destroy${A}`),
    mayDestroy: take(`mayDestroy${A}`),
    mayDestroyRow: take(`mayDestroy${A}Row`),
    is: take(`is${A}`),
    any: take(`Any${A}`),
  };
  const ops = bodyOperations(agg);
  const run = new Map(ops.map((op) => [op.name, take(`${lowerFirst(op.name)}${A}`)]));
  return {
    ...fixed,
    operation: new Map(
      ops.map((op) => [
        op.name,
        {
          run: run.get(op.name)!,
          may: take(`may${upperFirst(op.name)}${A}`),
          mayRow: take(`may${upperFirst(op.name)}${A}Row`),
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

/** The gates of `<op><Agg>`: `may<Op><Agg>` holds the early ones, `may<Op><Agg>Row` the
 *  late ones. */
export const operationRungs = (op: OperationIR): Rungs =>
  rungsOf(operationLadder(op, { readsIfMatch: false }));
export const destroyGates = (agg: Pick<AggregateIR, "destroys">): Rungs =>
  rungsOf(destroyLadder(canonicalDestroy(agg), { readsIfMatch: false }));

/** What a call hands `may…` beside the work and the row: the operation's arguments the
 *  gates read, and whether the request sends a masked field.  A gate whose argument the
 *  call does not have yet is left to the act. */
export const sentFlag = (field: string): string => `sent${upperFirst(field)}`;

/** Whether `<op><Agg>` runs a gate, so that it takes `onAllowed`. */
export function pausesBeforeAct(op: OperationIR): boolean {
  const { early, late } = operationRungs(op);
  return early.length + late.length > 0 || (op.when !== undefined && queries([op.when]));
}

/** Whether `destroy<Agg>` runs a gate, so that it takes `onAllowed`. */
export function destroyPauses(agg: Pick<AggregateIR, "destroys">): boolean {
  const { early, late } = destroyGates(agg);
  return early.length + late.length > 0;
}

/** What runs between the gates and the act. */
const ON_ALLOWED = "onAllowed?: () => void | Promise<void>";

/** Whether evaluating one of `exprs` asks the database. */
const queries = (exprs: readonly ExprIR[]): boolean =>
  exprs.some((e) => existsReadsIn(e).length > 0);
const exprsOf = (gates: readonly RequiresStmtIR[]): ExprIR[] =>
  gates.map((g) => gateForAnyPrincipal(g.expr));
const readsUser = (gates: readonly RequiresStmtIR[]): boolean =>
  exprsOf(gates).some(exprUsesCurrentUser);

/** What names the tenant of a row of `agg`, as the trailing arguments of its record
 *  (`tenantWrites`). */
export function tenantArgs(agg: AggregateIR, ctx: BoundedContextIR): string {
  const rule = tenantWrites(agg, ctx);
  return rule === undefined ? "" : `, ${JSON.stringify(rule.field)}${rule.shared ? ", true" : ""}`;
}

/** The names a function binds or calls beside the operation's own parameters. */
const FRAME = [
  "work",
  "_work",
  "entryOf",
  "storeWork",
  "patch",
  "onAllowed",
  "writable",
  "input",
  "result",
  "gatedAsync",
  "requestLog",
  "recordDomainOperation",
  "ForbiddenError",
  "DisallowedError",
];

export function renderGatesModule(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string {
  const A = agg.name;
  const names = gateNames(agg, ctx);
  const own = N.binding(lowerFirst(A));
  const row = FRAME.includes(own) ? `${own}Row` : own;
  const held = `${names.loaded} | ${names.changed}`;
  const model = modelNames(ctx);
  // No model name holds a `$`, so there the type parameter hides none.
  const taken = [A, ...model.types, ...model.services].includes("Row") ? "Row$" : "Row";
  const acted = `${TT.Acted}<${taken}, ${names.fresh}, ${names.changed}>`;
  /** The work the act belongs to, which its mark on the row names.  One that reads no user takes any caller's,
   *  one that is nobody included. */
  const frame = (readsUser: boolean, used = true, saysWho = false): string => {
    const anyone = saysWho ? `Parameters<typeof ${T.stampedBy}>[0]` : `${TT.Caller}<unknown>`;
    return `${used ? "work" : "_work"}: ${TT.HandedWork}<${readsUser ? `${TT.Actor}<${TT.User}>` : anyone}>`;
  };
  /** `act`, an expression that runs a rule; its refusal shows what the caller may read. */
  const asksViewer = refusalsAskViewer(agg, ctx);
  const refused = (act: string): string =>
    asksViewer ? `${T.refusedTo}(${T.stampedBy}(work.caller).currentUser, () => ${act})` : act;
  /** The `work` a gate's `exists` opens its store on. */
  const existsWork = `${T.storeWork}(work)`;
  const { readOnly } = names;
  /** An act on a row the body read, ahead of its gates. */
  const admits = (act: string): string[] =>
    asksWriteRules(agg, ctx)
      ? [
          `await ${T.mayWrite}(work, ${row}, ${JSON.stringify(act)}, () => ${openOnWork(repositoryRef(A), existsWork)}.getById(${row}.id));`,
        ]
      : [];
  const ops = bodyOperations(agg);
  const body: string[] = [];

  // A parameter that would shadow a name the function needs is bound with a
  // trailing underscore; callers pass it by position.
  const shadowing = new Set([...FRAME, row]);
  const local = (name: string): string =>
    shadowing.has(N.binding(name)) ? `${N.binding(name)}_` : N.binding(name);

  const check = (
    g: RequiresStmtIR,
    paramExpr: (name: string) => string,
    /** Judged only when this holds. */
    when: readonly string[] = [],
  ): GateText => ({
    when,
    holds: renderModuleExpr(gateForAnyPrincipal(g.expr), {
      thisName: row,
      readOnlyThis: true,
      principalExpr: "work.caller.user",
      existsWork,
      paramExpr,
    }),
    refuse: `throw new ${T.ForbiddenError}(${JSON.stringify(`Forbidden: ${g.source}`)});`,
  });
  /** `may<Act><Agg>` and `may<Act><Agg>Row`: a rung on its own. */
  const rung = (
    name: string,
    gates: readonly RequiresStmtIR[],
    op?: OperationIR,
    /** The act whose gates read the row. */
    rowAct?: string,
  ): void => {
    if (gates.length === 0) return;
    const reads = readsUser(gates);
    const admit = rowAct === undefined ? [] : admits(rowAct);
    const asks = reads || queries(exprsOf(gates));
    const read = new Set(gates.flatMap((g) => [...gateParams(g)]));
    const params = (op?.params ?? []).filter((p) => read.has(p.name));
    const masked = op ? gates.filter((g) => maskWritePresenceParam(op, g) !== undefined) : [];
    const flags = [...new Set(masked.map((g) => sentFlag(g.maskWriteOf!)))];
    const fields = [
      ...params.map((p) => `${N.field(p.name)}?: ${renderModuleType(p.type)}`),
      ...flags.map((f) => `${f}?: boolean`),
    ];
    const bound = [
      ...params.map((p) => {
        const [field, name] = [N.field(p.name), local(p.name)];
        return field === name ? name : `${field}: ${name}`;
      }),
      ...flags,
    ];
    const sig = [
      frame(reads, asks || admit.length > 0),
      ...(rowAct !== undefined ? [`${row}: ${readOnly}`] : []),
      ...(fields.length > 0 ? [`args: { ${fields.join("; ")} } = {}`] : []),
    ];
    body.push(
      "",
      ...(rowAct !== undefined
        ? [
            "/** What refuses on the loaded row, ahead of a statement that would refuse",
            " *  otherwise.  The act checks it again. */",
          ]
        : [
            "/** What refuses before the row is loaded, so a refused caller cannot tell",
            " *  whether it exists.  The act checks it again. */",
          ]),
      `export async function ${name}(${sig.join(", ")}): Promise<void> {`,
      // It marks no row, so it asks itself whose `work` this is; the write rules do too.
      ...(asks && admit.length === 0 ? [`  ${T.entryOf}(work);`] : []),
      ...admit.map((l) => `  ${l}`),
      ...(bound.length > 0 ? [`  const { ${bound.join(", ")} } = args;`] : []),
      ...gateStatements(
        gates.map((g) =>
          check(g, local, [
            ...params
              .filter((p) => gateParams(g).has(p.name))
              .map((p) => `${local(p.name)} !== undefined`),
            ...(masked.includes(g) ? [sentFlag(g.maskWriteOf!)] : []),
          ]),
        ),
      ).map((l) => `  ${l}`),
      "}",
    );
  };

  body.push(
    `/** ${A} as a body holds it: everything to read, nothing to change. */`,
    `export type ${readOnly} = ${TT.ReadOnlyRow}<${A}, ${operationMembers(ops)}>;`,
    `export type ${names.loaded} = ${TT.Loaded}<${readOnly}, ${A}>;`,
    `export type ${names.changed} = ${TT.Changed}<${readOnly}, ${A}>;`,
    `export type ${names.fresh} = ${TT.New}<${readOnly}, ${A}>;`,
    "",
    `export const ${names.is} = (value: unknown): value is ${names.loaded} => value instanceof ${A};`,
  );
  if (ops.length > 0) {
    body.push(
      "",
      `type ${names.any} = ${held} | ${names.fresh};`,
      `const writable = (${row}: ${names.any}): ${A} => ${T.instanceOf}(${row});`,
    );
  }

  // An event-sourced aggregate has a factory only through its `create` action.
  const eventLogged = agg.persistedAs === "eventLog";
  if (eventLogged ? agg.creates?.[0] !== undefined : hasCreate(agg)) {
    const create = canonicalCreate(agg) ?? (eventLogged ? agg.creates?.[0] : undefined);
    const gates = ladderGates(createLadder(create), "requires");
    const passesUser = createBodyUsesCurrentUser(agg);
    const saysWho = createTakesCreator(agg);
    // An input a request may leave out reaches the gate as null, as a row holds it.
    const optional = new Set(
      (create?.params ?? []).filter((p) => p.type.kind === "optional").map((p) => p.name),
    );
    const input = (name: string): string =>
      optional.has(name) ? `(input.${N.field(name)} ?? null)` : `input.${N.field(name)}`;
    body.push(
      "",
      `export async function ${names.create}(${[
        frame(readsUser(gates) || passesUser, true, saysWho || asksViewer),
        `input: ${TT.CreateInput}<typeof ${A}>`,
        // Whom the row's defaults and stamps name: the caller, unless the system creates
        // it for somebody.
        ...(saysWho ? [`by = ${T.stampedBy}(work.caller)`] : []),
      ].join(", ")}): Promise<${names.fresh}> {`,
      ...gateStatements(gates.map((g) => check(g, input))).map((l) => `  ${l}`),
      `  return ${T.pass}<${names.fresh}>(work, ${refused(`${A}.create(input${passesUser ? ", work.caller.user" : ""}${saysWho ? ", by" : ""})`)}, "new"${tenantArgs(agg, ctx)});`,
      "}",
    );
  }

  for (const op of ops) {
    const own = names.operation.get(op.name)!;
    const gates = operationRungs(op);
    const all = [...gates.early, ...gates.late];
    // A `when` that queries is not in the domain method, so it runs here.
    const state = op.when && queries([op.when]) ? op.when : undefined;
    const patch = isMergePatchUpdate(op);
    const passesUser = operationTakesCaller(op, agg);
    const carried = patch ? provenancedPatchFields(op) : [];
    const params = op.params.map((p) => `${local(p.name)}: ${renderModuleType(p.type)}`);
    rung(own.may, gates.early, op);
    rung(own.mayRow, gates.late, op, own.run);
    if (patch) {
      body.push(
        "",
        "/** The fields to change; one left out keeps its value. */",
        `export interface ${own.patch} {`,
        ...op.params.map((p) => `  ${N.field(p.name)}?: ${renderModuleType(p.type)} | undefined;`),
        "}",
      );
    }
    const pauses = pausesBeforeAct(op);
    const errors = errorTags(op.returnType);
    const refusedState = state
      ? tsNot(
          tsPlain(
            renderModuleExpr(state, {
              thisName: row,
              readOnlyThis: true,
              paramExpr: local,
              existsWork,
            }),
          ),
        )
      : undefined;
    const marked = `${T.acted}<${taken}, ${names.fresh}, ${names.changed}>(${row})`;
    const run = [
      ...admits(own.run),
      ...(patch
        ? patched(
            op.params.map((p) => {
              const [field, name] = [N.field(p.name), local(p.name)];
              return `${field === name ? name : `${field}: ${name}`} = writable(${row}).${field}`;
            }),
          )
        : []),
      ...gateStatements(
        all.map((g) =>
          check(
            g,
            local,
            ((key) => (key === undefined ? [] : [`patch.${N.field(key)} !== undefined`]))(
              maskWritePresenceParam(op, g),
            ),
          ),
        ),
      ),
      ...(pauses ? ["await onAllowed?.();"] : []),
      // Announced once it is allowed: a refused act was not invoked.
      renderHonoStoreLogCall(
        "operationInvoked",
        `aggregate: ${JSON.stringify(A)}, op: ${JSON.stringify(op.name)}, id: ${row}.id`,
        T.requestLog,
      ),
      `${T.recordDomainOperation}(${JSON.stringify(A)}, ${JSON.stringify(op.name)});`,
      ...(refusedState !== undefined
        ? [
            `if (${refusedState}) throw new ${T.DisallowedError}(${JSON.stringify(disallowedDetail(op.name, A))});`,
          ]
        : []),
      ...(savesAsRead(agg) && judgesByLists(agg, op) ? [`${T.judgedByLists}(${row});`] : []),
      `${op.returnType ? "const result = " : ""}${T.change}(${row}, ${JSON.stringify(own.run)}, () => ${refused(
        `writable(${row}).${N.method(lowerFirst(op.name))}(${[
          ...op.params.map((p) => local(p.name)),
          ...(passesUser ? ["work.caller.user"] : []),
          // A field the patch leaves out keeps its lineage.
          ...(carried.length > 0
            ? [`{ ${carried.map((n) => `${n}: patch.${N.field(n)} !== undefined`).join(", ")} }`]
            : []),
        ].join(", ")})`,
      )}${errors.length > 0 ? `, ${JSON.stringify(errors)}` : ""});`,
      op.returnType ? `return { row: ${marked}, result };` : `return ${marked};`,
    ];
    const answer = op.returnType
      ? `{ row: ${acted}; result: ${TT.ResultOf}<${A}, ${JSON.stringify(N.method(lowerFirst(op.name)))}> }`
      : acted;
    const reads = readsUser(all) || passesUser;
    const sig = [
      frame(reads, true, asksViewer),
      `${row}: ${taken}`,
      ...(patch ? [`patch: ${own.patch}`] : params),
      ...(pauses ? [ON_ALLOWED] : []),
    ].join(", ");
    body.push(
      "",
      ...(pauses
        ? ["/** `onAllowed` runs between the gates and the act: an entry's version check. */"]
        : []),
      `export function ${own.run}<${taken} extends ${names.any}>(${sig}): Promise<${answer}> {`,
      `  return ${T.gatedAsync}(work, ${row}, ${JSON.stringify(own.run)}, async () => {`,
      ...run.map((l) => `    ${l}`),
      "  });",
      "}",
    );
  }

  const destroy = canonicalDestroy(agg);
  if (destroy) {
    const gates = destroyGates(agg);
    const all = [...gates.early, ...gates.late];
    const reads = readsUser(all);
    rung(names.mayDestroy, gates.early);
    rung(names.mayDestroyRow, gates.late, undefined, names.destroy);
    body.push(
      "",
      `export type ${names.removed} = ${TT.Removed}<${readOnly}, ${A}>;`,
      "",
      `export async function ${names.destroy}(${[
        frame(reads),
        `${row}: ${held}`,
        ...(all.length > 0 ? [ON_ALLOWED] : []),
      ].join(", ")}): Promise<${names.removed}> {`,
      ...admits(names.destroy).map((l) => `  ${l}`),
      ...gateStatements(all.map((g) => check(g, local))).map((l) => `  ${l}`),
      ...(savesAsRead(agg) && destroyJudgesByLists(agg, all)
        ? [`  ${T.judgedByLists}(${row});`]
        : []),
      ...(all.length > 0 ? ["  await onAllowed?.();"] : []),
      `  return ${T.pass}<${names.removed}>(work, ${T.instanceOf}(${row}), "removed");`,
      "}",
    );
  }

  return `${lines(
    "// Auto-generated.",
    // Bound plainly: a model may name an aggregate as the kit names a type.
    `import { ${A} } from "${aggregateModule(A)}";`,
    tsImportSlot(barrel("value-objects")),
    tsImportSlot(barrel("services")),
    tsImportSlot("decimal.js"),
    "",
    ...body,
  )}\n`;
}

/** The statement that reads a patch: a field left out takes the default beside it. */
function patched(entries: readonly string[]): string[] {
  if (entries.length === 0) return [];
  const line = `const { ${entries.join(", ")} } = patch;`;
  return line.length <= 96 ? [line] : ["const {", ...entries.map((e) => `  ${e},`), "} = patch;"];
}

/** The members of the class that run an operation, as a union of names. */
function operationMembers(ops: readonly OperationIR[]): string {
  const members = ops.flatMap((op) => [
    N.method(lowerFirst(op.name)),
    ...(op.extern ? [`check${upperFirst(op.name)}`] : []),
  ]);
  return members.length === 0 ? "never" : members.map((m) => JSON.stringify(m)).join(" | ");
}
