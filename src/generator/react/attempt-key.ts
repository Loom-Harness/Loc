// The `Idempotency-Key` of a submit: every call of a write method on the api
// client is one attempt and names it with a fresh key.  The key is chosen
// before `request` runs, so the retry after a session refresh repeats it.  A
// write that got no answer keeps its key for the user's next press.

import { EFFECT_KEY_HEADER } from "../../ir/plan/effect-key.js";

/** `crypto.randomUUID` exists on https and localhost only, so a plain-http host
 *  falls back to a time and random key. */
const ATTEMPT_KEY = `// Names one submit attempt, so the server can tell a repeat of it apart.
const attemptKey = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : \`\${Date.now().toString(36)}-\${Math.random().toString(36).slice(2, 10)}\`;

// The keys of the writes that got no answer, by what they ask.  The user is told
// to try again, and the server may have done the write already.  Asked again on
// another visit, the same write is a new one.
const unanswered = new Map<string, string>();

/** Did the server leave open whether the write was done?  No answer, a gateway's
 *  5xx, or "the first request is still running". */
const leftOpen = (err: unknown): boolean =>
  !(err instanceof ApiError) ||
  err.status >= 500 ||
  (err.status === 409 && (err.body as { code?: unknown } | null)?.code === "problem.internal");

/** Send a write under a key.  The next press of the same write repeats the key of
 *  one that got no answer, and the server answers with what it stored. */
async function submit(path: string, init: RequestInit & { method: string }): Promise<unknown> {
  const visit = (window.history.state as { key?: string } | null)?.key ?? "";
  const what = \`\${visit} \${init.method} \${path} \${String(init.body ?? "")}\`;
  const key = unanswered.get(what) ?? attemptKey();
  unanswered.delete(what);
  try {
    return await request(path, { ...init, headers: { "${EFFECT_KEY_HEADER}": key, ...init.headers } });
  } catch (err) {
    if (leftOpen(err)) unanswered.set(what, key);
    throw err;
  }
}

export const api = {`;

/** The kit client with a key on every write.  Each anchor must be present: a kit
 *  edit that moves one fails generation here rather than dropping the key. */
export function withAttemptKeys(client: string): string {
  const edits: ReadonlyArray<readonly [string, string]> = [
    ["export const api = {", ATTEMPT_KEY],
    [
      'request(path, { method: "POST", body: JSON.stringify(body ?? {}), headers }),',
      'submit(path, { method: "POST", body: JSON.stringify(body ?? {}), headers }),',
    ],
    [
      'delete: (path: string) => request(path, { method: "DELETE" }),',
      'delete: (path: string) => submit(path, { method: "DELETE" }),',
    ],
  ];
  let out = client;
  for (const [anchor, text] of edits) {
    if (!out.includes(anchor)) {
      throw new Error(`internal: the api client kit lost its anchor ${JSON.stringify(anchor)}`);
    }
    out = out.replace(anchor, () => text);
  }
  return out;
}
