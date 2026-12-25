// Auto-generated.  Do not edit by hand.
import { t } from "../i18n";
import { getLocale } from "../i18n";
import { Text, Tooltip, Code, Group, Menu, Stack, UnstyledButton } from "@mantine/core";
import { useState } from "react";
import type { ReactNode } from "react";

/** Empty placeholder for null / undefined / "" values.  Rendered as
 *  a dimmed em-dash so empty cells read as "intentionally blank"
 *  rather than as a layout glitch. */
export function EmptyValue() {
  return <Text component="span" c="dimmed">—</Text>;
}

/** True when the value should render as EmptyValue. */
export function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === "";
}

/** Short id display: first 8 chars + ellipsis, with the full id
 *  surfaced in a tooltip.  Monospace so the prefix lines up across
 *  rows in tables. */
export function IdValue({ id }: { id: string | null | undefined }) {
  if (isEmpty(id)) return <EmptyValue />;
  const s = String(id);
  return (
    <Tooltip label={s} withArrow openDelay={200} position="top-start">
      <Code>{s.slice(0, 8)}…</Code>
    </Tooltip>
  );
}

/** Locale-formatted datetime.  Accepts an ISO string or null.  The
 *  raw ISO is preserved in the tooltip for operators who need the
 *  exact wire value. */
export function DateTimeValue({ iso }: { iso: string | null | undefined }) {
  if (isEmpty(iso)) return <EmptyValue />;
  const s = String(iso);
  let pretty = s;
  try {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
      pretty = d.toLocaleString(getLocale(), {
        year: "numeric",
        month: "short",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    }
  } catch {
    // fall through with raw string
  }
  return (
    <Tooltip label={s} withArrow openDelay={200} position="top-start">
      <Text component="span">{pretty}</Text>
    </Tooltip>
  );
}

/** Boolean value as Yes / No, dimmed when false so true values are
 *  visually distinguishable at a glance. */
export function BoolValue({ value }: { value: boolean | null | undefined }) {
  if (isEmpty(value)) return <EmptyValue />;
  return value
    ? <Text component="span" fw={500}>{t("pack.mantine.boolTrue.dudzcg", "Yes")}</Text>
    : <Text component="span" c="dimmed">{t("pack.mantine.boolFalse.r5wqai", "No")}</Text>;
}

/** Locale-aware numeric value.  Used for int / long / decimal cells
 *  so 1234567 renders as 1,234,567 (or 1 234 567 in fr-FR etc.).
 *  Decimals keep up to two fractional digits unless the schema's
 *  scale is greater. */
export function NumberValue({ value, decimals = 0 }: { value: number | string | null | undefined; decimals?: number }) {
  if (isEmpty(value)) return <EmptyValue />;
  const n = typeof value === "number" ? value : Number(value);
  if (Number.isNaN(n)) return <Text component="span">{String(value)}</Text>;
  const fmt = new Intl.NumberFormat(getLocale(), {
    minimumFractionDigits: decimals,
    maximumFractionDigits: Math.max(decimals, 2),
  });
  return <Text component="span" style={{ fontVariantNumeric: "tabular-nums" }}>{fmt.format(n)}</Text>;
}

/** Money value, rendered VERBATIM (M-T1.25): the wire's own digits,
 *  locale-neutral — no Number() coercion, no locale grouping, no
 *  currency symbol, no re-scaling.  `currency` prefixes the CODE the
 *  page source declared (`Money(x, currency: "EUR")`); `decimals`
 *  re-scales the digit string.  Neither is invented here — Loom money
 *  has no currency dimension.  Semantics live in `moneyText` below. */
export function MoneyValue({ value, currency, decimals, localized }: { value: number | string | { toString(): string } | null | undefined; currency?: string; decimals?: number; localized?: boolean }) {
  if (isEmpty(value)) return <EmptyValue />;
  return <Text component="span" style={{ fontVariantNumeric: "tabular-nums" }}>{moneyText(value as number | string | { toString(): string }, currency, decimals, localized, localized ? getLocale() : undefined)}</Text>;
}

/** Generic value display with empty-state handling.  Used by
 *  generators when a field doesn't fit a more specific helper. */
export function PlainValue({ value }: { value: unknown }) {
  if (isEmpty(value)) return <Text component="span" c="dimmed">—</Text>;
  return <Text component="span">{String(value)}</Text>;
}

/** Two-column key/value row for detail cards.  Label sits in a
 *  fixed-width left column, value flows to the right.  Rendered as
 *  a flex row so multi-line values wrap cleanly under the label. */
export function KeyValueRow({
  label,
  children,
  "data-testid": testid,
}: {
  label: string;
  children: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <Group wrap="nowrap" align="flex-start" gap="xs">
      <Text component="span" c="dimmed" fw={500} miw={140}>{label}</Text>
      <Stack gap={2} data-testid={testid} style={{ flex: 1, minWidth: 0 }}>{children}</Stack>
    </Group>
  );
}

/** The `Dropdown` menu button: a real button (`aria-haspopup`/`aria-expanded`)
 *  that opens a `role="menu"` named by `label`.  Controlled so ArrowDown opens
 *  it as well as Enter/Space; Mantine's Menu moves focus into the dropdown,
 *  closes on Escape or an outside click, and `returnFocus` restores the trigger. */
export function MenuButton({
  trigger,
  label,
  children,
  "data-testid": testid,
}: {
  trigger: ReactNode;
  label: string;
  children: ReactNode;
  "data-testid"?: string;
}) {
  const [opened, setOpened] = useState(false);
  return (
    <Menu
      opened={opened}
      onChange={setOpened}
      position="bottom-start"
      returnFocus
      trapFocus
      closeOnEscape
      closeOnClickOutside
    >
      <Menu.Target>
        <UnstyledButton
          type="button"
          aria-label={label}
          data-testid={testid}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setOpened(true);
            }
          }}
        >
          {trigger}
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown role="menu" aria-label={label}>
        {children}
      </Menu.Dropdown>
    </Menu>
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
