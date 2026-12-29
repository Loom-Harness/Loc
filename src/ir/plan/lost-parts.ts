// Which writes through a reference reach a part that has left the aggregate.
//
// `let l = lines.get(id)  lines -= l  l.qty := 1` writes to a part nobody stores.
// A body that shows it is refused: the part was taken out by name, or the list or
// part it stood in was replaced by something not made from it.  Taken out in one of
// two branches counts, since the write after them is lost whenever that one ran.
//
// What a body only allows (a `where` may leave the part out, an operation it calls
// may remove it) is checked when it runs: the write then asks the list whether it
// still holds the part, and fails when it does not.  The check stands at the write,
// not at the end of the body, since a part may be written first and removed after.

import { PART_GET, PART_HELD } from "../../util/collection-ops.js";
import type { AggregateIR, ExprIR, PathIR, StmtIR, TypeIR } from "../types/loom-ir.js";
import { isPartGet } from "../util/collection-op-site.js";
import { blockAlwaysReturns } from "../util/if-normal-form.js";
import { calledKey } from "../util/operation-calls.js";
import { mapExprChildren, walkExprDeep, walkStmtChildren, walkStmtsDeep } from "../util/walk.js";
import { letOf, readPlace, sourceOf, writtenPlace } from "./part-places.js";
import { partWritingBodies } from "./part-writes.js";

export interface LostPartWrite {
  write: StmtIR;
  /** The local the write goes through, and the field it names; of a call, the operation. */
  name: string;
  member: string;
  calls?: true;
}

type Host = Pick<AggregateIR, "operations"> & Partial<Pick<AggregateIR, "parts">>;
type PartCall = Extract<ExprIR, { kind: "call"; callKind: "part-operation" }>;

interface Scope {
  lets: Map<string, ExprIR>;
  /** The locals whose part has left. */
  gone: Set<string>;
  /** The locals whose part may have. */
  doubted: Set<string>;
}

interface Found {
  lost: LostPartWrite[];
  /** The writes and the calls of a part's operation to check when they run, each with the
   *  reference that checks it. */
  held: Map<StmtIR | ExprIR, ExprIR>;
  /** The operations that may take a part out of the aggregate. */
  removers: ReadonlySet<string>;
}

export const lostPartWrites = (agg: Host, body: readonly StmtIR[]): LostPartWrite[] =>
  judge(agg, body).lost;

/** The writes and part calls of `body` whose part may have left, each with the reference
 *  that checks it. */
export const heldWrites = (
  agg: Host,
  body: readonly StmtIR[],
): ReadonlyMap<StmtIR | ExprIR, ExprIR> => judge(agg, body).held;

/** Whether some body of the aggregate checks a write when it runs. */
export const checksHeldParts = (agg: Host & Parameters<typeof partWritingBodies>[0]): boolean =>
  partWritingBodies(agg).some((body) => heldWrites(agg, body).size > 0);

function judge(agg: Host, body: readonly StmtIR[]): Found {
  const found: Found = { lost: [], held: new Map(), removers: removersOf(agg) };
  inBody(body, { lets: new Map(), gone: new Set(), doubted: new Set() }, found);
  return found;
}

/** Whether a statement, or one inside it, puts something else where parts stood. */
function removesPart(top: StmtIR): boolean {
  let removes = false;
  walkStmtsDeep(top, (s) => {
    if (s.kind === "remove") removes ||= isPart(s.elementType);
    if (s.kind === "assign") removes ||= isPart(s.targetType);
  });
  return removes;
}

function isPart(t: TypeIR): boolean {
  if (t.kind === "optional") return isPart(t.inner);
  if (t.kind === "array") return isPart(t.element);
  return t.kind === "entity" && t.declKind === "part";
}

/** The operations the expressions of `s` itself run, its nested statements left out. */
function callsOf(s: StmtIR): { key: string; on?: PartCall }[] {
  const calls: { key: string; on?: PartCall }[] =
    s.kind === "call" && s.target === "private-operation" ? [{ key: calledKey(s) }] : [];
  walkStmtChildren(s, (top) =>
    walkExprDeep(top, (e) => {
      if (e.kind !== "call") return;
      if (e.callKind === "private-operation") calls.push({ key: calledKey(e) });
      if (e.callKind === "part-operation") calls.push({ key: calledKey(e), on: e });
    }),
  );
  return calls;
}

