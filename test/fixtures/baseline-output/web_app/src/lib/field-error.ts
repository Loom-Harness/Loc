// Auto-generated.  Do not edit by hand.
import { t } from "../i18n";

/** A field error as react-hook-form holds it, plus the catalog code a
 *  check put on it (`zod-resolver.ts`). */
interface CodedFieldError {
  type?: string | number;
  message?: string;
  messageCode?: string;
  /** A field limit's bound (`{ min: 1 }`), the values its text names. */
  messageValues?: Record<string, unknown>;
  /** The text of a server's refusal, in the active locale (`applyServerErrors`). */
  say?: () => string;
}

/** The zod issue codes that mean the value has the wrong type or shape. */
const TYPE_MISMATCH: ReadonlySet<string> = new Set(["invalid_type", "invalid_value", "invalid_union", "unrecognized_keys"]);

/** A field error's text in the active locale, computed when the form RENDERS:
 *  the issue's catalog code (a form check's own, else the field reason its zod
 *  code names), falling back to the English message.  A server error says its own
 *  text (`applyServerErrors`). */
export function fieldErrorText(error: unknown): string | undefined {
  const fieldError = error as CodedFieldError | undefined;
  if (!fieldError?.message) return undefined;
  if (fieldError.type === "server") return fieldError.say?.() ?? fieldError.message;
  const code = fieldError.messageCode ?? (TYPE_MISMATCH.has(String(fieldError.type)) ? "field.type-mismatch" : "field.rule");
  try {
    return t(code, fieldError.message, fieldError.messageValues as Parameters<typeof t>[2]);
  } catch {
    return fieldError.message;
  }
}
