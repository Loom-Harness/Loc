// Which writes through a reference reach a part that has left the aggregate.
//
// `let l = lines.get(id)  lines -= l  l.qty := 1` writes to a part nobody stores.
// A body that shows it is refused: the part was taken out by name, or the list or
// part it stood in was replaced by something not made from it.  Taken out in one of
// two branches counts, since the write after them is lost whenever that one ran.
// What a body does not show (a `where` that leaves the part out, an operation it
// calls) is the author's.

import type { ExprIR, PathIR, StmtIR } from "../types/loom-ir.js";
import { isPartGet } from "../util/collection-op-site.js";
import { blockAlwaysReturns } from "../util/if-normal-form.js";
import { walkExprDeep } from "../util/walk.js";
import { letOf, readPlace, sourceOf, writtenPlace } from "./part-copies.js";

export interface LostPartWrite {
  write: StmtIR;
  /** The local the write goes through, and the field it names. */
  name: string;
  member: string;
}

interface Scope {
  lets: Map<string, ExprIR>;
  /** The locals whose part has left. */
  gone: Set<string>;
}

export function lostPartWrites(body: readonly StmtIR[]): LostPartWrite[] {
  const out: LostPartWrite[] = [];
  inBody(body, { lets: new Map(), gone: new Set() }, out);
  return out;
}

function inBody(stmts: readonly StmtIR[], scope: Scope, out: LostPartWrite[]): void {
  /** The bodies of which one runs, each from here; what one takes out is gone after. */
  const branches = (bodies: readonly (readonly StmtIR[])[]): void => {
    const before = new Set(scope.gone);
    for (const body of bodies) {
      const gone = new Set(before);
      inBody(body, { lets: new Map(scope.lets), gone }, out);
      if (!blockAlwaysReturns(body)) for (const name of gone) scope.gone.add(name);
    }
  };
  /** Whether `s` writes through a local whose part has left, reported when it does. */
  const isLost = (s: Extract<StmtIR, { target: PathIR }>): boolean => {
    const { into } = s.target;
    const through = into && letsIn(into.ref).find((name) => scope.gone.has(name));
    if (!into || through === undefined) return false;
    out.push({ write: s, name: through, member: into.member });
    return true;
  };
  for (const s of stmts) {
    switch (s.kind) {
      case "let":
        scope.lets.set(s.name, s.expr);
        scope.gone.delete(s.name);
        break;
      case "if":
        branches([s.thenBody, s.elseBody ?? []]);
        break;
      case "variant-match":
        branches([...s.arms.map((a) => a.body), s.elseBody ?? []]);
        break;
      case "assign":
        if (!isLost(s)) replaced(scope, writtenPlace(s.target), s.value);
        break;
      case "add":
        isLost(s);
        break;
      case "remove": {
        const taken = isLost(s) ? undefined : letOf(s.value, scope.lets);
        if (taken !== undefined) leave(scope, (name) => name === taken);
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

const letsIn = (e: ExprIR): string[] => {
  const names: string[] = [];
  walkExprDeep(e, (x) => {
    if (x.kind === "ref" && x.refKind === "let") names.push(x.name);
  });
  return names;
};

/** The parts `value` puts in the place of what stood at `place`. */
function replaced(scope: Scope, place: string, value: ExprIR): void {
  if (madeFrom(value, place, scope.lets)) return;
  const kept = letsIn(value);
  leave(scope, (name, get) => !kept.includes(name) && placesOf(get).includes(place));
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

/** Marks the references `left` names as gone, with the ones reached through them. */
function leave(scope: Scope, left: (name: string, get: ExprIR) => boolean): void {
  for (const [name, get] of scope.lets) {
    if (!isPartGet(get)) continue;
    if (left(name, get) || letsIn(get).some((n) => scope.gone.has(n))) scope.gone.add(name);
  }
}
