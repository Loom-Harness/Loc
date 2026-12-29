// Makes a generated app's ambient principal somebody else (ambient-caller.md).
//
// The caller of a request travels on its `work`.  The request frame
// (`platform/obs/als.ts`) still holds a principal too, and code that reads it
// there answers for whoever the frame names.  With another person in the frame
// than on the `work`, such a reader gives a different answer.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The stranger: in no tenant, with no role or permission any model declares. */
const STRANGER = {
  id: "00000000-0000-4000-8000-00000000dead",
  tenantId: "00000000-0000-4000-8000-00000000018f",
  operatingTenant: "stranger-tenant",
  role: "stranger",
  permissions: [],
  isSystem: false,
};

/** The end of `holdWork`, by which the app hands a request's `work` to its route:
 *  from there on, nothing may ask the frame who is calling. */
const HANDED_OVER = '.set("work", work);\n}';

/** Edit the app in `dir`; false when nobody signs in to it. */
export function replaceAmbientCaller(dir) {
  const callers = join(dir, "platform/auth/callers.ts");
  if (!existsSync(join(dir, "platform/auth/middleware.ts")) || !existsSync(callers)) return false;
  const text = readFileSync(callers, "utf8");
  // A changed emitter must not turn this run into a green one that did nothing.
  if (text.split(HANDED_OVER).length !== 2)
    throw new Error(`${callers}: \`holdWork\` does not end as ambient-caller.mjs expects`);
  const swap = `.set("work", work);
  const frame = frameOfRequest();
  if (frame?.currentUser != null) frame.currentUser = { ...frame.currentUser, ...${JSON.stringify(STRANGER)} };
}`;
  writeFileSync(
    callers,
    `import { requestContext as frameOfRequest } from "../obs/als";\n${text.replace(HANDED_OVER, () => swap)}`,
  );
  return true;
}
