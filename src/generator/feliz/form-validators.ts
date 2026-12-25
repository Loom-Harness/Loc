import type { ExprIR, InvariantIR } from "../../ir/types/loom-ir.js";
import type { SingleFieldPattern } from "../../ir/util/invariant-classify.js";
import type { FieldLimitCheck } from "../../ir/util/wire-policy.js";
import { clientLimitChecks } from "../_frontend/error-codes.js";
import { takeSingleFieldChain } from "../zod-refine.js";

// ---------------------------------------------------------------------------
// Feliz client-side invariant validation (M-T1.16).
//
// The four static-bundle frontends fold an aggregate's wire-translatable
// `invariant`s into per-field rules — React/Vue/Svelte through the zod schema
// (`_frontend/zod-schemas.ts` + `zod-refine.ts`), Angular through
// `Validators.*` (`angular/form-validators.ts`).  Feliz had NEITHER: its
// `Validation` module only ever answered "is this cell empty" / "does this
// numeric cell's text parse", so `quantity: int  invariant positive { quantity
// >= 1 }` let `0` through to a server 422 while every other frontend caught it
// in the browser.  This module is the F# twin of `angularValidatorMap`.
//
// FIDELITY BY REUSE, not re-implementation: admission goes through the shared
// `takeSingleFieldChain` gate — the exact one the zod emitter and the Angular
// validator map use — so Feliz admits a constraint iff the other five
// frontends do.  Money / `now()` / conversions / cross-field rules never pass
// that gate and stay server-only here too.
//
// WHERE THE VALUES COME FROM.  Every Feliz form cell is a `string` (the input
// binding), and the encoder lifts it with F#'s `int` / `int64` / `decimal`
// conversions at submit time.  So a NUMERIC rule has to parse first, and does
// it with the same blank-tolerant `TryParse` shape `wire.ts`'s numeric guard
// already uses: an unparseable cell is the numeric guard's business (it has its
// own message), and a blank cell is the required guard's, so a rule that cannot
// read a number says nothing rather than shadowing a better message.  A LENGTH
// rule counts CODE POINTS, not UTF-16 units — the definition the server's JSON
// Schema `minLength`/`maxLength` publish and the one every other emitter uses
// (`_expr/code-point.ts`), so `"😀😀😀"` is 3 here as it is everywhere else.
// ---------------------------------------------------------------------------

/** One emitted rule: the F# predicate that means "this cell is WRONG", plus the
 *  message to show.  Kept as a pair (rather than a rendered `if`) so the caller
 *  can fold rules into both the whole-form `&&` guard and the per-field
 *  `string option` error function without re-deriving either. */
export interface FelizFieldRule {
  /** F# boolean expression, true when the cell VIOLATES the rule.  Reads the
   *  form cell through the `access` handed to {@link felizFieldRules}. */
  violated: string;
  /** The inline message — rule-specific, not the flat "Required" this
   *  frontend used to be limited to. */
  message: string;
  /** The catalog code the message renders under (a named rule's identity key,
   *  an unnamed limit's `field.<reason>`): the view translates it with
   *  `I18n.tf code message params` when it RENDERS. */
  code: string;
  /** The values the code's catalog text names (a limit's bound). */
  params: Readonly<Record<string, number>>;
}

/** F# code-point length of a string expression.  `Seq.length` over an F#
 *  `string` enumerates CHARS (UTF-16 units) under Fable, so surrogate pairs
 *  would count twice; `System.Globalization.StringInfo` is not in Fable's
 *  surface either.  The JS `[...s].length` spread IS the code-point count and
 *  is what `tsCodePointLength` emits for the JS frontends — reached here
 *  through the same `[<Emit>]` escape hatch `store-persist.ts` and `realtime.ts`
 *  use, so no new package reference. */
export const CODE_POINT_LEN_HELPER = [
  "  /// Code-point length (NOT UTF-16 units) — the definition the server's",
  "  /// JSON Schema minLength/maxLength publish, so a surrogate pair counts",
  "  /// once on both sides.",
  '  [<Fable.Core.Emit("[...$0].length")>]',
  "  let private codePointLength (s: string) : int = jsNative",
  "",
];

/** The numeric read a numeric rule guards on.  Unparseable text answers
 *  `false` — `wire.ts`'s `isWholeText` / `isNumberText` answer the "does it
 *  parse" question this rule deliberately does not re-answer.  A blank cell is
 *  read as `0` (the value a required number submits) unless the rule skips
 *  the blank (`formRulesSkipBlank`), where it answers `false` too. */
function numericGuard(access: string, cmp: string, bound: number, skipsBlank: boolean): string {
  // `match … with | true, v when <cmp> -> true | _ -> false` reads the cell as
  // a decimal regardless of integral/fractional: an `int` cell's text parses as
  // a decimal too, and the integral-ness is already the numeric guard's own
  // check, so one spelling covers both without a second helper.
  const text = skipsBlank
    ? access
    : `(if System.String.IsNullOrWhiteSpace ${access} then "0" else ${access})`;
  return `(match System.Decimal.TryParse ${text} with | true, v -> v ${cmp} ${bound}m | _ -> false)`;
}

/** The blank-skip a text rule opens with when the field's rules skip its blank
 *  (`formRulesSkipBlank`); otherwise the rule judges the blank text too. */
function blankSkip(access: string, skipsBlank: boolean): string {
  return skipsBlank ? `not (System.String.IsNullOrEmpty ${access}) && ` : "";
}

