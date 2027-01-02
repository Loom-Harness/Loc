// Auto-generated.  Do not edit by hand.

import type { UseFormSetError, FieldValues, Path } from "react-hook-form";
import { t } from "../i18n";
import type { StrictFieldMap } from "./strict-field-map";

interface ProblemDetails {
  errors?: { pointer: string; message: string; code?: string; params?: Record<string, unknown> }[];
}

export interface ApplyServerErrorsArgs<TPayload, TFormState extends FieldValues> {
  readonly error: unknown;
  readonly setError: UseFormSetError<TFormState>;
  readonly fieldMap: StrictFieldMap<TPayload, TFormState>;
  /** The top-level fields the form renders.  An error whose pointer names none
   *  of them is shown on the form instead of under a field nobody sees; left
   *  out, every pointer is taken to name a field. */
  readonly fields?: readonly string[];
}

/** Where the form-level message of a failed submit is held: react-hook-form's
 *  `root` error, which the next submit clears.  `FormFailure` renders it. */
export const SUBMIT_FAILURE_ROOT = "root.submit";

export type ServerErrorOutcome = { kind: "fields" } | { kind: "form" };

/** No catalog message is this string: `t` answers it for an absent key. */
const ABSENT_MESSAGE = "\u0000";

/** The catalog key a refusal is localized by: its aggregate's own sentence
 *  (`<type>.problem.<class>`) when the active catalog carries one, else its
 *  `code`. */
export function problemKey(code: string, params?: Record<string, unknown>): string {
  const type = params?.type;
  if (typeof type !== "string" || !code.startsWith("problem.")) return code;
  const specific = `${type}.${code}`;
  return t(specific, ABSENT_MESSAGE) === ABSENT_MESSAGE ? code : specific;
}

/** The localized text of a refusal: its catalog `code` (or its aggregate's
 *  own sentence, `problemKey`), falling back to the English the server sent,
 *  its placeholders filled from `params`.  A message whose placeholders the
 *  params cannot fill keeps the English. */
export function localizeProblem(code: string, fallback: string, params?: Record<string, unknown>): string {
  try {
    return t(problemKey(code, params), fallback, params as Parameters<typeof t>[2]);
  } catch {
    return fallback;
  }
}

/** The problem code each status answers when the body names none. */
const STATUS_PROBLEM_CODE: Readonly<Record<number, string>> = {"401":"problem.unauthenticated","403":"problem.forbidden","404":"problem.not-found","409":"problem.version-conflict","422":"problem.field-invalid","503":"problem.unavailable"};
/** The code of a status the table does not name. */
const FALLBACK_PROBLEM_CODE = "problem.internal";
/** The English of a code the table can answer, in the active locale. */
function problemEnglish(code: string): string {
  switch (code) {
    case "problem.unauthenticated":
      return t("problem.unauthenticated", "Please sign in.");
    case "problem.forbidden":
      return t("problem.forbidden", "You are not allowed to do this.");
    case "problem.not-found":
      return t("problem.not-found", "Not found");
    case "problem.version-conflict":
      return t("problem.version-conflict", "Someone else changed this. Reload and try again.");
    case "problem.field-invalid":
      return t("problem.field-invalid", "One or more fields are invalid.");
    case "problem.unavailable":
      return t("problem.unavailable", "The service is temporarily unavailable. Try again in a moment.");
    default:
      return t("problem.internal", "Something went wrong. Request id: {requestId}");
  }
}

/** A message less any sentence whose `{placeholder}` nothing filled (a
 *  refusal the server sent without the `params` its text names). */
function withoutUnfilled(text: string): string {
  const kept = text.split(/(?<=[.!?])\s+/).filter((sentence) => !/\{\w+\}/.test(sentence));
  return kept.length > 0 ? kept.join(" ") : text;
}

/** What a failed submit shows: its field errors (placed by the caller), or ONE
 *  form-level message. */
export type SubmitFailure = { kind: "fields" } | { kind: "form"; message: string };

/** Decide what a failed submit shows.  The error is read structurally: an
 *  `ApiError` (`status`, parsed `body`) or an `HttpErrorResponse`
 *  (`status`, parsed `error`). */
