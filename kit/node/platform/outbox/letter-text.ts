// Auto-generated.
// What a dead letter says of its failure.  Whoever may list letters reads it, and a
// failure's own text can quote a value of the event or of a row, which they may not be
// shown.  So a letter holds only text from closed lists: a rule of the model, a call of the
// model by its name, what the app's database layer says without a value.  Of another
// failure it names the kind; an author's own text is never shown, in whatever class.
// Either way it names the fields of the event whose value the withheld text quotes.
import { databaseText, quotedText } from "~/platform/obs/database-text";
import { isStated } from "~/platform/obs/stated";

const MOST = 2_000;

/** What this app's generated code may say (`platform/outbox/known-texts`). */
export interface KnownTexts {
  /** The refusals of the model's rules. */
  readonly rules: ReadonlySet<string>;
  /** The calls of other systems, as `<port>.<operation>`. */
  readonly calls: ReadonlySet<string>;
}

/** What the letter says for errors of this app whose own text names a row, a user or a
 *  place. */
const INSTEAD: Readonly<Record<string, string>> = {
  AggregateNotFoundError: "a row that it needs was not found",
  CauseNotAdmittedError: "the user who caused the event is no longer admitted to its tenant",
  ConcurrencyError: "another change to the same row came first",
  DatabaseUnavailable: "the database is not available",
  LostRow: "another change to the same row came first",
  ReferencedInUseError: "a row is still referenced by another",
  UnroutedEventError: "no queue is bound for the event",
};

const KINDS: ReadonlySet<string> = new Set([
  ...["Error", "AggregateError", "AbortError", "RangeError", "ReferenceError", "SyntaxError"],
  ...["TimeoutError", "TypeError", "URIError", "DisallowedError", "DomainError"],
  ...["ExternHandlerError", "ForbiddenError", "InvariantError", "UpstreamFailed", "ZodError"],
]);
const CODES: ReadonlySet<string> = new Set([
  ...["ECONNABORTED", "ECONNREFUSED", "ECONNRESET", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"],
  ...["ENOENT", "ENOTFOUND", "EPIPE", "ETIMEDOUT", "ABORT_ERR", "ERR_INVALID_URL"],
]);

interface Facts {
  readonly name?: unknown;
  readonly code?: unknown;
  readonly message?: unknown;
  readonly stack?: unknown;
  readonly cause?: unknown;
  readonly port?: unknown;
  readonly op?: unknown;
  readonly status?: unknown;
}

/** `error` and what caused it, outermost first. */
function chain(error: unknown): Facts[] {
  const all: Facts[] = [];
  for (let e = error; typeof e === "object" && e !== null && all.length < 5; e = (e as Facts).cause)
    all.push(e as Facts);
  return all;
}

/** The text of the failure where it is one of the known ones.  `whole`: nothing of it is
 *  withheld. */
function knownText(
  errors: readonly Facts[],
  known: KnownTexts,
): { readonly text: string; readonly whole?: true } | undefined {
  const [error] = errors;
  if (error === undefined) return undefined;
  const { name, message, port, op, status } = error;
  if (typeof message === "string" && (known.rules.has(message) || isStated(error)))
    return { text: message, whole: true };
  const broken = errors[1]?.message;
  if (name === "InvariantError" && typeof broken === "string" && known.rules.has(broken))
    return { text: `an invariant broke: ${broken}`, whole: true };
  if (typeof port === "string" && typeof op === "string" && known.calls.has(`${port}.${op}`))
    return {
      text: `${port}.${op} failed${Number.isInteger(status) ? ` with status ${String(status)}` : ""}`,
    };
  const instead = typeof name === "string" && Object.hasOwn(INSTEAD, name) ? INSTEAD[name] : undefined;
  const text = instead ?? errors.map((e) => databaseText(e)).find((said) => said !== undefined);
  return text === undefined ? undefined : { text };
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
  known: KnownTexts,
): string {
  try {
    const errors = chain(error);
    const { text, whole } = knownText(errors, known) ?? {};
    // Only text that is not shown is looked into: of text that is, the reader would learn
    // which field holds a word of it.
    const withheld = (whole ? [] : errors)
      .map((e) => (databaseText(e) === undefined ? String(e.message ?? "") : quotedText(e)))
      .join("\n");
    const fields = Object.entries(event)
      .filter(([name]) => name !== "type" && !name.startsWith("__"))
      .filter(([, value]) => leaves(value).some((leaf) => quotes(withheld, leaf)))
      .map(([name]) => `'${name}'`);
    const kind = KINDS.has(String(errors[0]?.name)) ? String(errors[0]?.name) : "Error";
    const code = errors.map((e) => String(e.code)).find((c) => CODES.has(c));
    const reason = text ?? (code === undefined ? kind : `${kind} [${code}]`);
    const about = [
      fields.length === 0 ? "" : ` (about the value of ${fields.join(", ")})`,
      text === undefined && logged ? "; the log has its text" : "",
    ].join("");
    return `${reason.replaceAll("\0", "").slice(0, MOST - about.length)}${about}`;
  } catch {
    return "Error";
  }
}

/** The places in the code that `error` and its causes passed, innermost first, without
 *  their texts: a log line may hold them whatever the event is. */
export function placesOf(error: unknown): string[] {
  const places: string[] = [];
  try {
    for (const { stack, message } of chain(error).reverse()) {
      if (typeof stack !== "string") continue;
      const said = String(message ?? "");
      const from = said === "" ? 0 : Math.max(0, stack.lastIndexOf(said) + said.length);
      for (const line of stack.slice(from).split("\n")) {
        const place = /^\s+at .*?\(?(?:file:\/\/)?(\/[\w./@+-]+:\d+:\d+)\)?$/.exec(line)?.[1];
        if (place !== undefined && !place.includes("/node_modules/") && !places.includes(place))
          places.push(place);
      }
    }
  } catch {
    // A thrown value need not have a stack that can be read.
  }
  return places.slice(0, 12);
}