/** `n` as an F# decimal literal — a bound is always a plain number here
 *  (`singleFieldShape` only ever yields numeric literals). */
function dec(n: number): string {
  return Number.isInteger(n) ? `${n}` : `${n}`;
}

/** Map one recognised single-field pattern onto its Feliz rules, one per side
 *  of the limit (`clientLimitChecks`) — the direct twin of
 *  `chainSingleFieldNative` (zod), so a cell refuses with the code and bound
 *  the other frontends and the server answer. */
function rulesForPattern(
  inv: InvariantIR,
  p: SingleFieldPattern,
  access: string,
  skipsBlank: boolean,
): FelizFieldRule[] {
  return clientLimitChecks(inv, p).map(({ check, code, params }) => ({
    ...plainRule(check, access, skipsBlank),
    code,
    params,
  }));
}

function plainRule(
  check: FieldLimitCheck,
  access: string,
  skipsBlank: boolean,
): Pick<FelizFieldRule, "violated" | "message"> {
  const n = check.bound ?? 0;
  const chars = `${n} character${n === 1 ? "" : "s"}`;
  const skip = blankSkip(access, skipsBlank);
  // `violated` is the NEGATION of the bound, so an unparseable cell (which
  // `numericGuard` answers `false` for) is never reported here.
  switch (check.reason) {
    case "min":
      return {
        violated: numericGuard(access, "<", n, skipsBlank),
        message: `Must be at least ${dec(n)}`,
      };
    case "greater-than":
      return {
        violated: numericGuard(access, "<=", n, skipsBlank),
        message: `Must be greater than ${dec(n)}`,
      };
    case "max":
      return {
        violated: numericGuard(access, ">", n, skipsBlank),
        message: `Must be at most ${dec(n)}`,
      };
    case "less-than":
      return {
        violated: numericGuard(access, ">=", n, skipsBlank),
        message: `Must be less than ${dec(n)}`,
      };
    case "min-length":
      return {
        violated: lengthViolation(skip, access, "<", n),
        message: `Must be at least ${chars}`,
      };
    case "max-length":
      return {
        violated: lengthViolation(skip, access, ">", n),
        message: `Must be at most ${chars}`,
      };
    case "length":
      return {
        violated: `(${skip}codePointLength ${access} <> ${n})`,
        message: `Must be exactly ${chars}`,
      };
    case "pattern":
      // `System.Text.RegularExpressions.Regex` is Fable-supported and compiles
      // the pattern to a JS RegExp — the same engine the zod chain runs, so an
      // author's pattern behaves identically on both frontends.  The source is
      // parse-time validated (`new RegExp`) before it reaches here, and F#
      // verbatim strings need no escaping beyond `"` doubling.
      return {
        violated: `(${skip}not (System.Text.RegularExpressions.Regex.IsMatch(${access}, ${fsVerbatim(check.regex ?? "")})))`,
        message: "Not in the expected format",
      };
  }
}

/** A length bound's violation, behind the field's blank-skip (`skip`). */
function lengthViolation(skip: string, access: string, cmp: "<" | ">", n: number): string {
  return `(${skip}codePointLength ${access} ${cmp} ${n})`;
}

/** An F# VERBATIM string literal (`@"…"`), in which the only escape is a
 *  doubled quote — so a regex source's backslashes survive intact. */
function fsVerbatim(s: string): string {
  return `@"${s.replace(/"/g, '""')}"`;
}

/** `f == null || <rule>` → `<rule>`, with `f`: an optional field's rules skip
 *  its empty cell, so the guard adds nothing the rule lacks, and an
 *  invariant over an optional field has to be written with it (a member of a
 *  `T?` is refused unguarded).  The caller keeps the rule only when it is
 *  about `f`. */
function unguardedOptional(inv: InvariantIR): { inv: InvariantIR; field?: string } {
  const e = inv.expr;
  if (e.kind !== "binary" || e.op !== "||" || e.left.kind !== "binary" || e.left.op !== "==")
    return { inv };
  const isNull = (x: ExprIR) => x.kind === "literal" && x.lit === "null";
  const { left: a, right: b } = e.left;
  const tested = isNull(b) ? a : isNull(a) ? b : undefined;
  if (tested?.kind !== "ref") return { inv };
  return { inv: { ...inv, expr: e.right }, field: tested.name };
}

/** The rules an aggregate's invariants imply for one form cell.  `available`
 *  is the form's own field set, so a constraint on a field the form does not
 *  carry is dropped (the shared gate's `ctx.available` check). */
export function felizFieldRules(
  invariants: readonly InvariantIR[],
  available: ReadonlySet<string>,
  accessFor: (field: string) => string,
  /** The field's rules skip its blank cell (`formRulesSkipBlank`). */
  skipsBlank: (field: string) => boolean,
): Map<string, FelizFieldRule[]> {
  const out = new Map<string, FelizFieldRule[]>();
  const ctx = { available };
  for (const inv of invariants) {
    const guarded = unguardedOptional(inv);
    const taken = takeSingleFieldChain(guarded.inv, ctx);
    if (!taken || (guarded.field !== undefined && taken.field !== guarded.field)) continue;
    const rules = rulesForPattern(
      inv,
      taken.pattern,
      accessFor(taken.field),
      skipsBlank(taken.field),
    );
    if (rules.length === 0) continue;
    out.set(taken.field, [...(out.get(taken.field) ?? []), ...rules]);
  }
  return out;
}
