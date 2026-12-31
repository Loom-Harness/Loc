// ---------------------------------------------------------------------------
// Static emitted-source constants for generated React projects — the
// pack-agnostic files written verbatim into every project (src/lib
// frontend-ACL helpers + money schema, and the Playwright e2e harness).
// Extracted from index.ts so the orchestrator stays focused on assembly.
// ---------------------------------------------------------------------------

import { problemKeyTs, submitFailureTs } from "../_frontend/error-codes.js";
import { MONEY_SCHEMA_TS } from "../_frontend/money-schema.js";
import { LIVE_STATUS_PROBLEM_CODE, PROXY_OUTAGE_STATUSES } from "../_frontend/submit-failure.js";
import { finalizeFrontendModule } from "../_frontend/ts-frontend-symbols.js";
import { sourceText } from "../_i18n/source-text.js";
import { TS_RUNTIME } from "../_symbols/plan.js";
import { EARLIER_SAVE_CHROME, UNSEEN_VALUE_CHROME } from "../_walker/i18n-chrome.js";
import { R, tSlot } from "./react-symbols.js";

// Shared `moneySchema` helper for React projects — emitted to
// `src/lib/schemas.ts` whenever the served deployable touches money.  The one
// definition (and why a parsed value keeps the wire's scale) lives in
// `_frontend/money-schema.ts`, shared with Vue and Svelte.
export const REACT_LIB_SCHEMAS_MONEY_TS = MONEY_SCHEMA_TS;

// =============================================================================
// Frontend ACL shared utilities.
//
// Both files are pack-agnostic and emitted into every React project under
// src/lib/.  Per-action FieldMap *instances* are NOT emitted here — they
// live next to their action's schema (currently inside src/api/<agg>.ts,
// or src/lib/schemas/<action>.schema.ts after a future schema split).
// =============================================================================

/**
 * Compile-time type machinery — erased from the runtime bundle.  Pinned
 * to every per-action FieldMap via a `satisfies StrictFieldMap<...>`
 * clause so wire-shape drift surfaces as a TSC error at the schema
 * file, not as a silent error-misrouting at runtime.
 */
export const REACT_LIB_STRICT_FIELD_MAP_TS = `// Auto-generated.  Do not edit by hand.

type NestedPaths<T> = T extends object
  ? {
      [K in keyof T & string]: T[K] extends object
        ? \`\${K}.\${NestedPaths<T[K]>}\`
        : \`\${K}\`;
    }[keyof T & string]
  : never;

/**
 * Strict bidirectional pin between a payload's nested shape and a form
 * state's flat key set.  Keys MUST be valid dot-notation leaf paths of
 * the payload; values MUST be valid keys of the form state.  Used as a
 * \`satisfies\` constraint on per-action FieldMap constants.
 */
export type StrictFieldMap<TPayload, TFormState> = {
  readonly [K in NestedPaths<TPayload>]?: keyof TFormState & string;
};
`;

/**
 * Runtime decoder for a failed submit.  Called from the form walker's generated
 * catch block: a 422's `errors[]` land on their fields, and every other
 * failure (a refusal, no answer at all) becomes ONE message on the form, held
 * as react-hook-form's `root.submit` error and rendered by `FormFailure`.
 * Pure logic, no pack specifics.
 *
 * The server never translates a response: every refusal carries the catalog
 * `code` it is localized by (and the `params` its message names), so this is
 * the app's one server-error localizer — `t(problem.code, problem.detail, problem.params)`
 * for the refusal, `t(e.code, e.message, e.params)` per field.  Under i18n
 * `t` is the app's catalog lookup; without it the English `detail` /
 * `message` the server sent is shown as-is.
 */