export function classifySubmitFailure(error: unknown): SubmitFailure {
  const earlier = (error as { name?: unknown; outcome?: unknown } | null | undefined) ?? {};
  if (earlier.name === "EarlierSave") {
    return { kind: "form", message: earlier.outcome === "saved" ? t("chrome.earlierSaved", "Your first save went through. What you changed since then is not saved yet.") : t("chrome.earlierUnknown", "This may already have been saved. Check before you save it again.") };
  }
  const failure = (error && typeof error === "object" ? error : {}) as { status?: unknown; body?: unknown; error?: unknown };
  if (typeof failure.status !== "number" || failure.status === 0) {
    return { kind: "form", message: t("chrome.unreachable", "Could not reach the server. Try again.") };
  }
  const answer = failure.body !== undefined ? failure.body : failure.error;
  const problem = (answer && typeof answer === "object" ? answer : {}) as {
    code?: unknown;
    detail?: unknown;
    title?: unknown;
    params?: Record<string, unknown>;
    errors?: unknown;
    type?: unknown;
  };
  // An `error` the model declares carries fields of its own, `errors` among them.
  const declared = typeof problem.type === "string" && problem.type.startsWith("/errors/");
  if (failure.status === 422 && !declared && Array.isArray(problem.errors) && problem.errors.length > 0) return { kind: "fields" };
  // A proxy answers these for a server it cannot reach; a server that answers
  // one itself names its problem.
  if ([502,504].includes(failure.status) && !problem.code) {
    return { kind: "form", message: t("chrome.unreachable", "Could not reach the server. Try again.") };
  }
  const code = typeof problem.code === "string" && problem.code ? problem.code : (STATUS_PROBLEM_CODE[failure.status] ?? FALLBACK_PROBLEM_CODE);
  const english =
    (typeof problem.detail === "string" && problem.detail) ||
    (typeof problem.title === "string" && problem.title) ||
    problemEnglish(code);
  return { kind: "form", message: withoutUnfilled(localizeProblem(code, english, problem.params)) };
}

/** An error that keeps how its text is made, so that it is read in the locale of
 *  the render (`fieldErrorText`) and not of the submit. */
const said = (say: () => string) => ({ type: "server", message: say(), say });

/** Show what a failed submit answered: each field error under its field, or
 *  ONE message on the form (`FormFailure`); nothing is shown outside it. */
export function applyServerErrors<TPayload, TFormState extends FieldValues>({
  error,
  setError,
  fieldMap,
  fields,
}: ApplyServerErrorsArgs<TPayload, TFormState>): ServerErrorOutcome {
  const failure = classifySubmitFailure(error);
  if (failure.kind === "form") {
    setError(SUBMIT_FAILURE_ROOT, said(() => {
      const shown = classifySubmitFailure(error);
      return shown.kind === "form" ? shown.message : failure.message;
    }));
    return { kind: "form" };
  }
  // The generated API client throws an `ApiError` carrying the parsed `body`
  // (an RFC 7807 ProblemDetails whose `errors` the rule found non-empty).
  const problem = (error as { body?: ProblemDetails }).body ?? {};
  let shown = false;
  let formMessage: (() => string) | undefined;
  for (const { pointer, message, code, params } of problem.errors ?? []) {
    const flatKey = pointerToFlat(pointer);
    const target = (fieldMap as Record<string, string | undefined>)[flatKey] ?? flatKey;
    const text = () => localizeProblem(code ?? "field.rule", message, params);
    if (fields && !fields.includes(target.split(".")[0] ?? "")) {
      formMessage ??= text;
      continue;
    }
    // The first refused field takes the focus, as one the form itself refuses does.
    setError(target as Path<TFormState>, said(text), { shouldFocus: !shown });
    shown = true;
  }
  if (formMessage !== undefined) setError(SUBMIT_FAILURE_ROOT, said(formMessage));
  return { kind: shown || formMessage === undefined ? "fields" : "form" };
}

const pointerToFlat = (p: string) =>
  p.startsWith("/") ? p.slice(1).split("/").map(decodeURIComponent).join(".") : p;
