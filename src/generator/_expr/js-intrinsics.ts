// Scalar-intrinsic snippet table for the JAVASCRIPT emission family
// (`src/util/intrinsics.ts` — one arm per catalogue row, keyed
// `<receiver>.<name>` via `intrinsicKey`).
//
// This lives in a shared `_` dir because it has TWO consumers that emit the
// SAME language: the Hono/TypeScript backend (`typescript/render-expr.ts`,
// which re-exports it as `TS_INTRINSIC_RENDERERS`) and the four JS-embedding
// frontend walkers (React / Vue / Svelte / Angular, via `jsExprLeaves`).
// Keeping one table is the point: an intrinsic must mean the same thing in an
// aggregate `derived` and in a page body.  A walker without an intrinsic arm
// emits the Loom spelling verbatim — a TS2339 for the ops JS spells
// differently (`toUpper` / `toLower` / `contains`) and, worse, SILENTLY WRONG
// for the two JS happens to spell the same but define differently:
//
//   Loom `s.replace(a, b)`      = replace ALL   → JS `.replaceAll(a, b)`
//     (bare `.replace(a, b)` replaces only the FIRST occurrence)
//   Loom `s.substring(start, len)` = start+LENGTH → JS `.slice(s, s + len)`
//     (bare `.substring(a, b)` takes start+END indices)
//
// `money` is decimal.js `Decimal` on BOTH surfaces (the frontend's
// `moneySchema` parses a decimal string into a `Decimal`, and `jsExprLeaves`
// already emits `new Decimal(...)` for a money `convert`), so the money arms
// are shared too.  The arms that name the class spell it through the caller's
// hook (`js-decimal.ts`): the node backend's import symbol, which its module
// finalizer imports, or the frontends' bare name, which each page shell
// imports by scanning its rendered source — see `usesDecimalBinding`.

import { type TypeIR, typeUsesMoney } from "../../ir/types/loom-ir.js";
import { formatTokens, ISO_SLICE, patternFromRenderedLiteral } from "../../util/format-pattern.js";
import { intrinsicFor, intrinsicKey } from "../../util/intrinsics.js";
import { tsCodePointLength, tsCodePointSubstring } from "./code-point.js";
import { FRONTEND_DECIMAL } from "./js-decimal.js";

/** One renderer per catalogue intrinsic, keyed `<receiver>.<name>`. */
export type JsIntrinsicRenderers = Record<string, (recv: string, args: string[]) => string>;

/** The intrinsic table with decimal.js's `Decimal` class spelled `decimal`
 *  (the caller's hook, `js-decimal.ts`). */