export function reactLibApplyServerErrorsTs(i18n: boolean, live = false): string {
  const t = i18n ? R.t : "t";
  const tLocal = i18n
    ? ""
    : `
/** No catalog in this app: the server's English is the text. */
const t = (_code: string, fallback: string, _params?: Record<string, unknown>): string => fallback;
`;
  return finalizeFrontendModule(
    `// Auto-generated.  Do not edit by hand.

import type { UseFormSetError, FieldValues, Path } from "react-hook-form";
${tSlot()}
import type { StrictFieldMap } from "./strict-field-map";
${tLocal}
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
 *  \`root\` error, which the next submit clears.  \`FormFailure\` renders it. */
export const SUBMIT_FAILURE_ROOT = "root.submit";

export type ServerErrorOutcome = { kind: "fields" } | { kind: "form" };

${problemKeyTs(t)}
/** The localized text of a refusal: its catalog \`code\` (or its aggregate's
 *  own sentence, \`problemKey\`), falling back to the English the server sent,
 *  its placeholders filled from \`params\`.  A message whose placeholders the
 *  params cannot fill keeps the English. */
export function localizeProblem(code: string, fallback: string, params?: Record<string, unknown>): string {
  try {
    return ${t}(problemKey(code, params), fallback, params as Parameters<typeof ${t}>[2]);
  } catch {
    return fallback;
  }
}

${submitFailureTs(i18n, LIVE_STATUS_PROBLEM_CODE, live ? PROXY_OUTAGE_STATUSES : [], live, t)}
${
  live
    ? `/** An error that keeps how its text is made, so that it is read in the locale of
 *  the render (\`fieldErrorText\`) and not of the submit. */
const said = (say: () => string) => ({ type: "server", message: say(), say });

`
    : ""
}/** Show what a failed submit answered: each field error under its field, or
 *  ONE message on the form (\`FormFailure\`); nothing is shown outside it. */
export function applyServerErrors<TPayload, TFormState extends FieldValues>({
  error,
  setError,
  fieldMap,
  fields,
}: ApplyServerErrorsArgs<TPayload, TFormState>): ServerErrorOutcome {
  const failure = classifySubmitFailure(error);
  if (failure.kind === "form") {
    ${
      live
        ? `setError(SUBMIT_FAILURE_ROOT, said(() => {
      const shown = classifySubmitFailure(error);
      return shown.kind === "form" ? shown.message : failure.message;
    }));`
        : `setError(SUBMIT_FAILURE_ROOT, { type: "server", message: failure.message });`
    }
    return { kind: "form" };
  }
  // The generated API client throws an \`ApiError\` carrying the parsed \`body\`
  // (an RFC 7807 ProblemDetails whose \`errors\` the rule found non-empty).
  const problem = (error as { body?: ProblemDetails }).body ?? {};
  let shown = false;
  let formMessage: ${live ? "(() => string)" : "string"} | undefined;
  for (const { pointer, message, code, params } of problem.errors ?? []) {
    const flatKey = pointerToFlat(pointer);
    const target = (fieldMap as Record<string, string | undefined>)[flatKey] ?? flatKey;
    const text = ${live ? "() => " : ""}localizeProblem(code ?? "field.rule", message, params);
    if (fields && !fields.includes(target.split(".")[0] ?? "")) {
      formMessage ??= text;
      continue;
    }
    ${
      live
        ? `// The first refused field takes the focus, as one the form itself refuses does.
    setError(target as Path<TFormState>, said(text), { shouldFocus: !shown });`
        : `setError(target as Path<TFormState>, { type: "server", message: text });`
    }
    shown = true;
  }
  if (formMessage !== undefined) setError(SUBMIT_FAILURE_ROOT, ${live ? "said(formMessage)" : `{ type: "server", message: formMessage }`});
  return { kind: shown || formMessage === undefined ? "fields" : "form" };
}

const pointerToFlat = (p: string) =>
  p.startsWith("/") ? p.slice(1).split("/").map(decodeURIComponent).join(".") : p;
`,
    "src/lib/apply-server-errors.ts",
  );
}

/** `src/lib/form-failure.tsx` — the one element a form shows for a failed
 *  submit that no field owns (`applyServerErrors` fills `root.submit`).  It is
 *  inside the form, announced as an alert, and gone once the next submit starts
 *  (react-hook-form clears `root` errors then). */