/** The operations that take a part out, themselves or through one they call. */
function removersOf(agg: Host): ReadonlySet<string> {
  const out = new Set<string>();
  const calls = new Map<string, string[]>();
  const declared = [
    ...agg.operations.map((o) => [calledKey(o), o] as const),
    ...(agg.parts ?? []).flatMap((p) =>
      p.operations.map((o) => [calledKey({ part: p.name, name: o.name }), o] as const),
    ),
  ];
  for (const [key, o] of declared) {
    if (o.statements.some(removesPart)) out.add(key);
    const called: string[] = [];
    for (const top of o.statements)
      walkStmtsDeep(top, (s) => called.push(...callsOf(s).map((c) => c.key)));
    calls.set(key, called);
  }
  for (let grew = out.size > 0; grew; ) {
    grew = false;
    for (const [name, called] of calls) {
      if (out.has(name) || !called.some((c) => out.has(c))) continue;
      out.add(name);
      grew = true;
    }
  }
  return out;
}

function inBody(stmts: readonly StmtIR[], scope: Scope, found: Found): void {
  /** The bodies of which one runs, each from here; what one takes out is gone after. */
  const branches = (bodies: readonly (readonly StmtIR[])[]): void => {
    const before = { gone: [...scope.gone], doubted: [...scope.doubted] };
    for (const body of bodies) {
      const gone = new Set(before.gone);
      const doubted = new Set(before.doubted);
      inBody(body, { lets: new Map(scope.lets), gone, doubted }, found);
      if (blockAlwaysReturns(body)) continue;
      for (const name of gone) scope.gone.add(name);
      for (const name of doubted) scope.doubted.add(name);
    }
  };
  /** Whether `s` writes through a local whose part has left, reported when it does. */
  const isLost = (s: Extract<StmtIR, { target: PathIR }>): boolean => {
    const { into } = s.target;
    const through = into && letsIn(into.ref).find((name) => scope.gone.has(name));
    if (!into) return false;
    if (through !== undefined) {
      found.lost.push({ write: s, name: through, member: into.member });
      return true;
    }
    if (letsIn(into.ref).some((name) => scope.doubted.has(name)))
      found.held.set(s, checked(into.ref, into.member, scope.lets));
    return false;
  };
  /** A call changes the part it is made on, so it is judged as a write of one. */
  const judgeCall = (s: StmtIR, call: PartCall): void => {
    const through = letsIn(call.on);
    const gone = through.find((name) => scope.gone.has(name));
    if (gone !== undefined)
      found.lost.push({ write: s, name: gone, member: call.name, calls: true });
    else if (through.some((name) => scope.doubted.has(name)))
      found.held.set(call, checked(call.on, call.name, scope.lets));
  };
  for (const s of stmts) {
    const calls = callsOf(s);
    const removes = calls.some(({ key }) => found.removers.has(key));
    // Of several calls in one statement, any may run after the one that removes.
    if (removes && calls.length > 1) leave(scope, scope.doubted, () => true);
    for (const { on } of calls) if (on) judgeCall(s, on);
    if (removes) leave(scope, scope.doubted, () => true);
    switch (s.kind) {
      case "let":
        scope.lets.set(s.name, s.expr);
        scope.gone.delete(s.name);
        scope.doubted.delete(s.name);
        break;
      case "if":
        branches([s.thenBody, s.elseBody ?? []]);
        break;
      case "variant-match":
        branches([...s.arms.map((a) => a.body), s.elseBody ?? []]);
        break;
      case "for-each": {
        // The variable refers to each part of the list, and what one turn takes out is
        // gone in the next.
        const turn = (into: Found): void => {
          const lets = new Map(scope.lets);
          if (s.elementType.kind === "entity") lets.set(s.var, selected(s));
          const gone = new Set(scope.gone);
          const doubted = new Set(scope.doubted);
          gone.delete(s.var);
          doubted.delete(s.var);
          inBody(s.body, { lets, gone, doubted }, into);
          for (const name of gone) scope.gone.add(name);
          for (const name of doubted) scope.doubted.add(name);
        };
        turn({ ...found, lost: [], held: new Map() });
        turn(found);
        break;
      }
      case "assign":
        if (!isLost(s)) replaced(scope, writtenPlace(s.target), s.value);
        break;
      case "add":
        isLost(s);
        break;
      case "remove": {
        if (isLost(s)) break;
        // Another reference may name the part taken out.
        const place = writtenPlace(s.target);
        leave(scope, scope.doubted, (_, get) => placesOf(get).includes(place));
        const taken = letOf(s.value, scope.lets);
        if (taken !== undefined) leave(scope, scope.gone, (name) => name === taken);
        break;
      }
      case "append":
      case "call":
      case "emit":
      case "expression":
      case "precondition":
      case "requires":
      case "return":
        break;
      default: {
        const unhandled: never = s;
        void unhandled;
      }
    }
  }
}

