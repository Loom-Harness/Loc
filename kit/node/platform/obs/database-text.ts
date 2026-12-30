// Auto-generated.
// What an error of this app's own database layer says, without a value.  Where PostgreSQL
// cannot take a value (SQLSTATE class 22) its message quotes it: `invalid input syntax for
// type uuid: "…"`.  Its others name tables, columns and constraints, unless a statement
// that an author built from text quotes one.

const REASONS: Readonly<Record<string, string>> = {
  "22001": "a text is too long for its column",
  "22003": "a number is out of the range of its type",
  "22007": "a date or time cannot be read",
  "22008": "a date or time is out of range",
  "22P02": "a value cannot be read as the type it is stored as",
  "23502": "a required value is missing",
  "23503": "violates foreign key constraint",
  "23505": "duplicate key value violates unique constraint",
  "23514": "violates check constraint",
  "40001": "another transaction was changing the same rows",
  "40P01": "another transaction was changing the same rows",
  "55P03": "a lock was not free",
  "57014": "the statement was cancelled",
};
/** By class, the first two digits. */
const CLASSES: Readonly<Record<string, string>> = {
  "08": "the connection to the database failed",
  "22": "the database cannot take a value",
  "42": "a statement does not fit the database",
  "53": "the database has no room for more",
  "57": "the database is not available",
};

type DriverError = { code?: unknown; constraint?: unknown; column?: unknown };

/** The driver's errors that this app's own database layer raised, with what each said
 *  before a value was taken out of it. */
const own = new WeakMap<object, { readonly from: DriverError; readonly said: string }>();

const reasonOf = (code: string): string =>
  REASONS[code] ?? CLASSES[code.slice(0, 2)] ?? "the database refused a statement";

/** Makes the driver's own `error` name the kind of failure in place of the value. */
export function withoutValue(error: Error): void {
  const { code } = error as DriverError;
  if (typeof code !== "string" || own.has(error)) return;
  const text = error.message;
  own.set(error, { from: error as DriverError, said: text });
  if (!code.startsWith("22")) return;
  error.message = reasonOf(code);
  if (error.stack !== undefined) error.stack = error.stack.replace(text, () => error.message);
}

/** `error` was built from `from`, and stands for it. */
export function standsFor(error: object, from: object): void {
  const known = own.get(from);
  if (known !== undefined) own.set(error, known);
}

/** What `error` says where this app's own database layer raised it: the kind, the
 *  constraint or column, and the SQLSTATE. */
export function databaseText(error: object): string | undefined {
  const from = own.get(error)?.from;
  if (from === undefined || typeof from.code !== "string") return undefined;
  const about = [from.constraint, from.column].find(
    (name) => typeof name === "string" && /^[\w$]{1,63}$/.test(name),
  );
  const code = /^[0-9A-Z]{5}$/.test(from.code) ? ` [${from.code}]` : "";
  return `${reasonOf(from.code)}${about === undefined ? "" : ` "${String(about)}"`}${code}`;
}

/** What the driver said of `error`, from the first quote on: to look a value up in, never
 *  to show. */
export function quotedText(error: object): string {
  const text = own.get(error)?.said ?? "";
  return text.slice(Math.max(0, text.indexOf('"')));
}