export function jsIntrinsicRenderers(decimal: string): JsIntrinsicRenderers {
  return {
    // The parse service's host conversions run only on text its checks accepted.
    "string.uncheckedInt": (recv) => `Number(${recv})`,
    "string.uncheckedLong": (recv) => `Number(${recv})`,
    "string.uncheckedDecimal": (recv) => `Number(${recv})`,
    "string.uncheckedDate": (recv) => `(${recv})`,
    "string.trim": (recv) => `${recv}.trim()`,
    "string.toUpper": (recv) => `${recv}.toUpperCase()`,
    "string.toLower": (recv) => `${recv}.toLowerCase()`,
    // 0-based, clamping, counted in CODE POINTS like `.length` (the catalogue
    // contract; `_expr/code-point.ts`).
    "string.substring": (recv, args) => tsCodePointSubstring(recv, args[0]!, args[1]),
    "string.startsWith": (recv, args) => `${recv}.startsWith(${args[0]})`,
    "string.endsWith": (recv, args) => `${recv}.endsWith(${args[0]})`,
    "string.contains": (recv, args) => `${recv}.includes(${args[0]})`,
    "string.replace": (recv, args) => `${recv}.replaceAll(${args[0]}, ${args[1]})`,
    "string.split": (recv, args) => `${recv}.split(${args[0]})`,
    // ---- numerics (A3) -------------------------------------------------------
    // `money` is decimal.js `Decimal` on this backend; int/long/decimal are
    // plain numbers (see the catalogue's representation note).  Loom
    // expressions are pure, so a snippet may mention `recv` more than once.
    "int.abs": (recv) => `Math.abs(${recv})`,
    "long.abs": (recv) => `Math.abs(${recv})`,
    "decimal.abs": (recv) => `Math.abs(${recv})`,
    "money.abs": (recv) => `${recv}.abs()`,
    // Truncating integer division (toward zero) — `Math.trunc` on the float quotient.
    "int.divTrunc": (recv, args) => `Math.trunc(${recv} / ${args[0]})`,
    "long.divTrunc": (recv, args) => `Math.trunc(${recv} / ${args[0]})`,
    "int.min": (recv, args) => `Math.min(${recv}, ${args[0]})`,
    "long.min": (recv, args) => `Math.min(${recv}, ${args[0]})`,
    "decimal.min": (recv, args) => `Math.min(${recv}, ${args[0]})`,
    "money.min": (recv, args) => `${decimal}.min(${recv}, ${args[0]})`,
    "int.max": (recv, args) => `Math.max(${recv}, ${args[0]})`,
    "long.max": (recv, args) => `Math.max(${recv}, ${args[0]})`,
    "decimal.max": (recv, args) => `Math.max(${recv}, ${args[0]})`,
    "money.max": (recv, args) => `${decimal}.max(${recv}, ${args[0]})`,
    // HALF-EVEN on the exact decimal value (the catalogue contract), narrowed
    // back to a number: `Math.round` rounds a half toward +∞, and scaling in
    // binary floating point misreads a tie the double cannot represent.
    "decimal.round": (recv, args) =>
      `new ${decimal}(${recv}).toDecimalPlaces(${args[0] ?? "0"}, ${decimal}.ROUND_HALF_EVEN).toNumber()`,
    "money.round": (recv, args) =>
      `${recv}.toDecimalPlaces(${args[0] ?? "0"}, ${decimal}.ROUND_HALF_EVEN)`,
    "decimal.floor": (recv) => `Math.floor(${recv})`,
    "decimal.ceil": (recv) => `Math.ceil(${recv})`,
    "money.floor": (recv) => `${recv}.floor()`,
    "money.ceil": (recv) => `${recv}.ceil()`,
    // ---- datetime ------------------------------------------------------------
    // Midnight UTC of the receiver's day (catalogue contract) — built from the
    // UTC field readers so the bucket boundary never follows the host's local
    // zone (`setHours(0,…)` would).  Loom expressions are pure, so mentioning
    // `recv` three times is safe.
    "datetime.startOfDay": (recv) =>
      `new Date(Date.UTC((${recv}).getUTCFullYear(), (${recv}).getUTCMonth(), (${recv}).getUTCDate()))`,
    // The UTC calendar date of an instant.  `new Date(…)` accepts both a `Date`
    // (the backend) and the ISO text a datetime is after crossing the wire (the
    // frontends), so one arm serves both surfaces.
    "datetime.toDate": (recv) => `new Date(${recv}).toISOString().slice(0, 10)`,
    // ---- date ----------------------------------------------------------------
    // A `date` is its ISO `YYYY-MM-DD` text on every JS surface, so the
    // components are fixed-position slices and `Date.parse` of that form is UTC
    // midnight by spec — the day distance never follows the host's zone.
    "date.year": (recv) => `Number((${recv}).slice(0, 4))`,
    "date.month": (recv) => `Number((${recv}).slice(5, 7))`,
    "date.day": (recv) => `Number((${recv}).slice(8, 10))`,
    "date.daysUntil": (recv, args) =>
      `Math.round((Date.parse(${args[0]}) - Date.parse(${recv})) / 86400000)`,
    // Calendar arithmetic (the catalogue's end-of-month clamp).  `Date.UTC`
    // normalises an out-of-range month (13 → next January, -1 → last December)
    // and day 0 of a month is the last day of the one before, so the clamp is
    // `min(day, last day of the target month)` with no host rule in play.
    "date.addDays": (recv, args) =>
      `new Date(Date.parse(${recv}) + (${args[0]}) * 86400000).toISOString().slice(0, 10)`,
    "date.addMonths": (recv, args) => jsShiftMonths(recv, `(${args[0]})`),
    "date.addYears": (recv, args) => jsShiftMonths(recv, `(${args[0]}) * 12`),
    "date.startOfMonth": (recv) => `(${recv}).slice(0, 8) + "01"`,
    "date.endOfMonth": (recv) =>
      `new Date(Date.UTC(${jsY(recv)}, ${jsM(recv)}, 0)).toISOString().slice(0, 10)`,
    "date.monthsUntil": (recv, args) => {
      const b = args[0]!;
      const m = `((${jsY(b)} - ${jsY(recv)}) * 12 + ${jsM(b)} - ${jsM(recv)})`;
      const c = `Math.min(${jsD(recv)}, new Date(Date.UTC(${jsY(b)}, ${jsM(b)}, 0)).getUTCDate())`;
      return `(${m} - (${m} > 0 && ${c} > ${jsD(b)} ? 1 : 0) + (${m} < 0 && ${c} < ${jsD(b)} ? 1 : 0))`;
    },
    // ---- duration — plain milliseconds on every JS surface; a whole count cut
    // toward zero (the catalogue contract).
    "duration.toDays": (recv) => `Math.trunc((${recv}) / 86400000)`,
    "duration.toHours": (recv) => `Math.trunc((${recv}) / 3600000)`,
    "duration.toMinutes": (recv) => `Math.trunc((${recv}) / 60000)`,
    // ---- formatting — invariant text (the catalogue contract).
    "string.padStart": (recv, args) => `(${jsPadFill(recv, args[0]!, args[1]!)} + (${recv}))`,
    "string.padEnd": (recv, args) => `((${recv}) + ${jsPadFill(recv, args[0]!, args[1]!)})`,
    // A date IS its ISO text; a datetime's `toISOString()` is the same layout in
    // UTC — so every field is a fixed, already zero-padded slice.
    "date.format": (recv, args) => jsIsoFormat(`(${recv})`, args[0]!),
    "datetime.format": (recv, args) => jsIsoFormat(`new Date(${recv}).toISOString()`, args[0]!),
    "decimal.format": (recv, args) => jsFixed(decimal, `new ${decimal}(String(${recv}))`, args[0]!),
    "money.format": (recv, args) => jsFixed(decimal, `new ${decimal}(${recv})`, args[0]!),
  };
}

