// `loom.enum-value-never-set` — an enum value of an aggregate's state field
// that no code writes and no caller can send.
//
//     enum OrderStatus { Draft, Placed, Cancelled }
//     status: OrderStatus = Draft
//     operation place() when status == Draft { status := Placed }
//
// Nothing produces `Cancelled`: an operation is missing, or the value is left
// over.  This is a set difference over what is written; whether a value can be
// REACHED from another one is not asked.
//
// A WARNING, raised only where every way into the field is a literal.  The
// field is left alone when
//
//   * it is on the create input, or a parameter or any other expression writes
//     it (`has crud`'s `update` does), or its default is not a literal;
//   * a body the compiler cannot read may write it: an `extern` operation of
//     the aggregate, or an `extern` handler of its context;
//   * a macro wrote its enum: generated code may write it (the
//     sign-in makes a `tenantMembership` row `active`), and the author has no
//     place to add an operation;
//   * its aggregate takes part in an inheritance, whose other members hold the
//     field too.
//
// A value is in use when any writing position of the model names it (another
// field's default, an emitted event, a seed row, a migration backfill), and
// every value is when another field of the enum is open in the sense above.  A
// test that names the value sets nothing in the running system.

import { diagMessage } from "../../../diagnostics/messages.js";
import { createInputFields } from "../../enrich/wire-projection.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedLoomModel,
  ExprIR,
  FieldIR,
  TypeIR,
} from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import { isMacroEmitted } from "../../types/origin.js";
import { type Body, type BodyExclusions, eachBody } from "../../util/bodies.js";
import {
  walkExprDeep,
  walkStmtExprsDeep,
  walkStmtsDeep,
  walkWorkflowStmtExprsDeep,
  walkWorkflowStmtsDeep,
} from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type EnumType = Extract<TypeIR, { kind: "enum" }>;

/** The bodies that read rows or judge a call, and write nothing. */
const READS_ONLY: BodyExclusions = {
  test: "a test sets nothing in the running system",
  "field-mask": "a predicate",
  invariant: "a predicate",
  "operation-gate": "a predicate",
  "context-filter": "a predicate",
  "write-scope": "a predicate",
  "save-precondition": "a predicate",
  "observer-guard": "a predicate",
  "read-observer-guard": "a predicate",
  "find-gate": "a predicate",
  "find-filter": "a predicate",
  "criterion-argument": "compared with a row",
  criterion: "a predicate",
  "retrieval-filter": "a predicate",
  "projection-filter": "a predicate",
  "projection-gate": "a predicate",
  "projection-shape": "a read",
  "workflow-read-gate": "a predicate",
  "policy-gate": "a predicate",
  "policy-condition": "a predicate",
  "policy-row": "a predicate",
};

/** The enum a field holds directly, `E` or `E?`. */
function enumOf(t: TypeIR): EnumType | undefined {
  if (t.kind === "optional") return enumOf(t.inner);
  return t.kind === "enum" ? t : undefined;
}

/** The enum a field holds, also in a list. */
function enumsIn(t: TypeIR): EnumType[] {
  if (t.kind === "enum") return [t];
  if (t.kind === "optional") return enumsIn(t.inner);
  if (t.kind === "array") return enumsIn(t.element);
  return [];
}

/** The names one enum goes by: another context's enum may be renamed. */
const namesOf = (e: EnumType): string[] => (e.declaredAs ? [e.name, e.declaredAs] : [e.name]);

const unwrap = (e: ExprIR): ExprIR => (e.kind === "paren" ? unwrap(e.inner) : e);

/** The value a literal names; `null` for the null literal; undefined for any
 *  other expression. */
function literalValue(e: ExprIR): string | null | undefined {
  const v = unwrap(e);
  if (v.kind === "ref" && v.refKind === "enum-value") return v.name;
  return v.kind === "literal" && v.lit === "null" ? null : undefined;
}

/** The enum values an expression names other than as a side of a comparison. */
function producedIn(visitAll: (visit: (e: ExprIR) => void) => void): ExprIR[] {
  const compared = new Set<ExprIR>();
  const named: ExprIR[] = [];
  visitAll((e) => {
    if (e.kind === "binary" && (e.op === "==" || e.op === "!=")) {
      compared.add(unwrap(e.left));
      compared.add(unwrap(e.right));
    }
    if (e.kind === "ref" && e.refKind === "enum-value") named.push(e);
  });
  return named.filter((e) => !compared.has(e));
}

/** What the model writes, gathered in one pass over its bodies. */
interface Writes {
  /** `<Enum>.<Value>` of every value named in a writing position. */
  readonly produced: Set<string>;
  /** The values written to each field of an aggregate. */
  readonly fields: Map<AggregateIR, Map<string, ExprIR[]>>;
}

function bodyExprs(b: Body, visit: (e: ExprIR) => void): void {
  if (b.form === "expr") walkExprDeep(b.expr, visit);
  // A gate in a body judges the call.
  if (b.form === "stmts")
    for (const s of b.stmts)
      if (s.kind !== "precondition" && s.kind !== "requires") walkStmtExprsDeep(s, visit);
  if (b.form === "workflow")
    for (const s of b.stmts)
      if (s.kind !== "precondition" && s.kind !== "requires") walkWorkflowStmtExprsDeep(s, visit);
}