export const REACT_LIB_FORM_FAILURE_TSX = `// Auto-generated.  Do not edit by hand.

export function FormFailure({ error, testid }: { error?: { message?: string }; testid: string }) {
  if (!error?.message) return null;
  return (
    <p role="alert" data-testid={testid} style={{ color: "#c92a2a", margin: 0 }}>
      {error.message}
    </p>
  );
}
`;

/** The live frontend's `FormFailure`: beside the message of an earlier save it
 *  links to what that save made (`href`). */
export function reactLibFormFailureTsx(i18n: boolean): string {
  const open = EARLIER_SAVE_CHROME["chrome.earlierOpen"] ?? "";
  return finalizeFrontendModule(
    `// Auto-generated.  Do not edit by hand.
import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { fieldErrorText } from "./field-error";
${tSlot()}

/** Why a form was not sent when the reason is a value it was given and does not
 *  ask for, which no field can show. */
export function givenFieldError(errors: object, given: Record<string, string>): string | undefined {
  const textOf = (error: unknown): string | undefined => {
    if (!error || typeof error !== "object") return undefined;
    const own = "message" in error ? fieldErrorText(error) : undefined;
    return own ?? Object.values(error).map(textOf).find((text) => text !== undefined);
  };
  for (const [name, label] of Object.entries(given)) {
    const text = textOf((errors as Record<string, unknown>)[name]);
    if (text) return \`\${label}: \${text}\`;
  }
  return undefined;
}

export function FormFailure({ error, testid, href }: { error?: { message?: string; say?: () => string }; testid: string; href?: string }) {
  const shown = useRef<HTMLParagraphElement>(null);
  // The submit button is disabled while the form is sent and loses the focus.  It
  // goes to the reason, inside the form; an input that kept it keeps it.
  useEffect(() => {
    const { activeElement, body } = document;
    if (error?.message && (activeElement === null || activeElement === body)) shown.current?.focus();
  }, [error?.message]);
  if (!error?.message) return null;
  return (
    <p ref={shown} tabIndex={-1} role="alert" data-testid={testid} style={{ color: "#c92a2a", margin: 0, outline: "none" }}>
      {error.say?.() ?? error.message}
      {href === undefined ? null : (
        <>
          {" "}
          <Link to={href} data-testid={\`\${testid}-open\`} style={{ textDecoration: "underline" }}>
            {${i18n ? `${R.t}("chrome.earlierOpen", ${JSON.stringify(open)})` : JSON.stringify(open)}}
          </Link>
        </>
      )}
    </p>
  );
}
`,
    "src/lib/form-failure.tsx",
  );
}

/** `src/lib/unseen-value.tsx` — what a form says beside an input whose stored value
 *  it cannot show, and the one way to empty that value from there. */
export function reactLibUnseenValueTsx(i18n: boolean): string {
  const text = (name: string): string => {
    const english = JSON.stringify(UNSEEN_VALUE_CHROME[`chrome.${name}`] ?? "");
    return i18n ? `${R.t}("chrome.${name}", ${english})` : english;
  };
  return finalizeFrontendModule(
    `// Auto-generated.  Do not edit by hand.
import { useWatch, type UseFormReturn } from "react-hook-form";
import { inputsAt } from "./zod-resolver";
${tSlot()}

export function UnseenValue({ form, path, label, testid, kept, required }: { form: UseFormReturn<any, any, any>; path: string; label?: string; testid: string; kept?: boolean; required?: boolean }) {
  const values = useWatch({ control: form.control });
  const untouched = inputsAt(values, path).filter(({ value }) => value === undefined || (kept && value === ""));
  if (untouched.length === 0) return null;
  const clear = () => {
    for (const input of untouched) {
      form.setValue(input.path.join("."), null, { shouldDirty: true });
      form.clearErrors(input.path.join("."));
    }
  };
  return (
    <p className="text-sm text-muted-foreground" data-testid={testid}>
      {label ? <span className="font-medium">{label}: </span> : null}
      {kept ? ${text("unseenKept")} : ${text("unseenValue")}}
      {required ? null : (
        <button type="button" className="ml-1 underline" onClick={clear} data-testid={\`\${testid}-clear\`}>
          {${text("unseenClear")}}
        </button>
      )}
    </p>
  );
}
`,
    "src/lib/unseen-value.tsx",
  );
}

