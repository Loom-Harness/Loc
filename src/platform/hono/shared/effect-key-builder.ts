// `platform/effect-keys.ts`: the bases a running body's effect keys start with,
// in the plan's one spelling (`effectKeyBase`), and the digest that names a
// caller.  The request-key check scopes its keys by the same digest
// (`idempotency-builder.ts`), so a caller is one caller to both.

import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsNamed } from "../../../generator/_imports/ts.js";
import { NODE_MODULES } from "../../../generator/typescript/layout.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import { DELIVERY_ENVELOPE } from "../../../ir/plan/delivery.js";
import { EFFECT_KEY_HEADER, effectKeyBase, type KeyedBase } from "../../../ir/plan/effect-key.js";
import { lines } from "../../../util/code-builder.js";
import { PRINCIPAL_OPERATING_TENANT } from "../../../util/principal.js";

/** The base of a body a request runs: `handler` is the plan's name for it, `c`
 *  the request's context. */
export const requestKeyBase = (c: string, handler: string): string =>
  `${T.requestKeyBase}(${c}, ${JSON.stringify(handler)})`;

/** The base of a body a delivered event runs. */
export const messageKeyBase = (event: string, handler: string): string =>
  `${T.messageKeyBase}(${event}, ${JSON.stringify(handler)})`;

export function renderEffectKeys(): string {
  const createHash = ref(tsNamed("node:crypto", "createHash"));
  const randomUUID = ref(tsNamed("node:crypto", "randomUUID"));
  const context = refType(tsNamed(NODE_MODULES.wire, "AnswerContext"));
  const storage = ref(tsNamed("node:async_hooks", "AsyncLocalStorage"));
  // `kind:<digest of the parts>` as source: the prefix is a literal, the rest a call.
  const base = (kind: KeyedBase): string =>
    `\`${effectKeyBase(kind, { handler: "handler", caller: "callerDigest(c)", id: "id" }, (parts) => `\${digest(JSON.stringify([${parts.join(", ")}]))}`)}\``;
  return lines(
    "// Auto-generated — what the effect keys of a running body start with.",
    "",
    `const sent = new ${storage}<string>();`,
    "",
    "/** Run a started body under `key`, the effect key of the send that reached it.",
    " *  The wait opens an async context of its own, so a key scope the body begins",
    " *  ends with it and leaves the sender's as it was. */",
    "export async function runSent<T>(key: string, body: () => Promise<T>): Promise<T> {",
    "  await undefined;",
    "  return sent.run(key, body);",
    "}",
    "",
    "/** The key of the send that reached the running body. */",
    "export function sentKeyBase(): string | undefined {",
    "  return sent.getStore();",
    "}",
    "",
    "function digest(text: string): string {",
    `  return ${createHash}("sha256").update(text).digest("hex");`,
    "}",
    "",
    "/** Names the request's caller without showing it: two callers never share a key. */",
    `export function callerDigest(c: ${context}): string {`,
    '  const principal = (c as unknown as { get(k: "currentUser"): unknown }).get("currentUser") ?? null;',
    "  return digest(JSON.stringify(principal));",
    "}",
    "",
    "/** The tenant the request's caller works in. */",
    `export function callerTenant(c: ${context}): string | null {`,
    `  const principal = (c as unknown as { get(k: "currentUser"): { ${PRINCIPAL_OPERATING_TENANT}?: string | null } | undefined }).get("currentUser");`,
    `  return principal?.${PRINCIPAL_OPERATING_TENANT} ?? null;`,
    "}",
    "",
    "/** For a body a request runs: its key, told apart by handler and caller, so a",
    " *  retry repeats the same effects; a fresh id without one. */",
    `export function requestKeyBase(c: ${context} & { readonly req: { header(name: string): string | undefined } }, handler: string): string {`,
    `  const id = c.req.header(${JSON.stringify(EFFECT_KEY_HEADER)});`,
    `  return id ? ${base("request-key")} : ${randomUUID}();`,
    "}",
    "",
    "/** For a body a delivered event runs: its message's id, told apart by handler, so",
    " *  a redelivery repeats the same effects; a fresh id without one. */",
    "export function messageKeyBase(event: object, handler: string): string {",
    `  const id = (event as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey};`,
    `  return id ? ${base("message")} : ${randomUUID}();`,
    "}",
    "",
  );
}
