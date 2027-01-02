// Auto-generated.  Do not edit by hand.
import { getLocale } from "../i18n";
//
// shadcn-flavoured runtime formatting helpers.  Same exported
// surface as the Mantine variant (IdValue / DateTimeValue /
// BoolValue / NumberValue / EmptyValue / PlainValue / KeyValueRow)
// so generated pages can swap packs without changing import call
// sites — only the rendered DOM differs.
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

/** Empty placeholder for null / undefined / "" values. */
export function EmptyValue({ "data-testid": testid }: { "data-testid"?: string } = {}) {
  return <span className="text-muted-foreground" data-testid={testid}>—</span>;
}

/** True when the value should render as EmptyValue. */
export function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === "";
}

/** Short id display: first 8 chars + ellipsis, full id in tooltip. */
export function IdValue({ id }: { id: string | null | undefined }) {
  if (isEmpty(id)) return <EmptyValue />;
  const text = String(id);
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{text.slice(0, 8)}…</code>
        </TooltipTrigger>
        <TooltipContent>{text}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** The app's language in the reader's own region: an `en-GB` browser writes a
 *  date its way in an app that ships `en`. */
function dateLocale(): string {
  const language = getLocale();
  if (language.includes("-")) return language;
  return navigator.languages.find((tag) => tag.split("-")[0] === language) ?? language;
}

/** A date or a point in time as the reader writes it, and any other text as it
 *  is.  A calendar day (`2027-01-05`) has no time and is the same day in every
 *  zone. */
export function dateText(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  return date.toLocaleString(dateLocale(), {
    year: "numeric",
    month: "short",
    day: "numeric",
    ...(day ? { timeZone: "UTC" } : { hour: "2-digit", minute: "2-digit" }),
  });
}

/** Locale-formatted date or datetime; raw ISO surfaced in tooltip. */
export function DateTimeValue({ iso, "data-testid": testid }: { iso: string | null | undefined; "data-testid"?: string }) {
  if (isEmpty(iso)) return <EmptyValue data-testid={testid} />;
  const text = String(iso);
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span data-testid={testid}>{dateText(text)}</span>
        </TooltipTrigger>
        <TooltipContent>{text}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** How many decimals an amount shows where the page names no number: two, and a
 *  third or fourth where it is not zero, so nothing is rounded away. */
function shownDecimals(value: number | string | { toString(): string }): number {
  return Math.max(2, /\.(\d*?)0*$/.exec(String(value))?.[1]?.length ?? 0);
}

/** Money value in its own digits: no Number() coercion, no locale
 *  grouping, no currency symbol.  `currency` prefixes the CODE the
 *  page source declared (`Money(x, currency: "EUR")`); `decimals`
 *  re-scales the digit string.  Neither is invented here — money
 *  has no currency dimension.  Semantics live in `moneyText` below. */
export function MoneyValue({ value, currency, decimals, localized, "data-testid": testid }: { value: number | string | { toString(): string } | null | undefined; currency?: string; decimals?: number; localized?: boolean; "data-testid"?: string }) {
  if (isEmpty(value)) return <EmptyValue data-testid={testid} />;
  const amount = value as number | string | { toString(): string };
  return <span className="tabular-nums" data-testid={testid}>{moneyText(amount, currency, decimals ?? shownDecimals(amount), localized, localized ? getLocale() : undefined)}</span>;
}

/** Two-column key/value row for detail cards; the value goes under its label
 *  where the two do not fit side by side. */
export function KeyValueRow({
  label,
  children,
  className,
  "data-testid": testid,
}: {
  label: string;
  children: ReactNode;
  className?: string;
  "data-testid"?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-start gap-2 gap-y-0.5 text-sm leading-relaxed", className)}>
      <span className="w-36 shrink-0 font-medium text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 basis-36 flex-col gap-0.5 break-words" data-testid={testid}>{children}</div>
    </div>
  );
}

/** Render a money value's own digits, faithfully (generated).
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
 *  @param localized Opt-in (`format: "locale"`): render in `locale`'s
 *                   conventions instead of the verbatim digits.
 *  @param locale    The BCP 47 tag for `localized`; undefined = the runtime's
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
 *  The digit string goes to `Intl.NumberFormat#format` AS A STRING: ECMA-402
 *  NumberFormat v3 parses it as an exact decimal, so a NUMERIC(19,4) value
 *  keeps every digit (a `Number()` hop would not).  The fraction digits are
 *  pinned to the string's own scale — the locale never re-rounds the value's
 *  digits (`decimals:` is the knob that re-scales). */
export function localizeDecimalString(
  raw: string,
  currency?: string,
  locale?: string,
): string | undefined {
  const match = /^([+-]?)(\d+)(?:\.(\d*))?$/.exec(raw.trim());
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

/** Re-scale a decimal STRING to exactly `digits` fraction digits.
 *
 *  Operates on the digits themselves — pad with zeros when widening, and when
 *  narrowing round HALF-EVEN by incrementing the retained digit string: up
 *  past the half, and on an exact half only when the retained last digit is
 *  odd.  This is the mode the API rounds money with, and it keeps
 *  all 19 significant digits of NUMERIC(19,4) intact (a float hop would not).  A value that is not a plain decimal literal, or a
 *  negative `digits`, is returned untouched.
 */
export function scaleDecimalString(raw: string, digits: number): string {
  const match = /^([+-]?)(\d+)(?:\.(\d*))?$/.exec(raw.trim());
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
  intPart = intPart.replace(/^0+(?=\d)/, "");
  return sign + intPart + (scale > 0 ? "." + kept : "");
}

/** Half-even: whether the dropped digits `rest` round the retained digit
 *  string `kept` up — above the half always, on an exact half only when the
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
}
