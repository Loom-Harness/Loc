// Which loops of an operation change the list they walk.
//
// `for l in lines { … }` walks the list as it is when the loop starts.  A body
// that adds to or removes from that list would be asking for something else, a
// walk over a list that grows under it, so it is refused rather than given a
// meaning per target.  The write may stand in the loop itself, in an operation
// the loop calls, or in the fold of an event it emits.

import type { AggregateIR, ExprIR, StmtIR } from "../types/loom-ir.js";
import { walkStmtExprsDeep, walkStmtsDeep } from "../util/walk.js";
import { readPlace, writtenPlace } from "./part-places.js";

type Host = Pick<AggregateIR, "operations" | "appliers">;
type Loop = Extract<StmtIR, { kind: "for-each" }>;
type Write = Extract<StmtIR, { kind: "assign" | "add" | "remove" }>;

export interface WalkedListWrite {
  loop: Loop;
  /** The list, as its path is written. */
  list: string;
  /** How the loop's body reaches the write. */
  how: { kind: "writes" } | { kind: "calls" | "emits"; name: string };
}

/** A list the aggregate holds: the key that says two reads read the same one,
 *  and the path as it is written. */
interface Held {
  key: string;
  text: string;
}

export function walkedListWrites(agg: Host, body: readonly StmtIR[]): WalkedListWrite[] {
  const out: WalkedListWrite[] = [];
  inBody(body, new Map(), (loop, held) => {
    for (const { key, text } of held) {
      const how = writerOf(agg, loop.body, key);
      if (how) out.push({ loop, list: text, how });
    }
  });
  return out;
}

const isWrite = (s: StmtIR): s is Write =>
  s.kind === "assign" || s.kind === "add" || s.kind === "remove";

/** The folds of the event `s` raises, on an event-sourced aggregate. */
const foldsOf = (agg: Host, s: StmtIR) =>
  s.kind === "emit" ? (agg.appliers ?? []).filter((a) => a.event === s.eventName) : [];

/** Tells `see` of every loop, with the aggregate's lists it may walk. */
function inBody(
  stmts: readonly StmtIR[],
  outer: ReadonlyMap<string, ExprIR>,
  see: (loop: Loop, held: Held[]) => void,
): void {
  const lets = new Map(outer);
  for (const s of stmts) {
    if (s.kind === "let") lets.set(s.name, s.expr);
    else if (s.kind === "for-each") {
      see(s, heldLists(s.iterable, lets));
      inBody(s.body, lets, see);
    } else if (s.kind === "if") {
      inBody(s.thenBody, lets, see);
      inBody(s.elseBody ?? [], lets, see);
    } else if (s.kind === "variant-match") {
      for (const a of s.arms) inBody(a.body, lets, see);
      inBody(s.elseBody ?? [], lets, see);
    }
  }
}

/** The aggregate's own lists `e` may be.  A list made from one (`where`, `map`,
 *  `+`) is a new list, so it is none. */
function heldLists(e: ExprIR, lets: ReadonlyMap<string, ExprIR>): Held[] {
  const of = (x: ExprIR | undefined): Held[] => (x ? heldLists(x, lets) : []);
  switch (e.kind) {
    case "paren":
      return of(e.inner);
    case "ref":
      if (e.refKind === "this-prop") return [{ key: e.name, text: e.name }];
      return e.refKind === "let" ? of(lets.get(e.name)) : [];
    case "member":
      return [{ key: readPlace(e)!, text: `${pathText(e.receiver)}${e.member}` }];
    case "ternary":
      return [...of(e.then), ...of(e.otherwise)];
    case "coalesce":
      return [...of(e.left), ...of(e.fallback)];
    case "match":
      return [...e.arms, ...e.variantArms].flatMap((a) => of(a.value)).concat(of(e.otherwise));
    default:
      return [];
  }
}

const pathText = (e: ExprIR): string =>
  e.kind === "ref"
    ? `${e.name}.`
    : e.kind === "member"
      ? `${pathText(e.receiver)}${e.member}.`
      : "";

/** How running `body` writes the list `key`, or undefined when it does not. */
function writerOf(
  agg: Host,
  body: readonly StmtIR[],
  key: string,
): WalkedListWrite["how"] | undefined {
  let how: WalkedListWrite["how"] | undefined;
  for (const top of body) {
    walkStmtsDeep(top, (s) => {
      if (isWrite(s) && writtenPlace(s.target) === key) how ??= { kind: "writes" };
      for (const fold of foldsOf(agg, s))
        if (writes(agg, fold.statements, key)) how ??= { kind: "emits", name: fold.event };
    });
    for (const name of callsOf([top]))
      if (writes(agg, bodyOf(agg, name), key)) how ??= { kind: "calls", name };
  }
  return how;
}

const bodyOf = (agg: Host, name: string): readonly StmtIR[] =>
  agg.operations.find((o) => o.name === name)?.statements ?? [];

/** The sibling operations `stmts` call, as a statement or inside a value. */
function callsOf(stmts: readonly StmtIR[]): ReadonlySet<string> {
  const out = new Set<string>();
  for (const top of stmts) {
    walkStmtsDeep(top, (s) => {
      if (s.kind === "call" && s.target === "private-operation") out.add(s.name);
    });
    walkStmtExprsDeep(top, (e) => {
      if (e.kind === "call" && e.callKind === "private-operation") out.add(e.name);
    });
  }
  return out;
}

/** Whether running `body`, with every operation it calls, writes the list. */
function writes(agg: Host, body: readonly StmtIR[], key: string): boolean {
  const seen = new Set<string>();
  const work: (readonly StmtIR[])[] = [body];
  for (let stmts = work.pop(); stmts; stmts = work.pop()) {
    let found = false;
    for (const top of stmts) {
      walkStmtsDeep(top, (s) => {
        found ||= isWrite(s) && writtenPlace(s.target) === key;
        for (const fold of foldsOf(agg, s)) {
          if (seen.has(`on ${fold.event}`)) continue;
          seen.add(`on ${fold.event}`);
          work.push(fold.statements);
        }
      });
    }
    if (found) return true;
    for (const name of callsOf(stmts)) {
      if (seen.has(name)) continue;
      seen.add(name);
      work.push(bodyOf(agg, name));
    }
  }
  return false;
}
