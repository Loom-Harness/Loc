// Where a stored part is put in a second place.
//
// A body may put a part it already has somewhere else in the aggregate
// (`quote := spare`, `others += l`).  What it stores there is the part's value
// at that moment, as the store reads it back: two parts.  In memory it would be
// one object in two places, and changing one in place would change the other.
// So such a store takes a copy.  What stays in its own containment
// (`lines := lines.where(…)`) is not copied: a reference bound before
// (`let l = lines.get(id)`) goes on naming the part the aggregate holds.

import { LIST_PLUS_ITEM, PART_COPY, PART_GET } from "../../util/collection-ops.js";
import { exprKey } from "../enrich/mask-flow.js";
import type { AggregateIR, ExprIR, StmtIR, TypeIR } from "../types/loom-ir.js";
import { walkStmtExprsDeep } from "../util/walk.js";
import { partWritesOf, partWritingBodies } from "./part-writes.js";

type Host = Pick<AggregateIR, "parts" | "operations" | "creates" | "appliers">;

/** Collection ops whose answer is elements of the receiver. */
const KEEPS_ELEMENTS: ReadonlySet<string> = new Set([
  "where",
  "first",
  "firstOrNull",
  "sortBy",
  "distinct",
  "take",
  "skip",
  PART_GET,
]);

/** The part `t` is, or is a list of. */
function partOf(t: TypeIR | undefined): string | undefined {
  if (t?.kind === "optional") return partOf(t.inner);
  if (t?.kind === "array") return partOf(t.element);
  return t?.kind === "entity" && t.declKind === "part" ? t.name : undefined;
}

/** The parts that change in place, or hold one that does: the ones a shared
 *  object would show in both places. */
function changeableParts(agg: Host): ReadonlySet<string> {
  const out = new Set(partWritesOf(agg).written.keys());
  for (let grew = out.size > 0; grew; ) {
    grew = false;
    for (const p of agg.parts) {
      if (out.has(p.name) || !p.contains.some((c) => out.has(c.partName))) continue;
      out.add(p.name);
      grew = true;
    }
  }
  return out;
}

/** `stmts`, with a copy (`PART_COPY`) of each stored part a statement puts in
 *  another place. */
export function withPartCopies(agg: Host, stmts: readonly StmtIR[]): StmtIR[] {
  const changeable = changeableParts(agg);
  return changeable.size === 0 ? [...stmts] : inBody(stmts, changeable, new Map());
}

/** The parts some body copies, and the parts those hold. */
export function copiedParts(agg: Host): ReadonlySet<string> {
  const out = new Set<string>();
  const add = (name: string): void => {
    if (out.has(name)) return;
    out.add(name);
    for (const c of agg.parts.find((p) => p.name === name)?.contains ?? []) add(c.partName);
  };
  for (const body of partWritingBodies(agg))
    for (const s of withPartCopies(agg, body))
      walkStmtExprsDeep(s, (e) => {
        const copied =
          e.kind === "method-call" && e.member === PART_COPY ? partOf(e.receiverType) : undefined;
        if (copied !== undefined) add(copied);
      });
  return out;
}

function inBody(
  stmts: readonly StmtIR[],
  changeable: ReadonlySet<string>,
  outer: ReadonlyMap<string, ExprIR>,
): StmtIR[] {
  const lets = new Map(outer);
  const nested = (body: readonly StmtIR[]): StmtIR[] => inBody(body, changeable, lets);
  return stmts.map((s): StmtIR => {
    switch (s.kind) {
      case "let":
        lets.set(s.name, s.expr);
        return s;
      case "assign":
      case "add": {
        const place = placeOf(s);
        return { ...s, value: owned(s.value, place, changeable, lets) };
      }
      case "if":
        return {
          ...s,
          thenBody: nested(s.thenBody),
          ...(s.elseBody ? { elseBody: nested(s.elseBody) } : {}),
        };
      case "variant-match":
        return {
          ...s,
          arms: s.arms.map((a) => ({ ...a, body: nested(a.body) })),
          ...(s.elseBody ? { elseBody: nested(s.elseBody) } : {}),
        };
      case "append":
      case "call":
      case "emit":
      case "expression":
      case "precondition":
      case "remove":
      case "requires":
      case "return":
        return s;
      default: {
        const unhandled: never = s;
        return unhandled;
      }
    }
  });
}

