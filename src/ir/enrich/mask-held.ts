// Which conditions let a caller past a mask (`mask-flow.ts`).
//
// A mask and a gate read an absent claim one way, a body another.  Of a caller without the
// claim, `mask unless currentUser.desk != "north"` is not true, and neither is
// `requires currentUser.desk != "north"` (`claimAwareView`, `src/ir/plan/absent-claims.ts`),
// nor a `precondition` of the same text.
// A branch means what it says: there the same text is true.  So a gate holds a mask of the
// same terms, and a branch holds it only where its terms are those of the
// mask with the absent-claim rule written into it: `currentUser.desk != null and …`.
//
// What a caller has passed is a set of keys: the terms of each gate (`exprKey`), and every
// term known to be true as it is written (`AS_WRITTEN`).

import type { ExprIR } from "../types/loom-ir.js";
import {
  absentableClaims,
  admitsOnlyOnTrue,
  type ClaimReading,
  present,
} from "../util/row-scope.js";

export const withoutOrigin = (k: string, v: unknown): unknown => (k === "origin" ? undefined : v);

/** The structural identity of an expression, source position aside. */
export const exprKey = (e: ExprIR): string => JSON.stringify(e, withoutOrigin);

/** `a && b` → its terms. */
export function conjunctsOf(e: ExprIR): ExprIR[] {
  if (e.kind === "paren") return conjunctsOf(e.inner);
  return e.kind === "binary" && e.op === "&&"
    ? [...conjunctsOf(e.left), ...conjunctsOf(e.right)]
    : [e];
}

/** Where nobody said which claims a caller can lack, each one counts as one. */
const ANY_CLAIM: ClaimReading = {
  mayLack: () => true,
  present,
  shownBy: () => true,
};

const AS_WRITTEN = "as written ";
const EITHER = "either ";

/** What a comparison is written with that says nothing of what it asks. */
const ASIDE: ReadonlySet<string> = new Set(["origin", "leftType", "rightType", "resultType"]);

const isExpr = (v: unknown): v is ExprIR => typeof v === "object" && v !== null && "kind" in v;

/** `e` without the parentheses around it.  A permission query is one that means something. */
function bare(e: ExprIR): ExprIR {
  let x = e;
  while (x.kind === "paren" && !x.can) x = x.inner;
  return x;
}

const atomKey = (e: ExprIR): string =>
  JSON.stringify(bare(e), (k, v) => (ASIDE.has(k) ? undefined : isExpr(v) ? bare(v) : v));

/** The terms that are all true where `e` is `want`, with every `not` moved to the
 *  comparison it is about. */
function termKeys(e: ExprIR, want = true): string[] {
  const x = bare(e);
  if (x.kind === "unary" && x.op === "!") return termKeys(x.operand, !want);
  if (x.kind === "binary" && (x.op === "&&" || x.op === "||")) {
    const sides = [termKeys(x.left, want), termKeys(x.right, want)];
    if ((x.op === "&&") === want) return sides.flat();
    return [EITHER + JSON.stringify([...new Set(sides.flatMap(alternatives))].sort())];
  }
  if (x.kind === "binary" && !want && (x.op === "==" || x.op === "!="))
    return [atomKey({ ...x, op: x.op === "==" ? "!=" : "==" })];
  return [want ? atomKey(x) : `not ${atomKey(x)}`];
}

/** The alternatives one side of an `or` offers: those of its own `or`, else itself. */
const alternatives = (terms: string[]): string[] =>
  terms.length === 1 ? alternativesOf(terms[0]!) : [`all ${JSON.stringify([...terms].sort())}`];

const alternativesOf = (term: string): string[] =>
  term.startsWith(EITHER) ? (JSON.parse(term.slice(EITHER.length)) as string[]) : [term];

/** What a caller has passed where `gate` admitted them. */
export const gateKeys = (gate: ExprIR, claims: ClaimReading = ANY_CLAIM): string[] => [
  ...conjunctsOf(gate).map(exprKey),
  ...[gate, admitsOnlyOnTrue(gate, claims)].flatMap((e) => termKeys(e)).map((t) => AS_WRITTEN + t),
];

/** What is known where the condition `cond` of a body is true.  A permission query in it
 *  answers what the gates of its operation do. */
export function conditionKeys(cond: ExprIR, claims?: ClaimReading): string[] {
  const x = bare(cond);
  if (x.kind === "paren") return gateKeys(x.inner, claims);
  if (x.kind === "binary" && x.op === "&&")
    return [...conditionKeys(x.left, claims), ...conditionKeys(x.right, claims)];
  return termKeys(x).map((t) => AS_WRITTEN + t);
}

/** One term of a mask as every caller is judged by it: its own terms, and what the
 *  absent-claim rule asks besides. */
interface Judged {
  gate: string;
  own: string[];
  asked: string[];
  claims: readonly string[];
}

const judged = new WeakMap<ClaimReading, WeakMap<ExprIR, readonly Judged[]>>();

function judgedTerms(mask: ExprIR, claims: ClaimReading): readonly Judged[] {
  const of = judged.get(claims) ?? new WeakMap<ExprIR, readonly Judged[]>();
  judged.set(claims, of);
  const known = of.get(mask);
  if (known) return known;
  const out = conjunctsOf(mask).map((t): Judged => {
    const written = new Set(termKeys(t));
    const strict = termKeys(admitsOnlyOnTrue(t, claims));
    const asked = strict.filter((k) => !written.has(k));
    return {
      gate: exprKey(t),
      own: strict.filter((k) => written.has(k)),
      asked,
      claims: asked.length === 0 ? [] : absentableClaims(t, claims, new Map()).map((c) => c.member),
    };
  });
  of.set(mask, out);
  return out;
}

/** Whether a caller who has passed `held` may read what `mask` hides. */
export function admits(
  held: ReadonlySet<string>,
  mask: ExprIR,
  claims: ClaimReading = ANY_CLAIM,
): boolean {
  if (held.size === 0) return false;
  const written = (k: string): boolean => held.has(AS_WRITTEN + k);
  // A role is in the catalogue where it is one of some roles the condition names.
  const among = (k: string): boolean => {
    const roles = new Set(alternativesOf(k));
    return [...held].some(
      (h) =>
        h.startsWith(AS_WRITTEN) &&
        alternativesOf(h.slice(AS_WRITTEN.length)).every((x) => roles.has(x)),
    );
  };
  return judgedTerms(mask, claims).every(
    (t) =>
      held.has(t.gate) || (t.own.every(written) && t.asked.every((k) => written(k) || among(k))),
  );
}

/** The claims a caller can lack that `mask` asks for and its text does not: a branch on the
 *  mask as it is written does not hold it. */
export const unaskedClaims = (mask: ExprIR, claims: ClaimReading): string[] => [
  ...new Set(judgedTerms(mask, claims).flatMap((t) => t.claims)),
];
