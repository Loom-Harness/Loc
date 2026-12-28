/** The header that names one write attempt.  The server keeps the answer under
 *  it, and a repeat of the same request gets that answer instead of running
 *  again. */
export const ATTEMPT_KEY = "idempotency-key";

/** `crypto.randomUUID` exists on https and localhost only, so a plain-http host
 *  falls back to a time and random key. */
export const attemptKey = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
