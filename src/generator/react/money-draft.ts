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
