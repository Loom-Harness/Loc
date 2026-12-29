// `src/lib/money-draft.tsx` — the text a money input holds while the user types.
//
// A money cell is a `Decimal`, which cannot hold a half-typed amount (`1.`,
// `-`), so the input shows the typed text for as long as it spells the cell's
// value and the cell's own text otherwise.  Emitted when a page or component
// renders a `NumberField` bound to money.

export const MONEY_DRAFT_MODULE_TSX = `// Auto-generated.  Do not edit by hand.
import { useState, type ReactNode } from "react";
import Decimal from "decimal.js";

const AMOUNT = /^-?(\\d+(\\.\\d*)?|\\.\\d+)$/;
const TYPING = /^-?\\d*\\.?\\d*$/;

export function MoneyDraft<Empty>({
  value,
  empty,
  onChange,
  children,
}: {
  value: Decimal | null | undefined;
  empty: Empty;
  onChange: (value: Decimal | NoInfer<Empty>) => void;
  children: (text: string, onText: (text: string) => void) => ReactNode;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const read = (text: string): Decimal | Empty => (AMOUNT.test(text) ? new Decimal(text) : empty);
  const current = value == null ? "" : String(value);
  const typed = draft === null ? null : read(draft);
  const kept = draft !== null && (typed == null ? "" : String(typed)) === current;
  return children(kept ? draft : current, (text) => {
    if (!TYPING.test(text)) return;
    setDraft(text);
    onChange(read(text));
  });
}
`;

/** `src/lib/typed-amount.ts` — which amounts a user typed.  A page sends one as it is,
 *  so the server refuses digits its type does not hold; only an amount the page computed
 *  is rounded (`sentDecimal`).  A computed amount is a new `Decimal`, so it is never one. */
export const TYPED_AMOUNT_TS = `// Auto-generated.  Do not edit by hand.
import Decimal from "decimal.js";

const typed = new WeakSet<Decimal>();

/** The amount a user typed. */
export function typedAmount(text: string): Decimal {
  const amount = new Decimal(text);
  typed.add(amount);
  return amount;
}

export const isTypedAmount = (amount: Decimal): boolean => typed.has(amount);
`;

/** The money input of a project that sends exact decimals: it marks what the user typed,
 *  and spells a small amount in digits, where decimal.js writes `1e-10`. */
export const EXACT_DRAFT_MODULE_TSX = MONEY_DRAFT_MODULE_TSX.replace(
  'import Decimal from "decimal.js";',
  'import type Decimal from "decimal.js";\nimport { typedAmount } from "./typed-amount";',
)
  .replace("new Decimal(text)", "typedAmount(text)")
  .replace('value == null ? "" : String(value)', 'value == null ? "" : digits(value)')
  .replace('typed == null ? "" : String(typed)', 'typed == null ? "" : digits(typed as Decimal)')
  .replace(
    "export function MoneyDraft",
    `/** A value's own text, in digits. */
const digits = (d: Decimal): string => (/e/i.test(String(d)) ? d.toFixed() : String(d));

export function MoneyDraft`,
  );
