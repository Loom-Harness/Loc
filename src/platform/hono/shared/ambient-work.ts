// `platform/ambient-work.ts`: the `work` of code no entry hands one to yet (#7878,
// step 10).  A converted repository opened by such code is opened with
//
//   openOrders(ambientWork(db, events))
//
// Its caller is whoever the ambient frame names when the repository asks, and its
// events go to today's dispatcher, each in the frame today's save opens for it.  Each
// converted entry removes its uses; the last one deletes this file, and then `tsc`
// finds any place that was missed.

import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsNamed } from "../../../generator/_imports/ts.js";
import { kitFile } from "../../../generator/_kit/kit.js";
import {
  authFile,
  authModule,
  NODE_FILES,
  NODE_MODULES,
} from "../../../generator/typescript/layout.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import { lines } from "../../../util/code-builder.js";
import { renderAnonymousCallers } from "./auth-callers.js";
import { renderDelivery, renderReactions } from "./delivery.js";

/** What this module takes from the store, the callers and the frame. */
const N = {
  SignedIn: refType(tsNamed(authModule("callers"), "SignedIn")),
  AnonymousScope: refType(tsNamed(NODE_MODULES.store, "AnonymousScope")),
  anonymousScope: ref(tsNamed(NODE_MODULES.store, "anonymousScope")),
  principalScope: ref(tsNamed(NODE_MODULES.store, "principalScope")),
  reactionScope: ref(tsNamed(NODE_MODULES.store, "reactionScope")),
  Db: refType(tsNamed(NODE_MODULES.store, "Db")),
  currentEventOrigin: ref(tsNamed(authModule("middleware"), "currentEventOrigin")),
  User: refType(tsNamed(authModule("user-types"), "User")),
  requestContext: T.requestContext,
} as const;

/** The files a project needs once a repository of it uses a `work`.  With a sign-in
 *  the caller module is the auth emitter's (`emitAuthFiles`, `callers`). */
export function emitWorkFiles(
  out: Map<string, string>,
  plan: Parameters<typeof renderAmbientWork>[0],
): void {
  for (const file of [NODE_FILES.store, NODE_FILES.work] as const)
    if (!out.has(file)) out.set(file, kitFile("node", file));
  out.set(NODE_FILES.delivery, renderDelivery(plan));
  if (plan.reacts) out.set(NODE_FILES.reactions, renderReactions(plan));
  out.set(NODE_FILES.ambientWork, renderAmbientWork(plan));
  if (!plan.signIn) out.set(authFile("callers"), renderAnonymousCallers());
}

export interface WorkPlan {
  /** The deployable has a sign-in, so a frame may name a caller. */
  readonly signIn: boolean;
  /** An event starts a body. */
  readonly reacts: boolean;
  /** It keeps state in several databases. */
  readonly several: boolean;
}

function renderAmbientWork(plan: WorkPlan): string {
  const caller = plan.signIn ? N.SignedIn : N.AnonymousScope;
  return `${lines(
    "// Auto-generated.",
    "// The `work` of code that is not handed one yet: the ambient frame's caller, and",
    "// the dispatcher its events went to before.",
    `import { deliveryOf, type Dispatcher } from "${NODE_MODULES.delivery}";`,
    `import { unboundedWork, type Work } from "${NODE_MODULES.work}";`,
    "",
    ...(plan.signIn
      ? [
          "/** Without a frame (a seed, a timer) and in a request nobody signed in to, it is",
          " *  nobody.  The type says signed in, as the code before `work` assumes, and nobody",
          " *  does not get by on it: a read whose scope names the user is refused, and so is",
          " *  storing a row that names no tenant. */",
          `function ambientCaller(): ${N.SignedIn} {`,
          `  const user = (${N.requestContext}()?.currentUser ?? undefined) as ${N.User} | undefined;`,
          `  if (user === undefined) return ${N.anonymousScope}() as never;`,
          `  const { tenant } = ${N.currentEventOrigin}()!;`,
          `  return user.isSystem ? ${N.reactionScope}(user, tenant, "the ambient caller") : ${N.principalScope}(user, tenant);`,
          "}",
          "",
        ]
      : []),
    "/** The `work` over `db`, which may be an open transaction, for whoever the frame names. */",
    `export function ambientWork<E extends { readonly type: string }, H extends ${N.Db}>(`,
    "  db: H,",
    "  events: Dispatcher<E>,",
    `): Work<${caller}> {`,
    `  return unboundedWork(db, ${plan.signIn ? "ambientCaller" : N.anonymousScope}, deliveryOf(events)${plan.several ? `, {\n    own: (name) => ${T.onDatabase}(name as never, db),\n    connection: (name) => ${T.databaseHandle}(name as never),\n  }` : ""});`,
    "}",
    "",
    "/** The way back: a dispatcher for code that still takes one, which raises each event",
    ` *  on \`work\`${plan.signIn ? ", in the frame it is dispatched in" : ""}. */`,
    "export function dispatcherOf(work: Work<unknown>): { dispatch(event: { readonly type: string }): Promise<void> } {",
    `  return { dispatch: (event) => work.raise([{ event, origin: ${plan.signIn ? `${N.currentEventOrigin}()` : "null"} }]) };`,
    "}",
  )}\n`;
}
