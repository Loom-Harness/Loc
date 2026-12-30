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

import { LIST_PLUS_ITEM, PART_COPY } from "../../util/collection-ops.js";
import type {
  AggregateIR,
  EntityPartIR,
  ExprIR,
  PathIR,
  StmtIR,
  TypeIR,
} from "../types/loom-ir.js";
import { mapExprChildren, mapStmtChildExprs, walkStmtExprsDeep } from "../util/walk.js";
import { heldWrites } from "./lost-parts.js";
import { letOf, sourceOf, writtenPlace } from "./part-places.js";
import { partWritingBodies } from "./part-writes.js";

type Host = Pick<AggregateIR, "parts" | "operations" | "creates" | "appliers"> &
  Partial<Pick<AggregateIR, "functions">>;

/** The part `t` is, or is a list of. */
function partOf(t: TypeIR | undefined): string | undefined {
  if (t?.kind === "optional") return partOf(t.inner);
  if (t?.kind === "array") return partOf(t.element);
  return t?.kind === "entity" && t.declKind === "part" ? t.name : undefined;
}

/** What a store of a part is judged by. */
interface Scope {
  agg: Host;
  lets: ReadonlyMap<string, ExprIR>;
  /** The `let`s that hold a part the body built and has not stored yet. */
  fresh: Set<string>;
  /** The reference a write goes through, where its part may have left (`heldWrites`). */
  held: ReadonlyMap<StmtIR | ExprIR, ExprIR>;
}

/** `stmts`, with a copy (`PART_COPY`) of each stored part a statement puts in
 *  another place, and a check (`PART_HELD`) where a write may reach a part that has left. */
export function withPartCopies(agg: Host, stmts: readonly StmtIR[]): StmtIR[] {
  if (agg.parts.length === 0) return [...stmts];
  const held = heldWrites(agg, stmts);
  const out = inBody(stmts, { agg, lets: new Map(), fresh: new Set(), held });
  if (![...held.keys()].some((k) => k.kind === "call" && "callKind" in k)) return out;
  const checking = (e: ExprIR): ExprIR => {
    const on = held.get(e);
    const next = mapExprChildren(e, checking);
    return on && next.kind === "call" && next.callKind === "part-operation"
      ? { ...next, on }
      : next;
  };
  return out.map((s) => mapStmtChildExprs(s, checking));
}

/** `agg` for a body of its part `part`, whose functions are the part's own. */
export const partHost = <A extends Host>(agg: A, part: Pick<EntityPartIR, "functions">): A => ({
  ...agg,
  functions: part.functions,
});

/** The parts some body copies, and the parts those hold. */
export function copiedParts(agg: Host): ReadonlySet<string> {
  const out = new Set<string>();
  const add = (name: string): void => {
    if (out.has(name)) return;
    out.add(name);
    for (const c of agg.parts.find((p) => p.name === name)?.contains ?? []) add(c.partName);
  };
  const own = partWritingBodies({ ...agg, parts: [] }).map((body) => [agg, body] as const);
  const ofParts = agg.parts.flatMap((p) =>
    p.operations.map((o) => [partHost(agg, p), o.statements] as const),
  );
  for (const [host, body] of [...own, ...ofParts])
    for (const s of withPartCopies(host, body))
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
  const targetOf = (s: Extract<StmtIR, { target: PathIR }>): PathIR => {
    const ref = scope.held.get(s);
    const { into } = s.target;
    return ref && into ? { ...s.target, into: { ...into, ref } } : s.target;
  };
  return stmts.map((s): StmtIR => {
    switch (s.kind) {
      case "let":
        lets.set(s.name, s.expr);
        if (isBuilt(s.expr, scope)) scope.fresh.add(s.name);
        else scope.fresh.delete(s.name);
        return s;
      case "assign":
        return {
          ...s,
          target: targetOf(s),
          value: owned(s.value, writtenPlace(s.target), scope),
        };
      // An item added to the list it is in stands there twice.
      case "add":
        return { ...s, target: targetOf(s), value: owned(s.value, "", scope) };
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
      // The body runs once per element, so a part built outside it is stored more than once.
      case "for-each":
        return { ...s, body: inBody(s.body, { ...scope, fresh: new Set() }) };
      case "remove":
        return { ...s, target: targetOf(s) };
      case "append":
      case "call":
      case "emit":
      case "expression":
      case "precondition":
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
  if (!type || partOf(type) === undefined) return e;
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