/** `src/lib/zod-resolver.ts` — `@hookform/resolvers`' `zodResolver`, keeping
 *  the catalog code a form check put on its zod issue (`params.code`) on
 *  the field error it becomes.  The stock resolver keeps only zod's own issue
 *  code, so without this a client-side rule could only render the English
 *  its schema was built with. */
export const REACT_LIB_ZOD_RESOLVER_TS = zodResolverTs(false);

/** The same for a live design pack: a required input left blank reads as
 *  missing, whatever its schema says about an empty text (a picker with nothing
 *  chosen is no id, an enum select no member). */
export const REACT_LIB_ZOD_RESOLVER_BLANKS_TS = zodResolverTs(true);

function zodResolverTs(blanks: boolean): string {
  return `// Auto-generated.  Do not edit by hand.
import { zodResolver as baseZodResolver } from "@hookform/resolvers/zod";

interface ProblemIssue {
  path: PropertyKey[];
  params?: { ${TS_RUNTIME.issueCode}?: string; ${TS_RUNTIME.issueValues}?: Record<string, unknown> };
}

${
  blanks
    ? `function isBlank(values: unknown, path: PropertyKey[]): boolean {
  let value: any = values;
  for (const segment of path) value = value?.[segment as string];
  return value === "" || value === null || value === undefined;
}

`
    : ""
}/** The stock zodResolver, plus each issue's catalog code (\`messageCode\`)
 *  and a field limit's bound (\`messageValues\`) on its field error, so the
 *  error localizes when the form RENDERS
 *  (\`fieldErrorText\`) rather than when the schema was built. */
export const zodResolver = ((schema: any, schemaOptions?: any, resolverOptions?: any) => {
  const resolve = baseZodResolver(schema, schemaOptions, resolverOptions);
  return async (values: any, context: any, options: any) => {
    const result = await resolve(values, context, options);
    if (Object.keys(result.errors).length === 0) return result;
    const parsed = await schema.safeParseAsync(values);
    for (const issue of (parsed.error?.issues ?? []) as ProblemIssue[]) {
      const code = issue.params?.${TS_RUNTIME.issueCode}${blanks ? ` ?? (isBlank(values, issue.path) ? "field.missing" : undefined)` : ""};
      if (!code) continue;
      let node: any = result.errors;
      for (const segment of issue.path) node = node?.[segment as string];
      if (node && typeof node === "object" && node.messageCode === undefined) {
        node.messageCode = code;${
          blanks
            ? `
        if (code === "field.missing") node.message = ${JSON.stringify(sourceText("field.missing", "Required"))};`
            : ""
        }
        if (issue.params?.${TS_RUNTIME.issueValues}) node.messageValues = issue.params.${TS_RUNTIME.issueValues};
      }
    }
    return result;
  };
}) as typeof baseZodResolver;
${
  blanks
    ? `
/** The inputs \`path\` names in \`values\`: \`*\` is each row of a list, and a group
 *  that is not there has none. */
export function inputsAt(values: unknown, path: string): { path: string[]; value: unknown }[] {
  let found: { path: string[]; value: any }[] = [{ path: [], value: values }];
  for (const key of path.split("."))
    found = found.flatMap((at) => {
      if (at.value === null || at.value === undefined) return [];
      if (key !== "*") return [{ path: [...at.path, key], value: at.value[key] }];
      return (at.value as unknown[]).map((row, i) => ({ path: [...at.path, String(i)], value: row }));
    });
  return found;
}

const blank = (value: any): boolean =>
  value === null || value === undefined || value.length === 0 || (typeof value === "string" && value.trim() === "");

/** \`resolve\`, refusing a blank at each of \`paths\`, and at each of \`untouched\`
 *  one the user did not leave there: the form could not show what is stored, or
 *  the input takes a number.  Sending the blank would overwrite the stored value.
 *  A blank one of \`kept\` is left out of the request, which keeps it. */
export function refusingBlanks<R>(
  resolve: R,
  paths: readonly (string | false)[],
  untouched: readonly (string | false)[] = [],
  kept: readonly string[] = [],
): R {
  return (async (held: any, context: any, options: any) => {
    const values = { ...held };
    for (const name of kept) if (values[name] === "") values[name] = undefined;
    const result = await (resolve as any)(values, context, options);
    const at = (all: readonly (string | false)[], refused: (value: unknown) => boolean) =>
      all.flatMap((path) => (path === false ? [] : inputsAt(values, path).filter((i) => refused(i.value))));
    const missing = [...at(paths, blank), ...at(untouched, (value) => value === undefined)];
    if (missing.length === 0) return result;
    const errors: any = { ...result.errors };
    for (const { path } of missing) {
      const last = path[path.length - 1] as string;
      let node = errors;
      for (const key of path.slice(0, -1)) node = node[key] = { ...node[key] };
      node[last] = { type: "required", message: ${JSON.stringify(sourceText("field.missing", "Required"))}, messageCode: "field.missing" };
    }
    return { values: {}, errors };
  }) as R;
}
`
    : ""
}`;
}

