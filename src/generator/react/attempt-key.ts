// The `Idempotency-Key` of a write.  A generated page sends every write through a
// draft (`kit/react/src/platform/draft.ts`), which chooses the key and passes it
// in `headers`.  A call of the client by hand has no draft: it is one attempt,
// under a fresh key.  Either key is chosen before `request` runs, so the retry
// after a session refresh repeats it.

/** The key's module, as the generated `src/api/client.ts` imports it. */
const ATTEMPT_KEY_MODULE = "../platform/attempt-key";

const SEND = `
  send: (method: string, path: string, body: unknown, headers?: Record<string, string>) =>
    request(path, {
      method,
      body: JSON.stringify(body ?? {}),
      headers: { [ATTEMPT_KEY]: attemptKey(), ...headers },
    }),`;

/** The kit client with a key on every write.  Each anchor must be present: a kit
 *  edit that moves one fails generation here rather than dropping the key.  With
 *  `send`, the client also sends a write by any other method. */
export function withAttemptKeys(client: string, send = false): string {
  const edits: ReadonlyArray<readonly [string, string]> = [
    [
      'import { getLogger } from "../logger";',
      `import { getLogger } from "../logger";\nimport { ATTEMPT_KEY, attemptKey } from "${ATTEMPT_KEY_MODULE}";`,
    ],
    [
      'request(path, { method: "POST", body: JSON.stringify(body ?? {}), headers }),',
      `request(path, {
      method: "POST",
      body: JSON.stringify(body ?? {}),
      headers: { [ATTEMPT_KEY]: attemptKey(), ...headers },
    }),`,
    ],
    [
      'delete: (path: string) => request(path, { method: "DELETE" }),',
      `delete: (path: string, headers?: Record<string, string>) =>
    request(path, { method: "DELETE", headers: { [ATTEMPT_KEY]: attemptKey(), ...headers } }),${send ? SEND : ""}`,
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