/** The containment a statement writes, as the expression that reads it. */
function placeOf(s: Extract<StmtIR, { kind: "assign" | "add" }>): string {
  const { into, segments } = s.target;
  return into ? `${exprKey(into.ref)}.${into.member}` : segments.join(".");
}

/** The containment `e` reads a part or a list of them out of, in the spelling
 *  of `placeOf`; undefined when that is not known. */
function sourceOf(e: ExprIR, lets: ReadonlyMap<string, ExprIR>): string | undefined {
  switch (e.kind) {
    case "paren":
      return sourceOf(e.inner, lets);
    case "ref": {
      if (e.refKind === "this-prop") return e.name;
      const bound = e.refKind === "let" ? lets.get(e.name) : undefined;
      return bound && sourceOf(bound, lets);
    }
    case "member":
      return `${exprKey(e.receiver)}.${e.member}`;
    case "method-call":
      return e.isCollectionOp && KEEPS_ELEMENTS.has(e.member)
        ? sourceOf(e.receiver, lets)
        : undefined;
    default:
      return undefined;
  }
}

function typeOf(e: ExprIR): TypeIR | undefined {
  switch (e.kind) {
    case "paren":
      return typeOf(e.inner);
    case "ref":
      return e.type;
    case "member":
      return e.memberType;
    case "method-call":
      return e.resultType ?? (e.isCollectionOp ? e.receiverType : undefined);
    case "call":
      return e.resultType;
    default:
      return undefined;
  }
}

/** `e` as it is stored at `place`. */
function owned(
  e: ExprIR,
  place: string,
  changeable: ReadonlySet<string>,
  lets: ReadonlyMap<string, ExprIR>,
): ExprIR {
  const at = (x: ExprIR): ExprIR => owned(x, place, changeable, lets);
  const built = (x: ExprIR): ExprIR =>
    x.kind === "lambda" && x.body ? { ...x, body: owned(x.body, "", changeable, lets) } : x;
  switch (e.kind) {
    case "paren":
      return { ...e, inner: at(e.inner) };
    case "ternary":
      // biome-ignore lint/suspicious/noThenProperty: the ternary IR node's branch field is named `then`
      return { ...e, then: at(e.then), otherwise: at(e.otherwise) };
    case "coalesce":
      return { ...e, left: at(e.left), fallback: at(e.fallback) };
    case "list":
      return { ...e, elements: e.elements.map(at) };
    case "match":
      return {
        ...e,
        arms: e.arms.map((a) => ({ ...a, value: at(a.value) })),
        variantArms: e.variantArms.map((a) => ({ ...a, value: at(a.value) })),
        ...(e.otherwise ? { otherwise: at(e.otherwise) } : {}),
      };
    // The parts a new part is built around: no place of the aggregate yet.
    case "new":
      return {
        ...e,
        fields: e.fields.map((f) => ({ ...f, value: owned(f.value, "", changeable, lets) })),
      };
    case "method-call":
      if (e.isCollectionOp && e.member === LIST_PLUS_ITEM)
        return { ...e, receiver: at(e.receiver), args: e.args.map(at) };
      // `others.map(o => Line { …, box: o.box })` answers what its lambda builds.
      if (e.isCollectionOp && e.member === "map") return { ...e, args: e.args.map(built) };
      break;
    default:
      break;
  }
  const type = typeOf(e);
  const part = partOf(type);
  if (type && part !== undefined && changeable.has(part)) {
    return sourceOf(e, lets) === place ? e : copyOf(e, type);
  }
  return e;
}

const copyOf = (e: ExprIR, type: TypeIR): ExprIR => ({
  kind: "method-call",
  receiver: e,
  member: PART_COPY,
  args: [],
  receiverType: type,
  resultType: type,
  isCollectionOp: true,
});