function writesOf(loom: EnrichedLoomModel): Writes {
  const produced = new Set<string>();
  const fields: Writes["fields"] = new Map();
  const write = (agg: AggregateIR, field: string, value: ExprIR): void => {
    const own = fields.get(agg) ?? new Map<string, ExprIR[]>();
    fields.set(agg, own);
    own.set(field, [...(own.get(field) ?? []), value]);
  };
  const byName = new Map<string, AggregateIR[]>();
  for (const ctx of allContexts(loom))
    for (const a of ctx.aggregates) byName.set(a.name, [...(byName.get(a.name) ?? []), a]);

  eachBody(loom, READS_ONLY, (b) => {
    // A page writes through a command, whose value arrives as a parameter.
    if (b.ui) return;
    for (const e of producedIn((visit) => bodyExprs(b, visit)))
      if (e.kind === "ref" && e.refKind === "enum-value") produced.add(`${e.enumName}.${e.name}`);
    if (b.form === "stmts" && b.aggregate) {
      const agg = b.aggregate;
      for (const s of b.stmts)
        walkStmtsDeep(s, (x) => {
          if (x.kind === "assign") write(agg, x.target.segments.at(-1) ?? "", x.value);
        });
    }
    if (b.form === "workflow")
      for (const s of b.stmts)
        walkWorkflowStmtsDeep(s, (x) => {
          if (x.kind !== "factory-let") return;
          for (const a of byName.get(x.aggName) ?? [])
            for (const f of x.fields) write(a, f.name, f.value);
        });
  });
  for (const agg of [...byName.values()].flat())
    for (const stamp of agg.contextStamps ?? [])
      for (const a of stamp.assignments) write(agg, a.field, a.value);
  return { produced, fields };
}

/** The literal values field `f` can hold, or undefined when something other
 *  than a literal of the model may decide it. */
function closedValues(
  f: FieldIR,
  agg: AggregateIR,
  ctx: BoundedContextIR,
  writes: Writes,
): ReadonlySet<string> | undefined {
  if (agg.isAbstract || agg.extendsAggregate !== undefined) return undefined;
  // An event log's create parameters are its command; its folds do the writing.
  if (agg.persistedAs !== "eventLog" && createInputFields(agg).some((c) => c.name === f.name))
    return undefined;
  if ([...agg.operations, ...agg.creates, ...agg.destroys].some((op) => op.extern))
    return undefined;
  if ([...ctx.commandHandlers, ...ctx.queryHandlers].some((h) => h.extern)) return undefined;
  const written = [...(writes.fields.get(agg)?.get(f.name) ?? [])];
  if (f.default) written.push(f.default);
  const out = new Set<string>();
  for (const e of written) {
    const v = literalValue(e);
    if (v === undefined) return undefined;
    if (v !== null) out.add(v);
  }
  return out;
}

/** The enums a field of the model other than a closed one holds. */
function openEnums(
  contexts: readonly BoundedContextIR[],
  closed: ReadonlySet<FieldIR>,
): ReadonlySet<string> {
  const out = new Set<string>();
  const hold = (fields: readonly FieldIR[]): void => {
    for (const f of fields)
      if (!closed.has(f)) for (const e of enumsIn(f.type)) for (const n of namesOf(e)) out.add(n);
  };
  for (const ctx of contexts) {
    for (const a of ctx.aggregates) {
      hold(a.fields);
      for (const p of a.parts) hold(p.fields);
    }
    for (const v of ctx.valueObjects) hold(v.fields);
    for (const w of ctx.workflows) hold(w.stateFields);
  }
  return out;
}

export function validateEnumValuesNeverSet(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  const contexts = allContexts(loom);
  const writes = writesOf(loom);
  const closed = new Map<
    FieldIR,
    { ctx: BoundedContextIR; agg: AggregateIR; type: EnumType; set: ReadonlySet<string> }
  >();
  for (const ctx of contexts)
    for (const agg of ctx.aggregates)
      for (const f of agg.fields) {
        const type = enumOf(f.type);
        const set = type && closedValues(f, agg, ctx, writes);
        if (type && set) closed.set(f, { ctx, agg, type, set });
      }
  if (closed.size === 0) return;
  const open = openEnums(contexts, new Set(closed.keys()));
  for (const [f, { ctx, agg, type, set }] of closed) {
    const names = namesOf(type);
    if (names.some((n) => open.has(n))) continue;
    const declared = [ctx, ...contexts].flatMap((c) => c.enums).find((e) => names.includes(e.name));
    const missing = (declared?.values ?? []).filter(
      (v) => !set.has(v) && !names.some((n) => writes.produced.has(`${n}.${v}`)),
    );
    if (missing.length === 0 || isMacroEmitted(declared?.origin)) continue;
    diags.push({
      severity: "warning",
      code: "loom.enum-value-never-set",
      message: diagMessage("loom.enum-value-never-set", {
        field: `${agg.name}.${f.name}`,
        values: `${missing.length > 1 ? `'${missing.slice(0, -1).join("', '")}' or ` : ""}'${missing.at(-1)}'`,
        noun: missing.length > 1 ? "values" : "value",
      }),
      source: `${ctx.name}/${agg.name}/${f.name}`,
      ...(f.origin ? { origin: f.origin } : {}),
    });
  }
}
