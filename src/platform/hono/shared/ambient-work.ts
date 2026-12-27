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
  runInOrg: ref(tsNamed(authModule("middleware"), "runInOrg")),
  runAsPrincipal: ref(tsNamed(authModule("middleware"), "runAsPrincipal")),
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
  /** An event may be raised in another tenant, for a partner. */
  readonly crossTenant: boolean;
  /** A body runs as another principal, or the system declares one. */
  readonly principals: boolean;
  /** An event starts a body. */
  readonly reacts: boolean;
  /** It keeps state in several databases. */
  readonly several: boolean;
  /** The principal's name for the tenant a delivery was sent from. */
  readonly sentFromMember: string;
  /** Then the databases a `with` block reads as it opens: the registry's, and the
   *  memberships'. */
  readonly doorReads?: readonly string[];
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
          "  // The origin says which tenant this one was entered from, which the user does not:",
          "  // without it, what the caller raises here would carry them across.",
          `  const { tenant, sentFrom = null } = ${N.currentEventOrigin}()!;`,
          `  if (!user.isSystem) return ${N.principalScope}(user, tenant, sentFrom);`,
          `  const enteredFrom = sentFrom === (user.${plan.sentFromMember} ?? null) ? null : sentFrom;`,
          `  return ${N.reactionScope}(user, tenant, "the ambient caller", enteredFrom);`,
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
    ...(plan.signIn ? renderFrames(plan) : []),
  )}\n`;
}

/** The frame's body, with what the block's own reads run on: the open transaction, or
 *  that of each database they are on. */
function opening({ several, doorReads = [] }: WorkPlan, call: string): string[] {
  if (!several) return [`  return work.run((db) => ${call} db));`];
  const names = [...new Set(doorReads)];
  const handles = names.map((name, i) => `[${JSON.stringify(name)}, db${i + 1}]`).join(", ");
  const open = names.reduceRight(
    (inner, name, i) => `work.on(${JSON.stringify(name)}).run((db${i + 1}) => ${inner})`,
    `${call} new ${T.OpenHandles}([${handles}]))`,
  );
  return [`  return ${open};`];
}

/** The two `with` blocks as `callers.ts` has them, for as long as something a block
 *  calls still reads the ambient frame: they open that frame too. */
function renderFrames(plan: WorkPlan): string[] {
  const frame = (name: string, doc: string, first: string, run: string): string[] => [
    "",
    `/** ${doc}, in its ambient frame. */`,
    `export function ${name}<T>(`,
    `  work: Work<${N.SignedIn}>,`,
    `  ${first},`,
    "  entry: { site: string },",
    `  body: (work: Work<${N.SignedIn}>) => Promise<T>,`,
    "): Promise<T> {",
    ...opening(plan, `${run}, entry, () => body(work.as(ambientCaller())),`),
    "}",
  ];
  return [
    ...frame(
      "inTenant",
      "`with currentTenant = org { … }`: the same caller, working in `org`",
      "org: unknown",
      `${N.runInOrg}(org`,
    ),
    ...(plan.principals
      ? frame(
          "asPrincipal",
          "`with currentUser = Janitor | cause { … }`: another principal",
          'principal: { service: string } | "cause"',
          `${N.runAsPrincipal}(principal`,
        )
      : []),
  ];
}
