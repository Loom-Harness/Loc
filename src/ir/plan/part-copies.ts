// Where a stored part is put in a second place.
//
// A body may put a part it already has somewhere else in the aggregate
// (`quote := spare`, `others += l`), or in its own list once more (`lines += l`).
// What it stores there is a part of its own, with the value of the first at that
// moment and an id of its own: one object in two places would change in both, and
// two parts under one id could not be told apart, by `get` or by a table's key.
// So such a store takes a copy.  What stays in its own containment
// (`lines := lines.where(…)`) is not copied: a reference bound before
// (`let l = lines.get(id)`) goes on naming the part the aggregate holds.  Nor is
// a part the body built (`let l = Line { … }  lines += l`): the first store takes
// the part itself, with the id the body may have read off it, and a later one a
// copy.

import { LIST_PLUS_ITEM, PART_COPY, PART_GET } from "../../util/collection-ops.js";
import { exprKey } from "../enrich/mask-flow.js";
import type { AggregateIR, ExprIR, PathIR, StmtIR, TypeIR } from "../types/loom-ir.js";
import { walkStmtExprsDeep } from "../util/walk.js";
import { partWritesOf, partWritingBodies, selectsPartById } from "./part-writes.js";

type Host = Pick<AggregateIR, "parts" | "operations" | "creates" | "appliers"> &
  Partial<Pick<AggregateIR, "functions">>;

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

/** The parts a shared object would show in both places: the ones that change in
 *  place, or hold one that does, and every part where a body selects one by its id. */
