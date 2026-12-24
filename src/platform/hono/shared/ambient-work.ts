// `platform/ambient-work.ts`: the `work` of code no entry hands one to yet (#7878,
// step 10).  A converted repository opened by such code is opened with
//
//   openOrders(ambientWork(db, events))
//
// Its caller is whoever the ambient frame names when the repository asks, and its
// events go to today's dispatcher, each in the frame today's save opens for it.  Each
// converted entry removes its uses; the last one deletes this file, and then `tsc`
// finds any place that was missed.

import { jsGlobal } from "../../../generator/_imports/ts.js";
import { kitFile } from "../../../generator/_kit/kit.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import {
  authFile,
  authModule,
  NODE_FILES,
  NODE_MODULES,
  obsModule,
} from "../../../generator/typescript/layout.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import { lines } from "../../../util/code-builder.js";
import { renderAnonymousCallers } from "./auth-callers.js";

/** The files a project needs once a repository of it uses a `work`.  With a sign-in
 *  the caller module is the auth emitter's (`emitAuthFiles`, `callers`). */
export function emitWorkFiles(
  out: Map<string, string>,
  plan: Parameters<typeof renderAmbientWork>[0],
): void {
  for (const file of [NODE_FILES.store, NODE_FILES.work] as const)
    if (!out.has(file)) out.set(file, kitFile("node", file));
  out.set(NODE_FILES.ambientWork, renderAmbientWork(plan));
  if (!plan.signIn) out.set(authFile("callers"), renderAnonymousCallers());
}

function renderAmbientWork(plan: {
  /** The deployable has a sign-in, so a frame may name a caller. */
  readonly signIn: boolean;
  /** An event may be raised in another tenant, for a partner. */
  readonly crossTenant: boolean;
}): string {
  const W = `Work<${plan.signIn ? "SignedIn" : "AnonymousScope"}>`;
  return `${lines(
    "// Auto-generated.",
    "// The `work` of code that is not handed one yet: the ambient frame's caller, and",
    "// the dispatcher its events went to before.",
    ...(plan.signIn
      ? [
          `import { requestContext } from "${obsModule("als")}";`,
          `import { anonymousScope, type Db, principalScope, reactionScope } from "${NODE_MODULES.store}";`,
          `import { type Delivery, type Raised, isWork, unboundedWork, type Work } from "${NODE_MODULES.work}";`,
          `import type { SignedIn } from "${authModule("callers")}";`,
          `import { currentEventOrigin, type EventOrigin, runAsEventOrigin${plan.crossTenant ? ", runAsRaised" : ""} } from "${authModule("middleware")}";`,
          `import type { User } from "${authModule("user-types")}";`,
        ]
      : [
          `import { type AnonymousScope, anonymousScope, type Db } from "${NODE_MODULES.store}";`,
          `import { type Delivery, type Raised, isWork, unboundedWork, type Work } from "${NODE_MODULES.work}";`,
        ]),
    "",
    "/** What the code before `work` dispatches through. */",
    "interface Dispatcher<E> {",
    "  dispatch(event: E): Promise<void>;",
    "  recordDurable?(events: readonly E[], tx: unknown): Promise<E[]>;",
    "}",
    "",
    ...(plan.signIn
      ? [
          "/** Without a frame (a seed, a timer) and in a request nobody signed in to, it is",
          " *  nobody.  The type says signed in, as today's code assumes: nobody has no tenant,",
          " *  so a scoped read finds nothing and a row that names no tenant is refused. */",
          "function ambientCaller(): SignedIn {",
          "  const user = (requestContext()?.currentUser ?? undefined) as User | undefined;",
          "  if (user === undefined) return anonymousScope() as never;",
          "  // The origin says which tenant this one was entered from, which the user does not:",
          "  // without it, what the caller raises here would carry them across.",
          "  const { tenant, sentFrom = null } = currentEventOrigin()!;",
          "  if (!user.isSystem) return principalScope(user, tenant, sentFrom);",
          "  const enteredFrom = sentFrom === (user.sentFrom ?? null) ? null : sentFrom;",
          '  return reactionScope(user, tenant, "the ambient caller", enteredFrom);',
          "}",
          "",
          "/** Run `body` in the frame of `origin`: the ambient one when it is in the same",
          " *  tenant, so what a request causes stays in the request's log. */",
          "function within<T>(origin: unknown, body: () => Promise<T>): Promise<T> {",
          "  const raisedIn = origin as EventOrigin | null;",
          "  const here = currentEventOrigin()?.tenant ?? null;",
          "  if (raisedIn === null || (raisedIn.tenant ?? null) === here) return body();",
          "  return runAsEventOrigin(raisedIn, body);",
          "}",
        ]
      : ["const within = <T>(_origin: unknown, body: () => Promise<T>): Promise<T> => body();"]),
    "",
    "/** The `work` over `db` for whoever the frame names.  Given a `work`, it is that one: a",
    " *  repository opened inside another's transaction, or by a converted entry. */",
    "export function ambientWork<E extends { readonly type: string }, H extends Db>(",
    `  db: H | ${W},`,
    "  events?: Dispatcher<E>,",
    "  /** The repository's own database, in an app with several. */",
    "  own: (db: H) => Db = (db) => db,",
    `): ${W} {`,
    `  if (isWork(db)) return db as ${W};`,
    '  if (events === undefined) throw new Error("a repository opened with a handle needs a dispatcher");',
    "  const delivery: Delivery = {",
    "    async record(raised, tx) {",
    "      if (events.recordDurable === undefined) return raised;",
    "      const rest: Raised[] = [];",
    `      for (const origin of new ${jsGlobal("Set")}(raised.map((one) => one.origin))) {`,
    "        const together = raised.filter((one) => one.origin === origin);",
    "        const kept: readonly unknown[] = await within(origin, () =>",
    "          events.recordDurable!(together.map((one) => one.event as E), tx),",
    "        );",
    "        rest.push(...together.filter((one) => kept.includes(one.event)));",
    "      }",
    "      return rest;",
    "    },",
    "    // Logged in the frame that raised it, whichever tenant it is for.",
    "    deliver({ event, origin, on }) {",
    `      if (on) ${renderHonoStoreLogCall("eventDispatched", "event_type: event.type, aggregate: on.aggregate, id: on.id", T.requestLog)}`,
    "      return within(origin, () =>",
    plan.crossTenant
      ? "        runAsRaised(event, () => events.dispatch(event as E)),"
      : "        events.dispatch(event as E),",
    "      );",
    "    },",
    "    // The dispatcher decides itself which listener's failure to log.",
    "    failed(_raised, error) {",
    "      throw error;",
    "    },",
    "    unwritten(_caller, error) {",
    "      throw error;",
    "    },",
    "  };",
    `  return unboundedWork(own(db as H), ${plan.signIn ? "ambientCaller" : "anonymousScope"}, delivery);`,
    "}",
  )}\n`;
}