/** The frontends' table — the class spelled bare. */
export const JS_INTRINSIC_RENDERERS: JsIntrinsicRenderers = jsIntrinsicRenderers(FRONTEND_DECIMAL);

/** The fill a pad needs: `fill` repeated and cut to the missing number of
 *  code points (none when the receiver is already long enough). */
function jsPadFill(s: string, n: string, fill: string): string {
  const k = `Math.max(0, (${n}) - ${tsCodePointLength(`(${s})`)})`;
  return `Array.from((${fill}).repeat(${k})).slice(0, ${k}).join("")`;
}

/** A pattern printed as slices of canonical ISO text. */
function jsIsoFormat(iso: string, pattern: string): string {
  const parts = formatTokens(patternFromRenderedLiteral(pattern)).map((t) =>
    t.kind === "literal"
      ? JSON.stringify(t.text)
      : `${iso}.slice(${ISO_SLICE[t.field][0]}, ${ISO_SLICE[t.field][1]})`,
  );
  return parts.length === 0 ? `""` : `(${parts.join(" + ")})`;
}

/** A decimal.js value as fixed-point text: half-even, no negative zero. */
function jsFixed(decimal: string, dec: string, places: string): string {
  const p = `Math.max(0, ${places})`;
  const r = `${dec}.toDecimalPlaces(${p}, ${decimal}.ROUND_HALF_EVEN)`;
  return `(${r}.isZero() ? ${r}.abs() : ${r}).toFixed(${p})`;
}

// The year / 1-based month / day of an ISO `YYYY-MM-DD` date text.
const jsY = (d: string): string => `Number((${d}).slice(0, 4))`;
const jsM = (d: string): string => `Number((${d}).slice(5, 7))`;
const jsD = (d: string): string => `Number((${d}).slice(8, 10))`;

/** `d` moved by `months` calendar months, the day clamped to the target
 *  month's last day.  `Date.UTC` takes a 0-based month, so the target month
 *  index is `month - 1 + months` and its last day is day 0 of the next one. */
function jsShiftMonths(d: string, months: string): string {
  const target = `${jsM(d)} - 1 + ${months}`;
  const lastDay = `new Date(Date.UTC(${jsY(d)}, ${target} + 1, 0)).getUTCDate()`;
  return `new Date(Date.UTC(${jsY(d)}, ${target}, Math.min(${jsD(d)}, ${lastDay}))).toISOString().slice(0, 10)`;
}

