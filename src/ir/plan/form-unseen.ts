// The optional fields a form would empty unseen.
//
// A form over a stored record opens on the values the page holds of it.  A
// required field it holds no value for is refused blank in the browser; an
// optional one cannot be: its blank means `null`, and nobody can tell "empty"
// from "not shown".  So the page is refused, unless it holds the field: the
// record was read by the id the form names, and the read's answer carries it.
//
// A field with no stored counterpart (a reason, a quantity) is never one, nor is
// one a merge-patch update leaves out of its request (`stored-params.ts`).

import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  PageApiOpIR,
  SystemIR,
  TypeIR,
} from "../types/loom-ir.js";
import { declaredResponseFor } from "../util/declared-response.js";
import { maskedPatchParams } from "../util/op-gates.js";
import { sameValueType } from "../util/same-value-type.js";
import { walkExprChildren, walkExprDeep } from "../util/walk.js";
import { formWriteOf, takesPageId } from "./form-write.js";
import { storedParamFacts } from "./stored-params.js";

type Declared = Pick<SystemIR, "subdomains" | "apis">;
type ApiCall = Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>;
type Fields = readonly { readonly name: string; readonly type: TypeIR }[];

/** A record a read holds: what it answers, and the ids it was read by. */
interface Held {
  readonly fields: Fields;
  readonly ids: readonly { readonly aggregate: string; readonly key: string }[];
}

export interface UnseenFormField {
  /** The write as the form names it. */
  readonly write: string;
  readonly aggregate: string;
  readonly fields: readonly string[];
}

/** Every form in `body` with optional fields whose stored value the page does not
 *  hold. */
export function unseenFormFields(sys: Declared, body: ExprIR | undefined): UnseenFormField[] {
  const out: UnseenFormField[] = [];
  const visit = (e: ExprIR, held: readonly Held[]): void => {
    if (e.kind === "call" && e.name === "OperationForm") {
      const found = unseenOf(sys, e, held);
      if (found) out.push(found);
    }
    const of = e.kind === "call" && e.name === "QueryView" ? argNamed(e, "of") : undefined;
    const read = of && heldBy(sys, of);
    const data = read && argNamed(e as Extract<ExprIR, { kind: "call" }>, "data");
    const each = (c: ExprIR): void => visit(c, read && c === data ? [...held, read] : held);
    walkExprChildren(e, {
      expr: each,
      stmt: () => {},
    });
  };
  if (body) visit(body, []);
  return out;
}

const contextsOf = (sys: Declared): readonly BoundedContextIR[] =>
  sys.subdomains.flatMap((sd) => sd.contexts);

function argNamed(call: Extract<ExprIR, { kind: "call" }>, name: string): ExprIR | undefined {
  const at = call.argNames?.indexOf(name) ?? -1;
  return at < 0 ? undefined : call.args[at];
}

/** What `call`'s form cannot show, with `held` in scope. */
function unseenOf(
  sys: Declared,
  call: Extract<ExprIR, { kind: "call" }>,
  held: readonly Held[],
): UnseenFormField | undefined {
  const form = formTargetOf(sys, call);
  if (!form) return undefined;
  const inArgs: Held[] = [];
  // A value read off an answer (`id: order.data.id`) puts the form behind it.
  for (const a of form.args)
    walkExprDeep(a, (e) => {
      const read = heldBy(sys, e);
      if (read) inArgs.push(read);
    });
  const scope = [...held, ...inArgs];
  const shown = form.subjects.map((s) => (s.id ? shownBy(sys, s.aggregate, s.id, scope) : []));
  const seen = (f: { readonly name: string; readonly type: TypeIR }): boolean =>
    shown.length > 0 &&
    shown.every((all) => all.some((x) => x.name === f.name && sameValueType(x.type, f.type)));
  const fields = form.optional.filter((f) => !seen(f)).map((f) => f.name);
  return fields.length > 0
    ? { write: form.write, aggregate: form.subjects[0]!.aggregate, fields }
    : undefined;
}

interface FormTarget {
  readonly write: string;
  readonly args: readonly ExprIR[];
  readonly subjects: readonly { readonly aggregate: string; readonly id?: ExprIR }[];
  /** The optional fields it asks for that change a stored one. */
  readonly optional: Fields;
}

const PAGE_ID: ExprIR = { kind: "id" };