function changeableParts(agg: Host): ReadonlySet<string> {
  if (selectsPartById(agg)) return new Set(agg.parts.map((p) => p.name));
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

/** What a store of a part is judged by. */
interface Scope {
  agg: Host;
  changeable: ReadonlySet<string>;
  lets: ReadonlyMap<string, ExprIR>;
  /** The `let`s that hold a part the body built and has not stored yet. */
  fresh: Set<string>;
}

/** `stmts`, with a copy (`PART_COPY`) of each stored part a statement puts in
 *  another place. */
export function withPartCopies(agg: Host, stmts: readonly StmtIR[]): StmtIR[] {
  const changeable = changeableParts(agg);
  return changeable.size === 0
    ? [...stmts]
    : inBody(stmts, { agg, changeable, lets: new Map(), fresh: new Set() });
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

function inBody(stmts: readonly StmtIR[], outer: Scope): StmtIR[] {
  const lets = new Map(outer.lets);
  const scope: Scope = { ...outer, lets };
  /** The bodies of which one runs: a part stored in any of them is stored. */
  const branches = (...bodies: (readonly StmtIR[] | undefined)[]): (StmtIR[] | undefined)[] => {
    const before = [...scope.fresh];
    const left: ReadonlySet<string>[] = [];
    const out = bodies.map((body) => {
      if (!body) return undefined;
      const fresh = new Set(before);
      left.push(fresh);
      return inBody(body, { ...scope, fresh });
    });
    for (const name of before) if (left.some((f) => !f.has(name))) scope.fresh.delete(name);
    return out;
  };
  return stmts.map((s): StmtIR => {
    switch (s.kind) {
      case "let":
        lets.set(s.name, s.expr);
        if (isBuilt(s.expr, scope)) scope.fresh.add(s.name);
        else scope.fresh.delete(s.name);
        return s;
      case "assign":
        return { ...s, value: owned(s.value, writtenPlace(s.target), scope) };
      // An item added to the list it is in stands there twice.
      case "add":
        return { ...s, value: owned(s.value, "", scope) };
      case "if": {
        const [thenBody, elseBody] = branches(s.thenBody, s.elseBody);
        return { ...s, thenBody: thenBody!, ...(elseBody ? { elseBody } : {}) };
      }
      case "variant-match": {
        const bodies = branches(...s.arms.map((a) => a.body), s.elseBody);
        const elseBody = bodies.at(-1);
        return {
          ...s,
          arms: s.arms.map((a, i) => ({ ...a, body: bodies[i]! })),
          ...(elseBody ? { elseBody } : {}),
        };
      }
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
export function writtenPlace({ into, segments }: PathIR): string {
  return into ? `${exprKey(into.ref)}.${into.member}` : segments.join(".");
}

/** The containment `e` names by its path, in the spelling of `writtenPlace`. */
export function readPlace(e: ExprIR): string | undefined {
  if (e.kind === "paren") return readPlace(e.inner);
  if (e.kind === "ref" && e.refKind === "this-prop") return e.name;
  return e.kind === "member" ? `${exprKey(e.receiver)}.${e.member}` : undefined;
}

/** The containment `e` reads a part or a list of them out of, in the spelling
 *  of `writtenPlace`; undefined when that is not known. */
export function sourceOf(e: ExprIR, lets: ReadonlyMap<string, ExprIR>): string | undefined {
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

/** Whether every part `e` answers was built by evaluating it. */
function isBuilt(e: ExprIR, scope: Scope): boolean {
  const all = (...xs: (ExprIR | undefined)[]): boolean => xs.every((x) => !x || isBuilt(x, scope));
  switch (e.kind) {
    case "new":
      return true;
    case "paren":
      return isBuilt(e.inner, scope);
    case "ternary":
      return all(e.then, e.otherwise);
    case "list":
      return all(...e.elements);
    case "match":
      return all(...[...e.arms, ...e.variantArms].map((a) => a.value), e.otherwise);
    case "ref": {
      const bound = e.refKind === "let" ? scope.lets.get(e.name) : undefined;
      return bound !== undefined && isBuilt(bound, scope);
    }
    case "call": {
      if (e.callKind !== "function") return false;
      const body = scope.agg.functions?.find((f) => f.name === e.name)?.body;
      return (
        body !== undefined && "expr" in body && isBuilt(body.expr, { ...scope, lets: new Map() })
      );
    }
    case "method-call":
      if (e.isCollectionOp && e.member === LIST_PLUS_ITEM) return all(e.receiver, ...e.args);
      if (!e.isCollectionOp || e.member !== "map") return false;
      return e.args.every((a) => a.kind === "lambda" && a.body && isBuilt(a.body, scope));
    default:
      return false;
  }
}

/** The `let` whose value `e` names, through any `let` that only renames it. */
export function letOf(e: ExprIR, lets: ReadonlyMap<string, ExprIR>): string | undefined {
  if (e.kind === "paren") return letOf(e.inner, lets);
  if (e.kind !== "ref" || e.refKind !== "let") return undefined;
  const bound = lets.get(e.name);
  return (bound && letOf(bound, lets)) ?? e.name;
}

/** `e` as it is stored at `place`; at none (`""`), as a part of its own. */
function owned(e: ExprIR, place: string, scope: Scope): ExprIR {
  const at = (x: ExprIR): ExprIR => owned(x, place, scope);
  // A lambda runs once per element, so a part built outside it is stored more than once.
  const built = (x: ExprIR): ExprIR =>
    x.kind === "lambda" && x.body
      ? { ...x, body: owned(x.body, "", { ...scope, fresh: new Set() }) }
      : x;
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
        fields: e.fields.map((f) => ({ ...f, value: owned(f.value, "", scope) })),
      };
    case "method-call":
      if (e.isCollectionOp && e.member === LIST_PLUS_ITEM)
        return {
          ...e,
          receiver: at(e.receiver),
          args: e.args.map((a) => owned(a, "", scope)),
        };
      // `others.map(o => Line { …, box: o.box })` answers what its lambda builds.
      if (e.isCollectionOp && e.member === "map") return { ...e, args: e.args.map(built) };
      break;
    default:
      break;
  }
  const type = typeOf(e);
  const part = partOf(type);
  if (!type || part === undefined || !scope.changeable.has(part)) return e;
  if (place !== "" && sourceOf(e, scope.lets) === place) return e;
  if (isBuilt(e, scope)) {
    const held = letOf(e, scope.lets);
    if (held === undefined || scope.fresh.delete(held)) return e;
  }
  return copyOf(e, type);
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
