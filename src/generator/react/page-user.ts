// Whose page it is: the api client half of the session-user check, and the
// persisted stores of that user.
//
// Every tab of a browser shares the session cookie, so a tab can go on with one
// user's page under another user's session.  The client learns whose session it
// is from `/auth/me`, sends it with every request, and starts the page over when
// the api answers that the session is now another's.

import type { StoreIR } from "../../ir/types/loom-ir.js";
import { RUNTIME_HEADERS } from "../../util/runtime-wire-names.js";
import { storeStorageKey } from "../../util/system-namespace.js";
import { finalizeFrontendModule } from "../_frontend/ts-frontend-symbols.js";
import { tsImportSlot } from "../_imports/ts.js";
import { storeHookRef } from "./react-symbols.js";

const HEADER = RUNTIME_HEADERS.sessionUser;

const PAGE_USER = `// Whose session this page was opened in, as \`/auth/me\` answered it.
let openedBy: string | null = null;

/** The key of the user this page belongs to, once the session is known. */
export const pageUser = (): string | null => openedBy;

const pageUserHeader = (path: string): Record<string, string> =>
  openedBy === null || path.startsWith("/auth/") ? {} : { "${HEADER}": openedBy };

/** Does the api answer for another user than this page's?  Then the page starts
 *  over, and the answer reaches nobody. */
function isOthersSession(response: Response): boolean {
  const now = response.headers.get("${HEADER}");
  if (now === null) return false;
  openedBy ??= now;
  if (now === openedBy) return false;
  window.location.reload();
  return true;
}

`;

/** The kit client with the check on every request.  Each anchor must be present:
 *  a kit edit that moves one fails generation here rather than dropping it. */
export function withPageUser(client: string): string {
  const both = (src: string, anchor: string, text: string): string => {
    if (src.split(anchor).length !== 3) {
      throw new Error(`internal: the api client kit lost its anchor ${JSON.stringify(anchor)}`);
    }
    return src.replaceAll(anchor, () => text);
  };
  const id = '      "x-correlation-id": CORRELATION_ID,\n';
  const read = "  const text = await response.text();\n";
  let out = both(client, id, `${id}      ...pageUserHeader(path),\n`);
  out = both(out, read, `  if (isOthersSession(response)) return new Promise(() => {});\n${read}`);
  const start = "async function rawFetch(";
  if (!out.includes(start)) throw new Error("internal: the api client kit lost its rawFetch");
  return out.replace(start, () => `${PAGE_USER}${start}`);
}

/** The kit client of an app without a sign-in: no session to renew, so a request
 *  goes out once, and what renews one is unused (`unused.ts` leaves it out). */
export function withoutSession(client: string): string {
  const choice = "const request = HAS_AUTH_UI ? requestWithRefresh : rawFetch;";
  if (!client.includes(choice)) throw new Error("internal: the api client kit lost its request");
  return client.replace(choice, "const request = rawFetch;");
}

/** The stores a browser keeps after the page is gone. */
export const keptStores = (stores: readonly StoreIR[]): StoreIR[] =>
  stores.filter((s) => s.lifetime === "persistLocal" || s.lifetime === "persistSession");

/** `src/auth/own-stores.ts`: opens the signed-in user's own copy of each kept
 *  store, so the next user of the browser does not find a draft of the one
 *  before.  What a visitor filled on a public page goes with them into the sign-in. */
export function renderOwnStores(
  stores: readonly StoreIR[],
  namespace: string,
  fileOf: (store: StoreIR) => string,
  /** The ui has public pages, which show the stores to a visitor too. */
  visitors = false,
): string {
  return finalizeFrontendModule(
    `// Auto-generated.
${stores.map((s) => tsImportSlot(`~/src/stores/${fileOf(s)}`)).join("\n")}

${
  visitors
    ? CARRIED
    : `/** Open the copies of the kept stores that belong to \`user\`. */
export function openOwnStores(user: string): void {
  // A copy that names no user belongs to nobody.`
}
  try {
${stores
  .map((s) => {
    const storage = s.lifetime === "persistLocal" ? "localStorage" : "sessionStorage";
    const key = JSON.stringify(storeStorageKey(namespace, s.name));
    return visitors
      ? `    carry(${storage}, ${key}, user, ${storeHookRef(s.name)}.getInitialState());`
      : `    ${storage}.removeItem(${key});`;
  })
  .join("\n")}
  } catch {
    // The browser refuses storage, so nothing was kept.
  }
${stores
  .map((s) => {
    const hook = storeHookRef(s.name);
    return `  ${hook}.persist.setOptions({ name: ${JSON.stringify(`${storeStorageKey(namespace, s.name)}:`)} + user });
  void ${hook}.persist.rehydrate();`;
  })
  .join("\n")}
}
${visitors ? visitorStores(stores, namespace) : ""}`,
    "src/auth/own-stores.ts",
  );
}

/** What a visitor filled is theirs when they sign in.  The copy is compared with the
 *  text the store writes of its defaults: one that says no more was never filled, and
 *  the user's earlier copy stands. */
const CARRIED = `/** Hands the copy a visitor filled to \`user\`, in place of the one they had; a copy
 *  at the store's defaults is dropped. */
function carry(storage: Storage, name: string, user: string, defaults: unknown): void {
  const filled = storage.getItem(name);
  // First: a move, which makes room for the copy it writes.
  storage.removeItem(name);
  if (filled === null || filled === JSON.stringify({ state: defaults, version: 0 })) return;
  try {
    storage.setItem(\`\${name}:\${user}\`, filled);
  } catch {
    // The storage is full: the copy is dropped.
  }
}

/** Open the copies of the kept stores that belong to \`user\`, with what they filled
 *  before they signed in. */
export function openOwnStores(user: string): void {`;

/** The visitor's half: the copy under the store's own name, which names no user. */
const visitorStores = (stores: readonly StoreIR[], namespace: string): string => `
/** Open the copies a visitor works on.  \`signedOut\`: a user's copies are on
 *  screen, and the visitor starts from empty ones. */
export function openVisitorStores(signedOut: boolean): void {
${stores
  .map((s) => {
    const hook = storeHookRef(s.name);
    return `  ${hook}.persist.setOptions({ name: ${JSON.stringify(storeStorageKey(namespace, s.name))} });
  if (signedOut) ${hook}.setState(${hook}.getInitialState(), true);
  else void ${hook}.persist.rehydrate();`;
  })
  .join("\n")}
}
`;
