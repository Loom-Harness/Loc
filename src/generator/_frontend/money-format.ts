// The one owner of money DISPLAY semantics for the Handlebars frontends.
// Emitted verbatim into the `src/lib/format.*` every React / Vue /
// Svelte / Angular project already ships, so all 15 design packs render a
// money value the same way — their `MoneyValue` / `formatMoney` helper keeps
// its own markup wrapper and delegates the SEMANTICS here.
//
// Why this exists: every pack used to do
// `Number(value)` → `Intl.NumberFormat(undefined, { style: "currency",
// currency: "USD", maximumFractionDigits: 2 })`.  That is wrong three times
// over for a Loom `money`:
//
//   1. Loom money has NO currency dimension (M-T2.12 owns adding one), so the
//      "$" was fabricated by the toolchain, not carried by the model;
//   2. the wire form is the RS-12 fixed-scale decimal STRING (`"12.3456"`) at
//      scale 4 — `maximumFractionDigits: 2` made the stored 4th decimal
//      unreachable in the UI;
//   3. `Number()` is a float hop that `NUMERIC(19,4)`'s 19 significant digits
//      do not survive.
//
// The contract, therefore:
//
//   * DEFAULT = VERBATIM.  Render the value's own digits, locale-neutral: no
//     `Number()`, no grouping separators, no currency, no re-scaling.
//   * `decimals: n` (a declared `Money(x, decimals: 2)` argument) re-scales to
//     exactly n fraction digits, rounding half-even ON THE DIGIT STRING — the
//     mode the five backends use for `round()` and the wire scale — and never
//     through a float.
//   * `currency: "EUR"` (a declared argument) prefixes the code THE CALLER
//     PASSED, verbatim.  Never a symbol the toolchain guessed.  This is what
//     the Feliz target already emits, so the two engines agree by construction.
//   * `format: "locale"` (opt-in) renders the digits in the ACTIVE locale's
//     conventions — grouping, decimal mark, currency symbol and its placement
//     (`1 234,50 €` in fr) — through `Intl.NumberFormat`, fed the decimal
//     STRING itself (ECMA-402 NumberFormat v3 formats a numeric string at
//     full precision), so no float is ever involved.
//
// All three knobs are user-declared DSL arguments carried through the walker
// (`src/generator/_walker/primitives/text.ts` → `hasCurrency` / `hasDecimals`
// / `hasLocaleFormat`); no pack-manifest knob is introduced.

/** The `moneyText` module source spliced into each pack's `format-helpers`
 *  emit.  Framework-neutral and JSX-free, so React, Vue, Svelte and Angular
 *  (and the behavioural test) all execute the same implementation. */