/** A part of the list a loop walks, as a selection of it. */
const selected = (loop: Extract<StmtIR, { kind: "for-each" }>): ExprIR => ({
  kind: "method-call",
  receiver: loop.iterable,
  member: PART_GET,
  args: [],
  receiverType: { kind: "array", element: loop.elementType },
  isCollectionOp: true,
});

const letsIn = (e: ExprIR): string[] => {
  const names: string[] = [];
  walkExprDeep(e, (x) => {
    if (x.kind === "ref" && x.refKind === "let") names.push(x.name);
  });
  return names;
};

/** The parts `value` puts in the place of what stood at `place`. */
function replaced(scope: Scope, place: string, value: ExprIR): void {
  const made = madeFrom(value, place, scope.lets);
  const kept = made ? [] : letsIn(value);
  leave(
    scope,
    made ? scope.doubted : scope.gone,
    (name, get) => !kept.includes(name) && placesOf(get).includes(place),
  );
}

/** Whether `value` is made from the list at `place`, so it may still hold its parts. */
function madeFrom(value: ExprIR, place: string, lets: ReadonlyMap<string, ExprIR>): boolean {
  let made = sourceOf(value, lets) === place;
  walkExprDeep(value, (x) => {
    made ||= readPlace(x) === place || sourceOf(x, lets) === place;
  });
  return made;
}

/** Every place on the way to the part `get` selects, from the inside out. */
function placesOf(get: ExprIR): string[] {
  const places: string[] = [];
  let at: ExprIR | undefined = get.kind === "method-call" ? get.receiver : undefined;
  while (at) {
    const place = readPlace(at);
    if (place !== undefined) places.push(place);
    at = at.kind === "member" || at.kind === "paren" ? innerOf(at) : undefined;
  }
  return places;
}

const innerOf = (e: Extract<ExprIR, { kind: "member" | "paren" }>): ExprIR =>
  e.kind === "paren" ? e.inner : e.receiver;

/** Puts in `into` the references `left` names, with the ones reached through them. */
function leave(
  scope: Scope,
  into: Set<string>,
  left: (name: string, get: ExprIR) => boolean,
): void {
  for (const [name, get] of scope.lets) {
    if (!isPartGet(get)) continue;
    if (left(name, get) || letsIn(get).some((n) => into.has(n))) into.add(name);
  }
}

/** `ref`, with each reference in it checked against the list it was selected from. */
function checked(ref: ExprIR, member: string, lets: ReadonlyMap<string, ExprIR>): ExprIR {
  const get = ref.kind === "ref" && ref.refKind === "let" ? lets.get(ref.name) : undefined;
  if (get?.kind !== "method-call" || !isPartGet(get))
    return mapExprChildren(ref, (c) => checked(c, member, lets));
  return {
    kind: "method-call",
    receiver: checked(get.receiver, member, lets),
    member: PART_HELD,
    args: [ref, { kind: "literal", lit: "string", value: member }],
    receiverType: get.receiverType,
    ...(get.resultType ? { resultType: get.resultType } : {}),
    isCollectionOp: true,
  };
}