/** `src/lib/field-error.ts` — the render-time field-error localizer every
 *  React form's error slot calls (`fieldErrorText(errors.foo)`). */
export function reactLibFieldErrorTs(i18n: boolean, live = false): string {
  const t = i18n ? R.t : "t";
  const tSource = i18n
    ? `${tSlot()}\n`
    : `
/** No catalog in this app: the English message is the text. */
const t = (_code: string, fallback: string, _params?: Record<string, unknown>): string => fallback;
`;
  return finalizeFrontendModule(
    `// Auto-generated.  Do not edit by hand.
${tSource}
/** A field error as react-hook-form holds it, plus the catalog code a
 *  check put on it (\`zod-resolver.ts\`). */
interface CodedFieldError {
  type?: string | number;
  message?: string;
  messageCode?: string;
  /** A field limit's bound (\`{ min: 1 }\`), the values its text names. */
  messageValues?: Record<string, unknown>;${
    live
      ? `
  /** The text of a server's refusal, in the active locale (\`applyServerErrors\`). */
  say?: () => string;`
      : ""
  }
}

/** The zod issue codes that mean the value has the wrong type or shape. */
const TYPE_MISMATCH: ReadonlySet<string> = new Set(["invalid_type", "invalid_value", "invalid_union", "unrecognized_keys"]);

/** A field error's text in the active locale, computed when the form RENDERS:
 *  the issue's catalog code (a form check's own, else the field reason its zod
 *  code names), falling back to the English message.  A server error ${
   live
     ? "says its own\n *  text (`applyServerErrors`)."
     : "was\n *  localized when it was applied (`applyServerErrors`), so it renders as-is."
} */
export function fieldErrorText(error: unknown): string | undefined {
  const fieldError = error as CodedFieldError | undefined;
  if (!fieldError?.message) return undefined;
  if (fieldError.type === "server") return ${live ? "fieldError.say?.() ?? " : ""}fieldError.message;
  const code = fieldError.messageCode ?? (TYPE_MISMATCH.has(String(fieldError.type)) ? "field.type-mismatch" : "field.rule");
  try {
    return ${t}(code, fieldError.message, fieldError.messageValues as Parameters<typeof ${t}>[2]);
  } catch {
    return fieldError.message;
  }
}
`,
    "src/lib/field-error.ts",
  );
}

// The Playwright e2e harness scaffolding (fixtures / config /
// package.json / tsconfig) moved to
// `src/generator/_frontend/e2e-harness.ts` — shared with the Svelte
// frontend.  Re-exported so react + system consumers keep this path.
export {
  E2E_FIXTURES_TS,
  E2E_TSCONFIG_JSON,
  e2ePackageJson,
  PLAYWRIGHT_CONFIG_TS,
} from "../_frontend/e2e-harness.js";