export const MONEY_TEXT_SOURCE = `/** Render a money value's own digits, faithfully (generated).
 *
 *  Money rides the wire as a fixed-scale decimal STRING ("12.3456") and
 *  is a decimal.js instance in form state; both stringify to the same digits.
 *  The default rendering is VERBATIM and locale-neutral — no Number()
 *  coercion, no locale grouping, no currency symbol, no re-scaling — so what
 *  the database stores is what the screen shows.
 *
 *  @param currency  Optional currency CODE, printed verbatim as a prefix
 *                   ("EUR 12.3456").  Only ever what the page source declared.
 *  @param decimals  Optional exact fraction-digit count; re-scales the digit
 *                   string (half-even), never through a float.
 *  @param localized Opt-in (\`format: "locale"\`): render in \`locale\`'s
 *                   conventions instead of the verbatim digits.
 *  @param locale    The BCP 47 tag for \`localized\`; undefined = the runtime's
 *                   own default locale.
 */
export function moneyText(
  value: number | string | { toString(): string },
  currency?: string,
  decimals?: number,
  localized?: boolean,
  locale?: string,
): string {
  const raw = typeof value === "string" ? value : String(value);
  const body = decimals === undefined ? raw : scaleDecimalString(raw, decimals);
  if (localized) {
    const local = localizeDecimalString(body, currency, locale);
    if (local !== undefined) {
      return local;
    }
  }
  return currency ? currency + " " + body : body;
}

/** Format a decimal STRING in a locale's conventions, or undefined when the
 *  string is not a plain decimal literal or the runtime rejects the currency
 *  code (the caller then falls back to the verbatim spelling).
 *
 *  The digit string goes to \`Intl.NumberFormat#format\` AS A STRING: ECMA-402
 *  NumberFormat v3 parses it as an exact decimal, so a NUMERIC(19,4) value
 *  keeps every digit (a \`Number()\` hop would not).  The fraction digits are
 *  pinned to the string's own scale — the locale never re-rounds the value's
 *  digits (\`decimals:\` is the knob that re-scales). */
export function localizeDecimalString(
  raw: string,
  currency?: string,
  locale?: string,
): string | undefined {
  const match = /^([+-]?)(\\d+)(?:\\.(\\d*))?$/.exec(raw.trim());
  if (!match) {
    return undefined;
  }
  const fraction = match[3] ?? "";
  const canonical = (match[1] === "-" ? "-" : "") + match[2] + (fraction ? "." + fraction : "");
  try {
    const formatter = new Intl.NumberFormat(locale, {
      ...(currency ? { style: "currency" as const, currency } : {}),
      minimumFractionDigits: fraction.length,
      maximumFractionDigits: fraction.length,
    });
    return formatter.format(canonical as unknown as number);
  } catch {
    return undefined;
  }
}

/** Re-scale a decimal STRING to exactly \`digits\` fraction digits.
 *
 *  Operates on the digits themselves — pad with zeros when widening, and when
 *  narrowing round HALF-EVEN by incrementing the retained digit string: up
 *  past the half, and on an exact half only when the retained last digit is
 *  odd.  This is the mode the API rounds money with, and it keeps
 *  all 19 significant digits of NUMERIC(19,4) intact (a float hop would not).  A value that is not a plain decimal literal, or a
 *  negative \`digits\`, is returned untouched.
 */
export function scaleDecimalString(raw: string, digits: number): string {
  const match = /^([+-]?)(\\d+)(?:\\.(\\d*))?$/.exec(raw.trim());
  const scale = Math.trunc(digits);
  if (!match || !Number.isFinite(scale) || scale < 0) {
    return raw;
  }
  const sign = match[1] === "-" ? "-" : "";
  const fraction = match[3] ?? "";
  let intPart = match[2];
  let kept = fraction.slice(0, scale);
  if (fraction.length <= scale) {
    kept = fraction + "0".repeat(scale - fraction.length);
  } else if (roundsUp(fraction.slice(scale), intPart + kept)) {
    const bumped = bumpDigits(intPart + kept);
    intPart = bumped.slice(0, bumped.length - scale);
    kept = bumped.slice(bumped.length - scale);
  }
  intPart = intPart.replace(/^0+(?=\\d)/, "");
  return sign + intPart + (scale > 0 ? "." + kept : "");
}

/** Half-even: whether the dropped digits \`rest\` round the retained digit
 *  string \`kept\` up — above the half always, on an exact half only when the
 *  retained last digit is odd. */
function roundsUp(rest: string, kept: string): boolean {
  const first = rest.charCodeAt(0) - 48;
  if (first !== 5) {
    return first > 5;
  }
  if (/[1-9]/.test(rest.slice(1))) {
    return true;
  }
  return (kept.charCodeAt(kept.length - 1) - 48) % 2 === 1;
}

/** Add one to a string of decimal digits, carrying left and growing a new
 *  leading digit when the whole string was nines ("999" -> "1000"). */
function bumpDigits(digits: string): string {
  const bumped = digits.split("");
  let index = bumped.length - 1;
  for (; index >= 0; index--) {
    if (bumped[index] === "9") {
      bumped[index] = "0";
      continue;
    }
    bumped[index] = String(Number(bumped[index]) + 1);
    break;
  }
  if (index < 0) {
    bumped.unshift("1");
  }
  return bumped.join("");
}`;
