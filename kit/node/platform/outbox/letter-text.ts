// Auto-generated.
// What a dead letter says of its failure.  Whoever may list letters reads it, and a
// failure's own text can quote a value of the event or of a row, which they may not be
// shown.  So a letter holds only text that is known to quote none: a rule of the model, a
// failed call by its name, the database's own message.  For another failure it names the
// kind, and either way the fields of the event whose value the withheld text quotes.
import { quotedText } from "~/platform/obs/database-text";

const MOST = 2_000;

/** The errors of this app whose text is the same whatever the values are. */
const FIXED: ReadonlySet<string> = new Set([
  "FailedByTest",
  "ForbiddenError",
  "InvariantError",
  "ReferencedInUseError",
  "RemoteCallError",
  "UnreadableEvent",
  "UnroutedEventError",
  "UpstreamFailed",
]);

/** What the letter says for the errors of this app whose own text has the id of a row or a
 *  user in it. */
const INSTEAD: Readonly<Record<string, string>> = {
  AggregateNotFoundError: "a row that it needs was not found",
  CauseNotAdmittedError: "the user who caused the event is no longer admitted to its tenant",
  ConcurrencyError: "another change to the same row came first",
};

/** The SQLSTATE classes whose messages name tables, columns and constraints only.  Class
 *  22 quotes values, which `platform/obs/query-error` takes out of it. */
const DATABASE = /^(?:08|22|23|25|40|42|53|55|57)[0-9A-Z]{3}$/;

interface Facts {
  readonly name?: unknown;
  readonly code?: unknown;
  readonly kind?: unknown;
  readonly message?: unknown;
  readonly cause?: unknown;
}

/** `error` and what caused it, outermost first. */
function chain(error: unknown): Facts[] {
  const all: Facts[] = [];
  for (let e = error; typeof e === "object" && e !== null && all.length < 5; e = (e as Facts).cause)
    all.push(e as Facts);
  return all;
}

/** The text of `error` where it is known to quote no value. */
function fixedText(errors: readonly Facts[]): string | undefined {
  const [error] = errors;
  if (error === undefined || typeof error.message !== "string") return undefined;
  // A rule of the model has a kind; an author's own code may raise one without.
  if (error.name === "DomainError" || error.name === "ValueObjectInvariantError")
    return error.kind === undefined ? undefined : error.message;
  if (typeof error.name === "string") {
    if (FIXED.has(error.name)) return error.message;
    if (Object.hasOwn(INSTEAD, error.name)) return INSTEAD[error.name];
  }
  const state = errors.find(({ code }) => typeof code === "string")?.code;
  return typeof state === "string" && DATABASE.test(state) ? error.message : undefined;
}

/** `value` stands in `text` by itself, not inside a longer word. */
function quotes(text: string, value: string): boolean {
  for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + 1)) {
    const around = `${text[at - 1] ?? " "}${text[at + value.length] ?? " "}`;
    if (!/[\p{L}\p{N}_]/u.test(around)) return true;
  }
  return false;
}

/** The texts and numbers in `value`. */
function leaves(value: unknown): string[] {
  if (typeof value === "string") return value === "" ? [] : [value];
  if (typeof value === "number") return [String(value)];
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(leaves) : [];
}

/** What the letter of `event` says when its delivery ended with `error`.  `logged`: the
 *  log line of the letter has the error's own text. */
export function letterText(
  error: unknown,
  event: Readonly<Record<string, unknown>>,
  logged: boolean,
): string {
  try {
    const errors = chain(error);
    const fixed = fixedText(errors);
    // Only text that is not shown is looked into: of text that is, the reader would learn
    // which field holds a word of it.
    const withheld = [
      ...errors.map((e) => String(e.message ?? "")).filter((text) => !fixed?.includes(text)),
      ...errors.map((e) => quotedText(e)),
    ].join("\n");
    const fields = Object.entries(event)
      .filter(([name]) => name !== "type" && !name.startsWith("__"))
      .filter(([, value]) => leaves(value).some((leaf) => quotes(withheld, leaf)))
      .map(([name]) => `'${name}'`);
    const [first] = errors;
    const given = typeof first?.name === "string" ? first.name : "";
    const name = /^[\w$]{1,60}$/.test(given) ? given : "Error";
    const code = errors.find((e) => typeof e.code === "string" && /^[\w.-]{1,60}$/.test(e.code))?.code;
    const reason = fixed ?? (code === undefined ? name : `${name} [${String(code)}]`);
    const about = [
      fields.length === 0 ? "" : ` (about the value of ${fields.join(", ")})`,
      fixed === undefined && logged ? "; the log has its text" : "",
    ].join("");
    return `${reason.replaceAll("\0", "").slice(0, MOST - about.length)}${about}`;
  } catch {
    return "Error";
  }
}
