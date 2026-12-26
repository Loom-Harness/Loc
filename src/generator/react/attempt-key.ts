// The `Idempotency-Key` of a submit: every call of a write method on the api
// client is one attempt and names it with a fresh key.  The key is chosen
// before `request` runs, so the retry after a session refresh repeats it.

import { EFFECT_KEY_HEADER } from "../../ir/plan/effect-key.js";

/** `crypto.randomUUID` exists on https and localhost only, so a plain-http host
 *  falls back to a time and random key. */
const ATTEMPT_KEY = `// Names one submit attempt, so the server can tell a repeat of it apart.
const attemptKey = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : \`\${Date.now().toString(36)}-\${Math.random().toString(36).slice(2, 10)}\`;

export const api = {`;

const SEND = (header: string): string => `
  send: (method: string, path: string, body: unknown, headers?: Record<string, string>) =>
    request(path, {
      method,
      body: JSON.stringify(body ?? {}),
      headers: { ${header}, ...headers },
    }),`;

/** The kit client with a key on every write.  Each anchor must be present: a kit
 *  edit that moves one fails generation here rather than dropping the key.  With
 *  `send`, the client also sends a write by any other method. */
export function withAttemptKeys(client: string, send = false): string {
  const header = `"${EFFECT_KEY_HEADER}": attemptKey()`;
  const edits: ReadonlyArray<readonly [string, string]> = [
    ["export const api = {", ATTEMPT_KEY],
    [
      'request(path, { method: "POST", body: JSON.stringify(body ?? {}), headers }),',
      `request(path, {
      method: "POST",
      body: JSON.stringify(body ?? {}),
      headers: { ${header}, ...headers },
    }),`,
    ],
    [
      'delete: (path: string) => request(path, { method: "DELETE" }),',
      `delete: (path: string) => request(path, { method: "DELETE", headers: { ${header} } }),${send ? SEND(header) : ""}`,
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