function formTargetOf(
  sys: Declared,
  call: Extract<ExprIR, { kind: "call" }>,
): FormTarget | undefined {
  const operand = call.args.find((_, i) => !call.argNames?.[i]);
  const isOptional = (p: { type: TypeIR }): boolean => p.type.kind === "optional";
  if (operand?.kind === "call" && operand.callKind === "page-api-op") {
    const given = new Map(operand.args.map((a, i) => [operand.argNames?.[i], a] as const));
    const op: PageApiOpIR = operand.pageApiOp;
    const write = `${op.apiName}.${operand.name}`;
    const { args } = operand;
    if (op.kind === "operation") {
      const optional = optionalOf(sys, op.aggregate, op.verb).filter((p) => !given.has(p.name));
      const id = given.get("id") ?? PAGE_ID;
      return { write, args, subjects: [{ aggregate: op.aggregate, id }], optional };
    }
    const form = formWriteOf(sys, op);
    if (!form || form.subjects.length === 0) return undefined;
    const pageId = takesPageId(sys, operand) ? PAGE_ID : undefined;
    return {
      write,
      args,
      subjects: form.subjects.map((s) => ({
        aggregate: s.aggregate,
        id: given.get(s.param) ?? pageId,
      })),
      optional: form.write.params.filter(
        (p) => isOptional(p) && form.stored.includes(p.name) && !given.has(p.name),
      ),
    };
  }
  const of = argNamed(call, "of");
  const op = argNamed(call, "op");
  if (of?.kind === "ref" && op?.kind === "ref")
    return {
      write: op.name,
      args: [],
      subjects: [{ aggregate: of.name, id: PAGE_ID }],
      optional: optionalOf(sys, of.name, op.name),
    };
  // `<record>.<operation>`: the record itself is in scope.
  const record = operand?.kind === "member" ? recordName(typeOf(operand.receiver)) : undefined;
  const aggregate = record && aggregateOf(sys, record)?.name;
  if (operand?.kind !== "member" || !aggregate) return undefined;
  return {
    write: operand.member,
    args: [],
    subjects: [{ aggregate, id: { ...operand, member: "id" } }],
    optional: optionalOf(sys, aggregate, operand.member),
  };
}

/** The optional params of `aggregate`'s operation that change a stored field and
 *  are sent when blank. */
function optionalOf(sys: Declared, aggregate: string, operation: string): Fields {
  for (const ctx of contextsOf(sys))
    for (const agg of ctx.aggregates) {
      const op = agg.name === aggregate && agg.operations.find((o) => o.name === operation);
      if (!op) continue;
      const { storedParams = [], keptParams = [] } = storedParamFacts(agg, op, ctx.payloads);
      const leftOut = new Set([...keptParams, ...maskedPatchParams(op)]);
      return op.params.filter(
        (p) =>
          p.type.kind === "optional" &&
          !p.default &&
          storedParams.includes(p.name) &&
          !leftOut.has(p.name),
      );
    }
  return [];
}

/** The fields the page holds of the record of `aggregate` that `id` names. */
function shownBy(sys: Declared, aggregate: string, id: ExprIR, held: readonly Held[]): Fields {
  if (id.kind === "member" && id.member === "id") {
    const own = recordName(typeOf(id.receiver));
    if (own && aggregateOf(sys, own)?.name === aggregate) return recordFieldsOf(sys, own);
  }
  const key = idKey(id);
  return held
    .filter((h) => h.ids.some((i) => i.aggregate === aggregate && i.key === key))
    .flatMap((h) => h.fields);
}

/** The record `read` holds, when it is an api read of one by an id. */
function heldBy(sys: Declared, read: ExprIR): Held | undefined {
  if (read.kind !== "call" || read.callKind !== "page-api-op") return undefined;
  const op = (read as ApiCall).pageApiOp;
  if (op.bare || op.method.toUpperCase() !== "GET") return undefined;
  const answered = op.kind === "getById" ? op.aggregate : recordName(op.responseType);
  if (!answered) return undefined;
  const ids = read.args.flatMap((a, i) => {
    const type = op.params.find((p) => p.name === read.argNames?.[i])?.type;
    const id = type?.kind === "optional" ? type.inner : type;
    const aggregate =
      op.kind === "getById" ? op.aggregate : id?.kind === "id" ? id.targetName : undefined;
    return aggregate ? [{ aggregate, key: idKey(a) }] : [];
  });
  return { fields: recordFieldsOf(sys, answered), ids };
}

function typeOf(e: ExprIR): TypeIR | undefined {
  return e.kind === "ref" ? e.type : e.kind === "member" ? e.memberType : undefined;
}

/** The name of the one record `t` is. */
function recordName(t: TypeIR | undefined): string | undefined {
  const one = t?.kind === "optional" ? t.inner : t;
  return one?.kind === "entity" ? one.name : undefined;
}

/** The aggregate a record name is of: its own, or its response's. */
function aggregateOf(sys: Declared, record: string): AggregateIR | undefined {
  const all = contextsOf(sys).flatMap((c) => c.aggregates);
  return all.find((a) => a.name === record || `${a.name}Response` === record);
}

/** What a client reads off the record: a declared one's fields, an aggregate's
 *  response's. */
function recordFieldsOf(sys: Declared, record: string): Fields {
  const agg = aggregateOf(sys, record);
  for (const ctx of contextsOf(sys)) {
    if (agg && !ctx.aggregates.includes(agg)) continue;
    const declared = agg
      ? declaredResponseFor(ctx.payloads, agg)
      : ctx.payloads.find((p) => p.name === record);
    if (declared) return declared.fields;
  }
  return agg?.fields ?? [];
}

/** Two ids with one key name one record. */
function idKey(e: ExprIR): string {
  switch (e.kind) {
    case "id":
      return "id";
    case "ref":
      return e.name;
    case "member":
      return `${idKey(e.receiver)}.${e.member}`;
    default:
      return JSON.stringify(e, (k, v) => (k === "origin" ? undefined : v));
  }
}
