// A body binds what a function answers by the type the function has.  A body that asserted
// a type instead would keep compiling when the answer changed: a masked field it reads as
// a number, or a date it compares as one while it holds a string.

import { blankTsLiterals } from "../../util/ts-scan.js";

/** The modules of a context that hold bodies. */
const HOLDS_BODIES = /^[^/]+\/(?:dispatch|[^/]+\.(?:workflow|query))\.ts$/;

const ASSERTED = /\bas\s+(?:unknown|any)\b/;

/** Throws when the body module at `path` asserts the type of a value it was handed. */
export function assertTypedBodies(path: string, text: string): void {
  if (!HOLDS_BODIES.test(path) || !ASSERTED.test(blankTsLiterals(text))) return;
  throw new Error(
    `internal: ${path} asserts the type of a value: a body takes it from the function that answers it`,
  );
}
