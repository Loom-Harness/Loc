// Auto-generated.
// What a database error says, without a value.  Where PostgreSQL cannot take a value
// (SQLSTATE class 22) its message quotes it: `invalid input syntax for type uuid: "…"`.
// Its other messages name tables, columns and constraints.

const REASONS: Readonly<Record<string, string>> = {
  "22001": "a text is too long for its column",
  "22003": "a number is out of the range of its type",
  "22007": "a date or time cannot be read",
  "22008": "a date or time is out of range",
  "22P02": "a value cannot be read as the type it is stored as",
};

/** What the driver said, for the errors that say less now. */
const said = new WeakMap<object, string>();

/** Makes the driver's own `error` name the kind of failure in place of the value. */
export function withoutValue(error: Error): void {
  const { code } = error as { code?: unknown };
  if (typeof code !== "string" || !code.startsWith("22") || said.has(error)) return;
  const text = error.message;
  said.set(error, text);
  error.message = REASONS[code] ?? "the database cannot take a value";
  if (error.stack !== undefined) error.stack = error.stack.replace(text, () => error.message);
}

/** `error` was built from `from`, and stands for it. */
export function standsFor(error: object, from: object): void {
  const text = said.get(from);
  if (text !== undefined) said.set(error, text);
}

/** What `withoutValue` took out of `error`, from the first quote on: to look a value up
 *  in, never to show. */
export function quotedText(error: object): string {
  const text = said.get(error) ?? "";
  return text.slice(Math.max(0, text.indexOf('"')));
}
