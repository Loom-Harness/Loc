// A request's caller travels on its `work` (`requestWork(c).caller`).  hono's context holds
// the principal too, where the sign-in middleware puts it and `requestCaller` takes it
// from.  A second reader of the context would have to assert the type of what it finds,
// and would keep answering for that principal in a body that runs for another one.

import { authFile } from "./layout.js";

/** The sign-in middleware, and the module that makes the caller out of what it found. */
const READERS: ReadonlySet<string> = new Set([authFile("middleware"), authFile("callers")]);

/** `c.get("currentUser")`, and the `get` a cast gives the context for it. */
const FROM_CONTEXT = /\bget\(\s*(?:\w+\s*:\s*)?["'`]currentUser["'`]/;

/** Throws when the module at `path` reads the principal off hono's context. */
export function assertCallerFromWork(path: string, text: string): void {
  if (READERS.has(path) || !FROM_CONTEXT.test(text)) return;
  throw new Error(
    `internal: ${path} reads the caller off the request's context: it takes 'requestWork(c).caller'`,
  );
}