/**
 * True when `source` references decimal.js's `Decimal` binding — either the
 * CONSTRUCTOR (`new Decimal(…)`, which `jsExprLeaves.exprConvert` emits for a
 * cast to money) or a STATIC (`Decimal.min(…)`, `Decimal.ROUND_HALF_EVEN`, from
 * the table above).  Both need the binding in scope wherever the source lands.
 *
 * Matched on RENDERED source rather than on a declaration, because that is the
 * only signal covering both producers at once — and it cannot drift out of
 * sync with the tables the way a hand-kept key list would.  The pattern is
 * deliberately narrow (a construction or a member access, never the bare
 * word), so a literal `"Decimal"` in user-authored page text does not trip it.
 *
 * Every page shell consumes this to bring the binding into scope itself, so
 * the three money arms (`money.min` / `money.max` / `money.round`) render.
 * Having `renderJsIntrinsic` DECLINE them instead does not avoid broken output,
 * it picks a different one: the walker's verbatim `<recv>.<member>(…)`
 * fallthrough emits `amt.min(x)` / `amt.max(x)`, for which decimal.js has no
 * INSTANCE method (TS2339), and `amt.round(2)`, whose instance method takes no
 * arguments (TS2554).
 */
export function usesDecimalBinding(source: string): boolean {
  return /\bnew Decimal\(|\bDecimal\.[a-zA-Z]/.test(source);
}

/**
 * Render a scalar intrinsic for a JS-embedding frontend walker, or `undefined`
 * when this member is not a catalogue intrinsic on this receiver (the caller
 * then falls through to its ordinary member/method-call emission).
 *
 * `receiverType` must be the METHOD-CALL's receiver type: intrinsics are
 * receiver-qualified (`string.contains` is a substring test, `T[].contains` is
 * the collection membership op), and lowering already keys that distinction
 * off the receiver — a primitive receiver with a catalogue intrinsic is never
 * flagged `isCollectionOp`.
 */
export function frontendIntrinsic(decimal: string) {
  const renderers = jsIntrinsicRenderers(decimal);
  return (
    receiverType: TypeIR,
    member: string,
    recv: string,
    args: readonly string[],
  ): string | undefined => {
    if (receiverType.kind !== "primitive") return undefined;
    if (!intrinsicFor(receiverType.name, member)) return undefined;
    const render = renderers[intrinsicKey(receiverType.name, member)];
    if (!render) return undefined;
    return render(recv, [...args]);
  };
}

export const renderJsIntrinsic = frontendIntrinsic(FRONTEND_DECIMAL);

/**
 * A page-`state {}` field's rendered initial value, coerced to a `Decimal`
 * when the field is money-typed and the init isn't one already.
 *
 * A money field is a decimal.js `Decimal` on every JS frontend, but its init
 * is rendered from the literal the author wrote — and `m: money = 1.50` writes
 * a DECIMAL literal, which lowers as `lit: "decimal"` and renders as the bare
 * number `1.50`.  That seeded `useState<Decimal>(1.50)` / `ref(1.50)` /
 * `signal(1.50)`: a type error, and one every `.toDecimalPlaces(…)` read off
 * the field then compounds.  (The `money("1.50")` conversion form was already
 * correct — this closes the other spelling.)
 *
 * Keyed on the DECLARED TYPE rather than on the literal kind, because that is
 * the fact that makes the coercion necessary: whatever the author wrote, a
 * money-typed field has to hold a `Decimal`.
 *
 * A numeric literal is quoted on the way in — `new Decimal("1.50")`, not
 * `new Decimal(1.50)` — so the decimal string is parsed exactly instead of
 * round-tripping through a float, matching every other money emission.
 * Anything already naming the binding (`new Decimal(…)` from the `money(…)`
 * conversion form) is left alone, so those stay byte-identical.
 */
export function coerceMoneyStateInit(type: TypeIR, rendered: string): string {
  if (!typeUsesMoney(type)) return rendered;
  if (usesDecimalBinding(rendered)) return rendered;
  // An absent `money?` (`= null`) stays absent — `new Decimal(null)` throws
  // `[DecimalError] Invalid argument: null` at first render (and is TS2345).
  if (/^(null|undefined)$/.test(rendered.trim())) return rendered;
  const exact = /^-?\d+(\.\d+)?$/.test(rendered.trim())
    ? JSON.stringify(rendered.trim())
    : rendered;
  return `new ${FRONTEND_DECIMAL}(${exact})`;
}
