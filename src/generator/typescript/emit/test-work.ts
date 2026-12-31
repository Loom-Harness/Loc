// `test/work.ts`: the entry of a generated integration test.  A test is one entry, as a
// request is, and runs for the user it names.

import { lines } from "../../../util/code-builder.js";
import { refType, tsNamed } from "../../_imports/ts.js";
import { authModule, NODE_MODULES } from "../layout.js";
import { STORE_WORK } from "../open-repository.js";
import { T } from "../ts-symbols.js";

export function renderTestWork(plan: {
  /** The app has a sign-in, so a test names its user. */
  readonly signIn: boolean;
  /** It keeps state in several databases. */
  readonly several: boolean;
}): string {
  const Db = refType(tsNamed(NODE_MODULES.store, "Db"));
  const Dispatcher = refType(tsNamed(NODE_MODULES.delivery, "Dispatcher"));
  const Claims = refType(tsNamed(authModule("user-types"), "UserClaims"));
  const connections = plan.several ? `(name) => ${T.onDatabase}(name as never, db)` : "db";
  const opened = `${T.withWork}(${connections}, caller, ${T.deliveryOf}(events), body)`;
  return `${lines(
    "// Auto-generated.",
    "// What a generated test runs on: a `work` of its own, as a request has.",
    "",
    ...(plan.signIn
      ? [
          `const callerFrom = (claims: ${Claims}): ${refType(tsNamed(authModule("callers"), "StoreCaller"))} => ${T.callerOf}(${T.principalOf}(claims));`,
          "",
          "/** Run `body` over `db` for the user of `claims`.  What it raises goes to `events`. */",
        ]
      : ["/** Run `body` over `db`.  What it raises goes to `events`. */"]),
    "export function testing<E extends { readonly type: string }>(",
    `  db: ${Db},`,
    `  events: ${Dispatcher}<E>,`,
    plan.signIn && `  claims: ${Claims},`,
    `  body: (work: ${STORE_WORK}) => Promise<void>,`,
    "): Promise<void> {",
    plan.signIn
      ? "  const caller = callerFrom(claims);"
      : `  const caller = ${T.reactionTo}(null, "a test");`,
    plan.signIn
      ? `  return ${T.runInOwnContext}(${T.actorOf}(caller), () => ${opened});`
      : `  return ${opened};`,
    "}",
    ...(plan.signIn
      ? [
          "",
          "/** `work` for the user of `claims`, from an `as { … }` line on. */",
          `export function actingAs(work: ${STORE_WORK}, claims: ${Claims}): ${STORE_WORK} {`,
          "  return work.as(callerFrom(claims));",
          "}",
        ]
      : []),
  )}\n`;
}
