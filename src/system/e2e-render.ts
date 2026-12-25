import { nullishOperand } from "../generator/_expr/coalesce.js";
import { groupedOperand, groupedOperands } from "../generator/_expr/grouping.js";
import { FRONTEND_DECIMAL } from "../generator/_expr/js-decimal.js";
import { jsIntrinsicRenderers } from "../generator/_expr/js-intrinsics.js";
import { isDescendingSort } from "../generator/typescript/render-expr.js";
import { CACHE_STATUS_HEADER } from "../ir/plan/cache.js";
import { projectionQueryParams } from "../ir/plan/projection-params.js";
import { polymorphicReadOperations } from "../ir/plan/repo-polymorphic.js";
import { resolveRoute } from "../ir/plan/route-handler.js";
import { routeSuccess } from "../ir/plan/route-success.js";
import { seededOrgId, tenantSourceOf } from "../ir/plan/tenant-source.js";
import { advancesTime } from "../ir/plan/test-clock.js";
import { failedRecords, failsSends, settlesDelivery } from "../ir/plan/test-delivery.js";
import { pagedReturn } from "../ir/stdlib/generics.js";
import type {
  AggregateIR,
  ApiIR,
  BoundedContextIR,
  DeclaredSystemIR,
  DeployableIR,
  ExprIR,
  FindIR,
  OperationIR,
  Platform,
  ProjectionIR,
  SubdomainIR,
  TestE2EIR,
  TestPrincipalIR,
  TestStmtIR,
  TypeIR,
  WorkflowIR,
} from "../ir/types/loom-ir.js";
import { canonicalCreate, canonicalDestroy } from "../ir/util/canonical-lifecycle.js";
import { readE2eCallOptions } from "../ir/util/e2e-call-options.js";
import {
  E2E_WORKFLOW_VERBS,
  findWorkflowBySlug,
  workflowRouteSlug,
  workflowSlugHints,
} from "../ir/util/e2e-workflow-accessor.js";
import { isRequestRecordType, requestRecordFor } from "../ir/util/handler-contracts.js";
import {
  apisServedBy,
  type RoutedHandlerTarget,
  type RouteReplyPlan,
  resolveRoutedHandler,
  routedHandlerCallHints,
  routedPagedRun,
  routedParamSource,
  routedWireName,
  routeFormBody,
  routeReplyPlan,
} from "../ir/util/routed-handler.js";
import { deployableView } from "../ir/util/tenancy-view.js";
import { walkExprDeep } from "../ir/util/walk.js";
import {
  commandCreateResult,
  emitsCommandRoute,
  workflowRunPath,
} from "../ir/util/workflow-command-route.js";
import { emitsInstanceRoutes } from "../ir/util/workflow-instances.js";
import { platformFor } from "../platform/registry.js";
import { API_BASE_PATH } from "../util/api-base.js";
import { intrinsicKey } from "../util/intrinsics.js";
import { escapeTsIdent, lowerFirst, plural, snake } from "../util/naming.js";
import { ACCESS_REASON_HEADER, CURRENT_TENANT_HEADER } from "../util/principal.js";
import { RUNTIME_ENV, RUNTIME_HEADERS } from "../util/runtime-wire-names.js";
import { routeSegmentFor } from "../util/storage-names.js";
import { DURATION_UNIT_MS } from "../util/temporal.js";
import {
  TEST_CLOCK_PATH,
  TEST_FAIL_SEND_PATH,
  TEST_RESET_ENV,
  TEST_RESET_HEADER,
  TEST_RESET_PATH,
  TEST_RESET_TOKEN_ENV,
  TEST_SETTLE_PATH,
} from "../util/test-reset.js";
import { arrowBody, renderExpectStmt } from "./expect-stmt.js";

// ---------------------------------------------------------------------------
// E2E test renderer.
//
// Lowers a system's `test e2e "..." against <deployable> { … }` blocks to a
// single vitest file at `<system>/e2e/<systemName>.e2e.test.ts`.
//
// Inside an e2e body, the magic identifier `api` resolves to the target
// deployable's HTTP surface.  Member-access chains describe the call
// shape:
//
//   api.orders.create({...})         → POST   /orders         + JSON body
//   api.orders.getById(id)           → GET    /orders/{id}
//   api.orders.destroy(id)           → DELETE /orders/{id}     (canonical destroy)
//   api.orders.all(query?)           → GET    /orders          (the auto-findAll,
//                                              at the bare collection ROOT)
//   api.orders.<operationName>(id, body?)
//                                    → POST   /orders/{id}/<op_snake>
//   api.orders.<findName>(args)      → GET    /orders/<find_snake>?...
//
// `destroy` and `all` route to the shapes `deriveAggregateOperations`
// (`src/ir/util/api-surface.ts`) says the backends MOUNT, not to the shapes the
// generic operation/find arms would otherwise produce.  Both were reachable-
// looking and unmounted before: `destroy` was rejected outright as an unknown
// method (the canonical destroy is not in `agg.operations`), and `all` rendered
// `GET /orders/all`, a path no backend registers — so the delete and list
// routes of every generated system were untestable from the DSL.  The two
// arms below are the exact inverse of the two special cases in the derivation
// (`if (canonicalDestroy(agg)) … DELETE /{id}` and `if (find.name === "all") …
// at the bare base`), which is why they are written against the SAME
// predicates rather than against the method name alone.
//
// A folded `projection`'s read surface (projection.md) is reachable too, so an
// e2e body can assert the read model an operation's events fold into:
//
//   api.orderBoard.byKey(key)        → GET  /projections/<proj_snake>/{key}
//   api.orderBoard.list()            → GET  /projections/<proj_snake>
//
// …and so is a WORKFLOW's, which is the orchestration tier the DSL could not
// reach at all before M-T5.36 (finding F5) — three verbs onto the three routes
// every backend already mounts:
//
//   api.scheduleVisit.run({…})       → POST /workflows/<wf_snake>
//   api.scheduleVisit.instances()    → GET  /workflows/<wf_snake>/instances
//   api.scheduleVisit.instance(key)  → GET  /workflows/<wf_snake>/instances/{key}
//
// `.instance(key)` takes the CORRELATION key, and like every other accessor a
// `let`-bound argument gets `.id` appended.
//
// Finally, an explicit `route <METHOD> <PATH> -> <Context>.<Handler>` binding in
// an api the deployable `serves:` is reachable through the SAME two-level
// shape, with the CONTEXT in the slug position and the HANDLER in the method
// position — the exact spelling the route arrow already uses:
//
//   route POST "/echo/{text}" -> Sales.Echo
//   api.sales.echo("hi")             → POST /echo/hi
//
// Arguments are positional in DECLARED param order; a param whose name is a
// `{token}` in the path substitutes into the URL, and the rest ride the JSON
// body (or, on the paged-run shape, the query string) — the same split every
// backend's explicit-route emitter performs.  The lookup itself lives in
// `src/ir/util/routed-handler.ts` so the two IR-validate checks that gate this
// call and the renderer that emits it cannot drift apart.  Routed handlers are
// resolved LAST, after aggregates, projections and workflows, so no call that
// resolves today changes meaning.
//
// Each call awaits, parses JSON, and returns the response.  An `expect`
// statement maps directly to vitest `expect(<expr>).toBe(true)`.
// ---------------------------------------------------------------------------

interface RenderCtx {
  sys: DeclaredSystemIR;
  deployable: DeployableIR;
  contexts: BoundedContextIR[];
  /** The apis this deployable `serves:` — the only place an explicit
   *  `route … -> <Ctx>.<Handler>` binding can come from. */
  apis: ApiIR[];
  /** Locals introduced by `let`. */
  locals: Set<string>;
  /** `let`s bound to a VALUE, not a `{ id, … }` record — today the result of
   *  `api.<wf>.run(…)` on a workflow whose create declares one
   *  (`create(…): Account id`).  Such a local already IS the id, so
   *  `renderIdArg` passes it through instead of appending `.id`. */
  valueLocals: Set<string>;
  /** `let`s bound to an aggregate's record (`api.<aggs>.create(…)` /
   *  `.getById(…)`).  Such a local names its row where a request body declares
   *  an `X id` field (`withRecordIds`). */
  recordLocals: Set<string>;
  /** `let` names that are actually referenced later in the test body.
   *  A `let` whose binding is unused emits as a bare expression so the
   *  generated test doesn't carry a dead `const` (Biome's noUnusedVariables). */
  usedLetNames: Set<string>;
  /**
   * URL path prefix for API calls.  Phoenix routes everything under
   * `scope "/api"`, so aggregate / workflow calls must be
   * prefixed with "/api".  Hono and dotnet serve at the root ("").
   */
  apiBasePath: string;
  /** Some block of the suite declares an `as { … }` principal, so every
   *  block sets the `__principal` slot (its own, or null). */
  principals?: boolean;
  /** Some block of the suite has an `in { tenant }` line, so every block resets
   *  the `__orgHeaders` slot. */
  tenantContexts?: boolean;
  /** Some block of the suite has an `advance` line, so every block starts with
   *  the clocks put back on the wall clock. */
  moves?: boolean;
  /** Some block of the suite settles or fails a send, so every block starts
   *  with no send failing and no earlier parked listener to report. */
  delivers?: boolean;
}

const actsOnDelivery = (statements: readonly TestStmtIR[]): boolean =>
  settlesDelivery(statements) || failsSends(statements);

/** The backends that serve the test hooks: the live ones (a frozen backend
 *  refuses the statements that need them). */
function carriesTestHooks(d: DeployableIR): boolean {
  return (
    isBackendPlatform(d.platform) && platformFor(d.platform as Platform).facts.frozen === false
  );
}

/**
 * Returns the URL prefix that the deployable's API is mounted under.
 * Every backend now mounts its domain routes under the shared
 * `API_BASE_PATH` (`/api`); infra endpoints stay at the root.
 */
function apiBasePath(_platform: string): string {
  return API_BASE_PATH;
}

/** The bundled dev IdP's password-grant endpoint, as the host-side suite
 *  reaches it.  Present only when the compose stack bundles a realm AND some
 *  backend requires auth; the suite then mints its own bearer token. */
export interface DevIdpTokenSource {
  tokenUrl: string;
  clientId: string;
  /** The realm's users, when the suite may sign in as them for an
   *  `as { … }` principal. */
  users?: DevIdpUser[];
}

export interface DevIdpUser {
  username: string;
  password: string;
  claims: Record<string, string[]>;
}

/** The environment variable that points the e2e suite at a deployable. */
export function e2eBaseEnvVar(deployableSlug: string): string {
  return `E2E_${deployableSlug.toUpperCase()}_BASE`;
}

export function renderE2EFile(
  sys: DeclaredSystemIR,
  modulesByName: Map<string, SubdomainIR>,
  devIdp?: DevIdpTokenSource,
): string | null {
  // UI tests go to a separate Playwright spec via the
  // ui-e2e-render path; the vitest api file only carries api tests.
  const apiTests = sys.e2eTests.filter((t) => t.kind === "api");
  if (apiTests.length === 0) return null;
  // A suite with no `as { … }` principal anywhere keeps the env-only header
  // path byte-for-byte.
  const principals = apiTests.some(
    (t) => t.principal || t.statements.some((s) => s.kind === "principal"),
  );
  const tenantContexts = apiTests.some((t) => t.statements.some((s) => s.kind === "org-context"));
  const moves = apiTests.some((t) => advancesTime(t.statements));
  const delivers = apiTests.some((t) => actsOnDelivery(t.statements));
  const lines: string[] = [];
  lines.push("// Auto-generated.  Do not edit by hand.");
  lines.push(`import { describe, it, expect } from "vitest";`);
  lines.push("");
  lines.push(`// Override per environment; defaults match the docker-compose ports.`);
  lines.push(`const ENDPOINTS: Record<string, string> = {`);
  for (const d of sys.deployables) {
    const slug = serviceSlug(d.name);
    lines.push(`  ${slug}: process.env.${e2eBaseEnvVar(slug)} ?? "http://localhost:${d.port}",`);
  }
  lines.push(`};`);
  lines.push("");
  // The tests render FIRST so the wire helpers can be emitted on demand: a
  // suite that uses no ordering / arithmetic / property-style collection op
  // should not carry a dead `__cmpKey`, which `test:biome-gen` would flag as an
  // unused symbol in emitted code.  Same "the feature off pays nothing" rule
  // the audit / provenance emission gates follow.
  const testLines: string[] = [];
  testLines.push(`describe(${JSON.stringify(`${sys.name} e2e`)}, () => {`);
  for (const t of apiTests) {
    const declared = sys.deployables.find((x) => x.name === t.deployableName);
    if (!declared) continue;
    // Multi-backend replay: each `test e2e "..." against <deployable>`
    // block runs against every BACKEND deployable in the system whose
    // `moduleNames` covers every aggregate the test body references
    // — not just the named one.  Catches behavioral divergences
    // (response shape, validation order, error format) the OpenAPI
    // parity check can't see (Hono returning `{ id }` while .NET
    // returned a full DTO was the original retro case).
    //
    // The declared deployable is always included; if it isn't
    // compatible with its own test body (referenced aggregates not
    // in its modules), `findAggregateBySlug` would already throw at
    // render time.  Frontend deployables are always excluded —
    // there's no API to call.
    const referenced = collectReferencedAggregateSlugs(t.statements);
    // Another tenancy's backend has neither the tenants nor the claims the block
    // names, so a block about shared data stays in its target's tenancy too.
    const tenancy = deployableView(sys, declared).tenancy?.registryName;
    const peers = sys.deployables.filter(
      (d) => deployableView(sys, d).tenancy?.registryName === tenancy,
    );
    const replay = compatibleBackends(referenced, peers, modulesByName, declared);
    // A block that uses a test hook replays only where the hooks are served.
    const hooked = advancesTime(t.statements) || actsOnDelivery(t.statements);
    const compatible = hooked ? replay.filter(carriesTestHooks) : replay;
    for (const d of compatible) {
      const contexts = collectContextsFor(d, modulesByName);
      const ctx: RenderCtx = {
        sys,
        deployable: d,
        contexts,
        apis: apisServedBy(d, sys.apis),
        locals: new Set(),
        valueLocals: new Set(),
        recordLocals: new Set(),
        usedLetNames: collectUsedLetNames(t.statements),
        apiBasePath: apiBasePath(d.platform),
        principals,
        tenantContexts,
        moves,
        delivers,
      };
      // Suffix the test name with the backend it ran against so
      // failures in a multi-backend run point to the diverging
      // backend by name (`my test against dotnetApi`).  Single-
      // backend systems still gain the suffix — small fixture
      // churn but consistent semantics.
      testLines.push(
        ...renderTest(t, ctx, ` against ${serviceSlug(d.name)}`, !!devIdp).map((l) => `  ${l}`),
      );
      testLines.push("");
    }
  }
  testLines.push(`});`);

  const body = testLines.join("\n");
  for (const h of E2E_WIRE_HELPERS) {
    if (!body.includes(`${h.name}(`)) continue;
    // An on-demand helper takes the tenant path prefix as the static ones do.
    lines.push(tenantContexts ? throughOrgFetch(h.src) : h.src);
    lines.push("");
  }
  // Under sign-in, a principal some dev-realm user carries signs in as them.
  const signIns =
    principals && sys.auth && devIdp?.users ? principalSignIns(apiTests, devIdp.users) : undefined;
  if (devIdp) {
    lines.push(
      signIns ? renderDevIdpBearerWithSignIns(devIdp, signIns) : renderDevIdpBearer(devIdp),
    );
    lines.push("");
  }
  let helpers = devIdp
    ? E2E_HELPERS.replace(BEARER_FROM_ENV, BEARER_FROM_ENV_OR_DEV_IDP)
    : E2E_HELPERS;
  if (principals) {
    if (sys.auth) {
      // Sign-in: the principal is a minted token, never the dev-stub header.
      const env = devIdp
        ? "process.env.E2E_BEARER_TOKEN || __devIdpBearer"
        : "process.env.E2E_BEARER_TOKEN";
      helpers = helpers.replace(
        devIdp ? BEARER_FROM_ENV_OR_DEV_IDP : BEARER_FROM_ENV,
        `const token = __principal !== null ? __principalToken(__principal) : ${env};`,
      );
      lines.push(PRINCIPAL_SLOT);
      lines.push("");
      lines.push(signIns ? PRINCIPAL_TOKEN_DEV_IDP : PRINCIPAL_TOKEN);
    } else {
      helpers = helpers.replace(DEV_CLAIMS_FROM_ENV, DEV_CLAIMS_FROM_PRINCIPAL);
      lines.push(PRINCIPAL_SLOT);
    }
    lines.push("");
  }
  if (tenantContexts) {
    helpers = helpers.replace(AUTH_HEADERS_RETURN, ORG_HEADERS_RETURN);
    helpers = throughOrgFetch(helpers);
    lines.push(ORG_SLOT);
    lines.push("");
  }
  lines.push(helpers.trim());
  lines.push("");
  for (const src of requestHelpersFor(body)) {
    lines.push(tenantContexts ? throughOrgFetch(src) : src);
    lines.push("");
  }
  if (moves || delivers) {
    const hooked = sys.deployables.filter(carriesTestHooks).map((d) => serviceSlug(d.name));
    lines.push(hookHelper(hooked));
    lines.push("");
    if (moves) {
      lines.push(clockHelpers());
      lines.push("");
    }
    if (delivers) {
      lines.push(deliveryHelpers(apiTests.some((t) => failsSends(t.statements))));
      lines.push("");
    }
  }
  lines.push(body);
  return lines.join("\n") + "\n";
}

/** Route a helper's requests through `__orgFetch`, which prefixes the tenant a
 *  `tenant: path` deployable reads off the URL. */
function throughOrgFetch(src: string): string {
  return src.replaceAll("await fetch(url", "await __orgFetch(url");
}

/** The request helpers `body` calls, plus the ones those call. */
function requestHelpersFor(body: string): string[] {
  const picked: string[] = [];
  let callers = body;
  for (const h of [...E2E_REQUEST_HELPERS].reverse()) {
    if (!callers.includes(`${h.name}(`)) continue;
    picked.unshift(h.src);
    callers += h.src;
  }
  return picked;
}

function collectContextsFor(
  d: DeployableIR,
  modulesByName: Map<string, SubdomainIR>,
): BoundedContextIR[] {
  const want = new Set(d.contextNames);
  const out: BoundedContextIR[] = [];
  for (const m of modulesByName.values()) {
    for (const c of m.contexts) if (want.has(c.name)) out.push(c);
  }
  return out;
}

function renderTest(t: TestE2EIR, ctx: RenderCtx, nameSuffix = "", mintsBearer = false): string[] {
  const out: string[] = [];
  out.push(`it(${JSON.stringify(t.name + nameSuffix)}, async () => {`);
  out.push(`  const base = ENDPOINTS.${serviceSlug(ctx.deployable.name)};`);
  // Inside the `it()` for the same reason as the reset below: the harnesses
  // that evaluate this file shim only `describe`/`it`/`expect`, so a
  // `beforeAll` would not run there.  The first call mints; the rest return.
  if (mintsBearer) out.push(`  await __ensureBearer();`);
  // Emitted in EVERY test body, though by default it only fires for the first
  // one: `__resetState` owns the per-file / per-test choice (see its note), so
  // the mode is one runtime switch rather than two emission shapes.
  //
  // Inside the `it()` rather than as a `beforeEach` because each test knows its
  // own `base` — one block replays against every compatible backend, each with
  // its own database — and because this leaves the describe/it structure, and
  // therefore the test NAMES that `verifies` joins on, completely untouched.
  //
  // Cost when it does fire: one loopback round trip and one
  // `TRUNCATE ... CASCADE`, measured over 200 sequential calls against a local
  // Postgres at median 6.0 ms (min 4.7, p95 7.2).
  //
  // Emitted INSIDE the `it()` body rather than as a `beforeEach`: each test
  // knows its own `base` (one block replays against every compatible backend,
  // each with its own database), and this leaves the describe/it structure —
  // and therefore the test NAMES that `verifies` joins on — untouched.
  // The block's principal: the claims its `as { … }` clause overrides on the
  // dev-stub identity, sent as the `x-dev-claims` header of every request
  // below (null ⇒ the env principal).  Set before the reset so a body line's
  // switch never leaks into the next block.
  if (ctx.principals) out.push(`  __principal = ${renderPrincipalClaims(t.principal)};`);
  if (ctx.tenantContexts) out.push(`  __orgHeaders = {};`, `  __orgPath = "";`);
  out.push(`  await __resetState(base);`);
  if (ctx.moves) out.push(`  await __resetClocks();`);
  if (ctx.delivers) out.push(`  await __resetDelivery();`);
  for (const s of t.statements) {
    const rendered = renderE2EStmt(s, ctx);
    if (rendered) out.push(...rendered.split("\n").map((l) => `  ${l}`));
  }
  // Hand the env principal back: whatever runs after the suite in the same
  // module (a runner's authz ladder) authenticates through `__authHeaders`.
  if (ctx.principals) out.push(`  __principal = null;`);
  if (ctx.tenantContexts) out.push(`  __orgHeaders = {};`, `  __orgPath = "";`);
  out.push(`});`);
  return out;
}

/** Walk every ExprIR reachable from a test statement, collecting
 *  the aggregate slugs invoked through the magic `api.<slug>.<method>(...)`
 *  shape.  Drives the multi-backend replay in `renderE2EFile` — a
 *  deployable is compatible with this test only if every collected
 *  slug's owning module is in `deployable.contextNames`. */
function collectReferencedAggregateSlugs(statements: readonly TestStmtIR[]): Set<string> {
  return new Set(collectApiCallShapes(statements).map((c) => c.aggregateSlug));
}

/** Every `api.<slug>.<method>(...)` call an e2e test body makes, in visit
 *  order.  The renderer needs only the slugs (above); the CALLER CENSUS
 *  (`test/ir/api-caller-census.test.ts`) needs the whole shape, and must see
 *  exactly the calls this renderer sees — a second copy of the match would let
 *  the census credit a caller the emitter never emits. */
export function collectApiCallShapes(statements: readonly TestStmtIR[]): ApiCallShape[] {
  const calls: ApiCallShape[] = [];
  // Rides `walkExprDeep` rather than enumerating kinds by hand.  The hand-rolled
  // version listed ten kinds and stopped at anything else, so an api call nested
  // inside an unlisted kind was invisible HERE — and this collector is what the
  // CALLER CENSUS reads, so the census could not see it either.  The shared
  // walker is exhaustively `never`-checked, which is the whole point of the
  // convention (CLAUDE.md → "No hand-rolled IR walks").  Pre-order, so the
  // documented visit order is unchanged.
  const visit = (e: ExprIR): void => {
    walkExprDeep(e, (n) => {
      const call = matchApiCall(n);
      if (call) calls.push(call);
    });
  };
  for (const s of statements) {
    if (s.kind === "expect" || s.kind === "expect-throws") visit(s.expr);
    else if (s.kind === "let") visit(s.expr);
    else if (s.kind === "expression") visit(s.expr);
    else if (s.kind === "call") for (const a of s.args) visit(a);
  }
  return calls;
}

/** A backend platform serves a queryable HTTP API.  Consults the
 *  platform registry's `isFrontend` flag (mirrors the enrichment
 *  check in `src/ir/enrich/enrichments.ts`) so new frontend
 *  platforms (`svelte`) are excluded without an edit here.  Unknown
 *  platforms count as backends — the validator already errored. */
function isBackendPlatform(platform: string): boolean {
  try {
    return !platformFor(platform as Platform).isFrontend;
  } catch {
    return true;
  }
}

/** Resolve `<slug>` (snake_plural of an aggregate name) to the
 *  bounded-context name that owns the aggregate.  Returns undefined
 *  if no context declares an aggregate whose plural-snake name
 *  matches the slug. */
/** Does `slug` name this aggregate in an e2e body?
 *
 *  ONE definition, because there used to be two and they disagreed.
 *  `findAggregateBySlug` accepted three spellings; `findContextForSlug`
 *  accepted only `snake(plural(name))`.  For a single-word aggregate those
 *  coincide (`Bar` → `bars` either way), so the divergence was invisible —
 *  until a MULTI-WORD name, where `lowerFirst(plural())` is `workOrders` and
 *  `snake(plural())` is `work_orders`.  `findContextForSlug` then returned
 *  undefined, `requiredContexts` stayed empty, the cover-check in
 *  `compatibleBackends` passed VACUOUSLY for every backend, and the test was
 *  replayed against a deployable that does not host the aggregate — where
 *  `findAggregateBySlug` threw a raw Node stack trace out of `ddd generate`
 *  on a model that had just validated `0 error(s), 0 warning(s)` (F-012). */
function slugNamesAggregate(slug: string, aggName: string): boolean {
  return (
    lowerFirst(aggName) === slug ||
    routeSegmentFor(aggName) === slug ||
    lowerFirst(plural(aggName)) === slug
  );
}

function findContextForSlug(
  slug: string,
  modulesByName: Map<string, SubdomainIR>,
): string | undefined {
  for (const m of modulesByName.values()) {
    for (const c of m.contexts) {
      for (const a of c.aggregates) {
        if (slugNamesAggregate(slug, a.name)) return c.name;
      }
      // A folded projection's read verbs (`byKey`/`list`) reference it by its
      // own slug (`lowerFirst`/`snake` of the name), so a projection-only e2e
      // body still resolves to its owning context for backend compatibility.
      for (const p of c.projections) {
        if (lowerFirst(p.name) === slug || snake(p.name) === slug) return c.name;
      }
      // …and a workflow's three verbs reference it by the same pair of
      // spellings.  Without this arm a body that only drove workflows required
      // NO context, so the replay offered it to every backend in the system —
      // including ones that host none of the contexts the workflow lives in,
      // whose `/api/workflows/<slug>` is a 404.
      for (const w of c.workflows) {
        if (lowerFirst(w.name) === slug || snake(w.name) === slug) return c.name;
      }
    }
  }
  // An explicit `route … -> <Ctx>.<Handler>` call puts the BOUNDED CONTEXT in
  // the slug position (`api.sales.echo(…)`), so a routed-handler-only body
  // still resolves to a context and the multi-backend replay covers every
  // backend that serves it.  Checked last: an aggregate / projection /
  // workflow slug that happens to equal a context name keeps its existing
  // answer.
  for (const m of modulesByName.values()) {
    for (const c of m.contexts) {
      if (lowerFirst(c.name) === slug || snake(c.name) === slug) return c.name;
    }
  }
  return undefined;
}

/** Select every backend deployable whose `contextNames` covers each
 *  referenced aggregate's owning context.  The `declared` deployable
 *  (the one named in `against <name>`) is always included even when
 *  `referenced` is empty — that case is a test that does no api
 *  calls, only `expect`s, and should still run somewhere.  Output is
 *  deduplicated and stably ordered by `sys.deployables` declaration
 *  order so the emitted file is reproducible. */
function compatibleBackends(
  referenced: Set<string>,
  deployables: readonly DeployableIR[],
  modulesByName: Map<string, SubdomainIR>,
  declared: DeployableIR,
): DeployableIR[] {
  const requiredContexts = new Set<string>();
  for (const slug of referenced) {
    const ctx = findContextForSlug(slug, modulesByName);
    if (ctx) requiredContexts.add(ctx);
    // No context owns the slug → the existing `findAggregateBySlug`
    // check at render time produces a precise error.  Skip here so
    // the declared deployable still runs and surfaces it.
  }
  const out: DeployableIR[] = [];
  for (const d of deployables) {
    if (!isBackendPlatform(d.platform)) continue;
    const covers = [...requiredContexts].every((c) => d.contextNames.includes(c));
    if (covers) out.push(d);
  }
  // Always include the declared deployable, even if it didn't pass
  // the cover-check (consistent with the existing single-backend
  // behaviour where render errors there are surfaced precisely).
  if (!out.some((d) => d.name === declared.name)) out.push(declared);
  return out;
}

/** Walk every ExprIR reachable from a test statement, collecting `ref`
 *  names. The set is later consulted to decide whether a `let` binding
 *  is dead. (A let's own RHS contributes its refs; the binding name is
 *  not a ref, so unused lets fall out naturally.) */
function collectUsedLetNames(statements: readonly TestStmtIR[]): Set<string> {
  const used = new Set<string>();
  // Same migration, and this one had a LIVE defect: the hand-rolled walk did not
  // reach a `ref` nested inside an unlisted kind, so a `let` whose only use was
  // (say) `decimal(x.field)` was judged DEAD — the `const … =` binding was
  // dropped while the reference survived, and the emitted test died with
  // `ReferenceError: x is not defined` at runtime.  Found by wave-3 row 3.3's
  // drain of `projection-agg-filters`.
  const visit = (e: ExprIR): void => {
    walkExprDeep(e, (n) => {
      if (n.kind === "ref") used.add(n.name);
    });
  };
  for (const s of statements) {
    if (s.kind === "expect" || s.kind === "expect-throws") visit(s.expr);
    else if (s.kind === "let") visit(s.expr);
    else if (s.kind === "expression") visit(s.expr);
    else if (s.kind === "call") for (const a of s.args) visit(a);
    // `in { tenant: x }` reads an earlier `let x`.
    else if (s.kind === "org-context" && s.org !== undefined) used.add(s.org);
  }
  return used;
}

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

function renderE2EStmt(s: TestStmtIR, ctx: RenderCtx): string {
  if (s.kind === "expect") {
    const cached = renderCachedExpect(s.expr, ctx);
    if (cached) return cached;
    return renderExpectStmt(s.expr, (e) => renderE2EExpr(e, ctx));
  }
  if (s.kind === "expect-throws") {
    // `expect(call).toThrow(N)` — the optional integer status (carried on the
    // IR from the lowering) pins the HTTP status the rejection must carry.
    // The `__post`/`__get` helpers throw `Error("… → <status> <text>: …")`, so
    // a `/→ N\b/` regex matcher pins the status without coupling to the
    // backend-specific status text or body.  This is the behavioral
    // complement to the static OpenAPI `errorResponseDiffs` parity gate:
    // because the block replays against every backend serving the module, it
    // asserts they all reject with the *same* status.
    const matcher = s.status != null ? `/→ ${s.status}\\b/` : "";
    return `await expect(async () => { ${renderE2EExpr(s.expr, ctx)}; }).rejects.toThrow(${matcher});`;
  }
  if (s.kind === "let") {
    ctx.locals.add(s.name);
    if (isWorkflowResultCall(s.expr, ctx)) ctx.valueLocals.add(s.name);
    if (isAggregateRecordCall(s.expr, ctx)) ctx.recordLocals.add(s.name);
    // Drop the `const <name> =` binding when nothing in the test body
    // references it — `Sales.Order.create({...})` as a bare seed line
    // shouldn't leave a dead local in the emitted test.
    if (!ctx.usedLetNames.has(s.name)) {
      return `${renderE2EExpr(s.expr, ctx)};`;
    }
    return `const ${escapeTsIdent(s.name)} = ${renderE2EExpr(s.expr, ctx)};`;
  }
  if (s.kind === "expression") {
    return `${renderE2EExpr(s.expr, ctx)};`;
  }
  if (s.kind === "call") {
    return `${renderE2EExpr({ kind: "call", callKind: "free", name: s.name, args: s.args }, ctx)};`;
  }
  if (s.kind === "org-context") {
    // A body `in { tenant, reason }` line: the requests after it name this tenant the
    // way the deployable's `tenant:` source says.
    const source = tenantSourceOf(deployableView(ctx.sys, ctx.deployable), ctx.deployable);
    // The tenant is a value an earlier `let` bound (a tenant the test founded, or its
    // id) — else the id of the seeded row the label names.
    const id =
      s.org === undefined
        ? undefined
        : ctx.locals.has(s.org)
          ? `String(${escapeTsIdent(s.org)}.id ?? ${escapeTsIdent(s.org)})`
          : JSON.stringify(seededOrgId(deployableView(ctx.sys, ctx.deployable), s.org));
    const headers: string[] = [];
    // A path source takes the tenant from the URL: the shadowed `fetch` prefixes it.
    if (id !== undefined && source?.kind !== "path") {
      const name =
        source && source.kind === "header" ? source.name.toLowerCase() : CURRENT_TENANT_HEADER;
      headers.push(`${JSON.stringify(name)}: ${id}`);
    }
    if (s.reason !== undefined)
      headers.push(`${JSON.stringify(ACCESS_REASON_HEADER)}: ${JSON.stringify(s.reason)}`);
    const set = `__orgHeaders = { ${headers.join(", ")} };`;
    return source?.kind === "path" && id !== undefined
      ? `__orgPath = ${id};\n${set}`
      : `__orgPath = "";\n${set}`;
  }
  if (s.kind === "advance") return `await __advance(${s.ms}); // advance ${s.text}`;
  if (s.kind === "settle") return "await __settled();";
  if (s.kind === "expect-park") return "expect((await __settle()).length).toBeGreaterThan(0);";
  if (s.kind === "fail-send") {
    return `await __failSend(${JSON.stringify(failedRecords(ctx.sys, s))});`;
  }
  if (s.kind === "principal") {
    // A body `as { … }` line: the requests after it carry these claims.
    // A new principal starts in its home tenant: the operating context resets.
    const reset = ctx.tenantContexts ? `\n__orgHeaders = {};\n__orgPath = "";` : "";
    return `__principal = ${renderPrincipalClaims(s.principal)};${reset}`;
  }
  // A test statement we can't lower must fail generation loudly: silently
  // emitting a comment would drop the assertion and ship a green-but-empty
  // test.  Only expect / expect-throws / let / expression / call are valid in
  // an e2e api test body.
  throw new Error(
    `e2e: unsupported statement '${s.kind}' in an api test body — ` +
      `only expect, expect-throws, let, expression, and call are supported.`,
  );
}

/** `expect(api.<aggs>.getById(id)).toBeCached()` — re-issue the by-id read
 *  and assert its cache status (`hit`; `.not.` — `miss`).  The subject shape is
 *  `loom.cached-subject-invalid`'s guarantee. */
function renderCachedExpect(expr: ExprIR, ctx: RenderCtx): string | null {
  if (expr.kind !== "method-call" || !expr.isIntrinsicMatcher || expr.member !== "toBeCached") {
    return null;
  }
  let receiver = expr.receiver;
  let negate = false;
  if (receiver.kind === "member" && receiver.member === "not") {
    negate = true;
    receiver = receiver.receiver;
  }
  const subject = receiver.kind === "paren" ? receiver.inner : receiver;
  const read = renderE2EExpr(subject, ctx);
  const head = "await __get(";
  if (!read.startsWith(head)) {
    throw new Error(`e2e: toBeCached() needs a by-id api read; got ${read}`);
  }
  return `expect(await __cacheStatus(${read.slice(head.length)}).toBe(${JSON.stringify(negate ? "miss" : "hit")});`;
}

// ---------------------------------------------------------------------------
// Expressions — most are inert, but any method-call rooted at `api`
// becomes a typed fetch + await + JSON parse expression.
// ---------------------------------------------------------------------------

const TEMPORAL_RENDERERS = jsIntrinsicRenderers(FRONTEND_DECIMAL);

/** The renderer of a `date` / `datetime` intrinsic.  A test body holds both as
 *  their wire strings, which is what the shared JavaScript table reads.  Only
 *  these two receivers: a test body's placeholder type is never temporal. */
function temporalIntrinsic(
  e: Extract<ExprIR, { kind: "method-call" }>,
): ((recv: string, args: string[]) => string) | undefined {
  const t = e.receiverType.kind === "optional" ? e.receiverType.inner : e.receiverType;
  if (t.kind !== "primitive" || (t.name !== "date" && t.name !== "datetime")) return undefined;
  return TEMPORAL_RENDERERS[intrinsicKey(t.name, e.member)];
}

function renderE2EExpr(e: ExprIR, ctx: RenderCtx): string {
  const apiCall = matchApiCall(e);
  if (apiCall) return renderApiCall(apiCall, ctx);

  switch (e.kind) {
    case "literal":
      return renderLiteral(e.lit, e.value, ctx.moves);
    case "ref":
      // Escaped exactly like the `let` binding (and lambda param) it names —
      // `let class = …` binds `class_`, so every reference must read `class_`.
      return escapeTsIdent(e.name);
    case "this":
      return "this";
    case "id":
      return "this._id";
    case "paren":
      return `(${renderE2EExpr(e.inner, ctx)})`;
    case "unary":
      return `${e.op}${groupedOperand(e, (x) => renderE2EExpr(x, ctx))}`;
    case "binary": {
      const op = e.op === "==" ? "===" : e.op === "!=" ? "!==" : e.op;
      const [l, r] = groupedOperands(e, (x) => renderE2EExpr(x, ctx));
      const shifted = renderInstantShift(e, l, r);
      if (shifted) return shifted;
      return `${l} ${op} ${r}`;
    }
    case "ternary":
      return `${renderE2EExpr(e.cond, ctx)} ? ${renderE2EExpr(e.then, ctx)} : ${renderE2EExpr(e.otherwise, ctx)}`;
    case "coalesce":
      return `${nullishOperand(renderE2EExpr(e.left, ctx))} ?? ${nullishOperand(renderE2EExpr(e.fallback, ctx))}`;
    case "lambda":
      // Lambda body is now optional (block-body lambdas were
      // added for page event handlers).  E2E tests don't currently
      // emit block-body lambdas — only the existing single-expression
      // form — so assert and render.  If a future change introduces a
      // block lambda in test bodies, this branch needs the `block`
      // alternative.
      if (e.body) return `(${escapeTsIdent(e.param)}) => ${arrowBody(renderE2EExpr(e.body, ctx))}`;
      return `(${escapeTsIdent(e.param)}) => { /* block-body lambdas not supported in e2e tests */ }`;
    case "member": {
      const recv = parenAwaited(renderE2EExpr(e.receiver, ctx));
      // Property-style collection ops (`lines.count`, `lines.distinct`) lower to
      // a MEMBER node, which carries no `isCollectionOp` marker — and inside a
      // test body every expression is placeholder-typed, so `receiverType` is
      // no help either.  `x.count` is therefore ambiguous between the op and a
      // field named `count`, and only the runtime value can tell them apart:
      // hence the `__count` / `__distinct` helpers rather than a guess here.
      if (e.member === "count") return `__count(${recv})`;
      if (e.member === "distinct") return `__distinct(${recv})`;
      return `${recv}.${e.member}`;
    }
    case "method-call": {
      const recv = parenAwaited(renderE2EExpr(e.receiver, ctx));
      const args = e.args.map((a) => renderE2EExpr(a, ctx));
      const temporal = temporalIntrinsic(e);
      if (temporal) return temporal(`(${recv})`, args);
      if (e.isCollectionOp) {
        const op = E2E_COLLECTION_RENDERERS[e.member];
        // Guarded rather than asserted: `isCollectionOp` is set by lowering
        // against the same catalogue this table is pinned to, so a miss is a
        // catalogue/table drift the completeness test catches at build time.
        if (op) return op(`(${recv})`, args, e);
      }
      // `contains` on an UNTYPED receiver — the same ambiguity `count` /
      // `distinct` have above, one arm further along.  Inside an e2e body every
      // expression is placeholder-typed, so a `contains` over a wire STRING
      // (`string(row.day).contains("…T00:00:00")`) carries no `isCollectionOp`
      // marker and fell through to `.contains(…)`, which no JS value has: an
      // emitted TypeError, from valid `.ddd`.  Only the runtime value can tell a
      // string from an array, so the dispatch belongs in a helper.
      if (e.member === "contains" && args.length === 1) {
        return `__contains(${recv}, ${args[0]})`;
      }
      return `${recv}.${e.member}(${args.join(", ")})`;
    }
    case "call":
      return `${e.name}(${e.args.map((a) => renderE2EExpr(a, ctx)).join(", ")})`;
    case "new":
    case "object":
      return `{ ${e.fields.map((f) => `${f.name}: ${renderE2EExpr(f.value, ctx)}`).join(", ")} }`;
    case "convert": {
      // Same TS coercion idioms as the domain renderer
      // (`generator/typescript/render-expr.ts`'s renderTsConvert).
      // E2E test bodies that build payloads — `applyDiscount({ amount:
      // money("50.00") })` etc. — get the same per-(from, target)
      // emission so the request shape matches what the route's Zod
      // schema parses.
      const v = renderE2EExpr(e.value, ctx);
      // NOT the domain idioms for `money`.  An e2e body holds WIRE values: a
      // `money`-typed thing here is the JSON string the backend sent
      // ("40.00"), not a decimal.js `Decimal` — so `.toString()`/`.toNumber()`
      // are a TypeError on the value that actually arrives, and the coercion
      // has to go through the same `__num` the collection folds use.  (The
      // domain-idiom arms shipped because no fixture had ever converted a wire
      // money value; `projection-aggregation`'s aggregates were the first.)
      if (e.target === "string") {
        return `String(${v})`;
      }
      if (e.target === "int" || e.target === "long" || e.target === "decimal") {
        // Unconditionally through `__num`, NOT gated on `e.from`: the source of
        // a conversion in an e2e body is a WIRE value, and whether it arrives as
        // a JSON number or a JSON string is a per-backend serialization choice
        // (`money` is a string everywhere; a SQL `avg` reaches the wire as a
        // string on some drivers and a number on others).  Keying the coercion
        // off the DECLARED type therefore drops it exactly where it is needed —
        // a projection row's `revenue` member types as `money` only if the
        // member is typed at all, and `decimal(totals.revenue)` then rendered
        // bare and compared a string to a number.  `__num` is the identity on
        // numbers, so the unconditional form is safe on both.
        return `__num(${v})`;
      }
      if (e.target === "datetime") {
        // Wire timestamps are compared as INSTANTS — see `__instant`.
        return `__instant(${v})`;
      }
      if (e.target === "money") {
        // NOT `new Decimal(...)`: the emitted suite imports only vitest, so a
        // decimal.js reference is a ReferenceError at run time rather than a
        // wrong value.  Money crosses the wire as a JSON scalar, so a widening
        // conversion into it is the identity here — the comparison ops numify
        // through `__num`/`__cmpKey` where ordering or arithmetic needs it.
        return v;
      }
      return v;
    }
    case "duration": {
      // A5 temporal — same absolute-ms representation as the TS domain
      // renderer (every unit has a fixed millisecond width).
      const amt = renderE2EExpr(e.amount, ctx);
      return `((${amt}) * ${DURATION_UNIT_MS[e.unit]})`;
    }
    case "modelText":
      // `label(…)` / `plural(…)` — the English default text.
      return JSON.stringify(e.defaultText);
    case "i18nFormat":
      // Transparent i18n wrapper (M-T1.11) — render the wrapped operand.
      return renderE2EExpr(e.inner, ctx);
    case "match": {
      // Lower a match expression to a chained ternary.  E2E
      // test bodies are unlikely to use match in v0, but the IR can
      // carry it (e.g. a `derived` body referenced from a test
      // assertion via `read.label`).  Falling back to a chain keeps
      // the rendering total.
      const arms = [...e.arms].reverse();
      const tail = e.otherwise ? renderE2EExpr(e.otherwise, ctx) : "undefined";
      let out = tail;
      for (const arm of arms) {
        out = `(${renderE2EExpr(arm.cond, ctx)} ? ${renderE2EExpr(arm.value, ctx)} : ${out})`;
      }
      return out;
    }
    case "list":
      // List literals are walker-config sugar (Grid cols, etc.).  E2E
      // tests don't currently surface them, but keep the renderer total
      // with a TS array literal so unexpected uses still compile.
      return `[${e.elements.map((el) => renderE2EExpr(el, ctx)).join(", ")}]`;
    case "action-ref":
      // Named-action references are a UI-handler-arg form — never reached by
      // the e2e (api) renderer; keep the switch total with a placeholder.
      return `/* action:${e.actionName} */`;
    case "authz-filter":
      // Authorization/tenancy query-filter sentinel (M-T9.9) — a repository
      // filter node, never reached by the e2e (api) renderer; keep the switch
      // total with a placeholder.
      return `/* authz-filter:${e.filter.kind} */`;
    case "exists":
      // A query predicate (`loom.exists-outside-query` keeps it out of every
      // test body); keep the switch total.
      return `/* exists:${e.aggregate} */`;
    default: {
      // Wave 2 packet 2.3 — every `ExprIR` kind is already listed above;
      // this turns that into a compile-time guarantee.
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

/** Parenthesize a receiver that is an awaited api call before a `.member`
 *  rides on it.  `await` binds LOOSER than member access, so
 *  `api.orders.getById(o).placedAt` rendered `await __get(…).placedAt` —
 *  which reads `.placedAt` off the PROMISE (always `undefined`) and leaves the
 *  request in flight, so the assertion compares undefined and the late response
 *  lands after the test's database has closed.  An inline call as a receiver is
 *  ordinary `.ddd` (`expect(api.customers.getById(c).name).toBe(…)`), so the
 *  parens belong in the renderer, not in a rule against writing it. */
function parenAwaited(rendered: string): string {
  return rendered.startsWith("await ") ? `(${rendered})` : rendered;
}

/** `instant ± duration` over wire values, or null for any other operation.  A
 *  wire datetime is an ISO string, so `+` on it would concatenate.  Read off
 *  the duration side alone: an e2e body's other expressions are untyped. */
function renderInstantShift(
  e: Extract<ExprIR, { kind: "binary" }>,
  left: string,
  right: string,
): string | null {
  if (e.op !== "+" && e.op !== "-") return null;
  const isDuration = (x: ExprIR): boolean =>
    x.kind === "paren" ? isDuration(x.inner) : x.kind === "duration";
  const l = isDuration(e.left);
  const r = isDuration(e.right);
  if (l === r || (l && e.op === "-")) return null;
  const [instant, span] = l ? [right, left] : [left, right];
  return `new Date(Date.parse(${instant}) ${e.op} ${span}).toISOString()`;
}

function renderLiteral(lit: string, value: string, moves?: boolean): string {
  if (lit === "string") return JSON.stringify(value);
  // A suite that moves time reads the moved clock in its own expressions too.
  if (lit === "now") {
    return moves ? "new Date(__wallNow() + __clockMs).toISOString()" : "new Date().toISOString()";
  }
  if (lit === "null") return "null";
  // `money` crosses the wire as a STRING on every backend — the request schema
  // is `z.string()` (Hono `moneySchema`) / `decimal` / `BigDecimal`, and the
  // response field is `z.string()` too.  Rendering the literal bare emitted a
  // JSON NUMBER into the request body, which every backend rejects with 422:
  // `api.orders.create({ total: money("10.00") })` could not be written at all
  // until the first fixture tried (projection-aggregation).  Quoting also makes
  // the literal comparable to a read-back value (`expect(o.total).toBe(
  // money("10.00"))`), which is a string on the wire.  `decimal` stays bare —
  // it rides as a JSON number.
  if (lit === "money") return JSON.stringify(value);
  return value;
}

// ---------------------------------------------------------------------------
// Collection ops over WIRE values
//
// A `test e2e` body operates on parsed JSON — the response the backend actually
// returned — not on domain objects.  That is the whole difference between this
// table and the domain one (`TS_COLLECTION_RENDERERS`), and it is why the two
// cannot simply be shared:
//
//   - The domain represents `money` as a decimal.js `Decimal`, so its `sum`
//     folds with `.plus` from a `new Decimal(0)` seed and its `sortBy` compares
//     with `.lt`/`.gt`.  On the wire `money` is a fixed-scale STRING, and the
//     emitted suite imports nothing but vitest — a `Decimal` reference here is
//     a `ReferenceError`, not a wrong answer.
//   - Wire numbers may arrive as strings, so the ordering and arithmetic ops go
//     through `__cmpKey` / `__num` (see their definitions above).
//
// Everything else is a plain JS array operation and matches the domain table
// arm-for-arm.  `test/system/e2e-collection-ops.test.ts` pins that every
// catalogue op has an entry here, so adding an op to the catalogue forces a
// wire-vs-domain decision rather than silently falling through to a verbatim
// `.op()` call — which is what happened before: `trail.first()` emitted
// `trail.first()`, and arrays have no `.first`, so the assertion died with a
// TypeError at runtime instead of failing to compile.
// ---------------------------------------------------------------------------

type E2ECollectionRenderer = (
  recv: string,
  args: string[],
  e?: Extract<ExprIR, { kind: "method-call" }>,
) => string;

export const E2E_COLLECTION_RENDERERS: Record<string, E2ECollectionRenderer> = {
  count: (recv) => `${recv}.length`,
  // Wire numbers can be strings (money/decimal); fold through `__num`.
  sum: (recv, args) =>
    args.length === 1
      ? `${recv}.reduce((__acc, __x) => __acc + __num((${args[0]})(__x)), 0)`
      : `${recv}.reduce((__acc, __x) => __acc + __num(__x), 0)`,
  avg: (recv, args) =>
    args.length === 1
      ? `(${recv}.length ? ${recv}.reduce((__acc, __x) => __acc + __num((${args[0]})(__x)), 0) / ${recv}.length : null)`
      : `(${recv}.length ? ${recv}.reduce((__acc, __x) => __acc + __num(__x), 0) / ${recv}.length : null)`,
  all: (recv, args) => `${recv}.every(${args[0] ?? "() => true"})`,
  any: (recv, args) => `${recv}.some(${args[0] ?? "() => true"})`,
  // Value equality on the wire is plain `===`: a wire value is a JSON scalar,
  // so there is no decimal.js reference-identity trap for money to dodge here.
  contains: (recv, args) => `${recv}.includes(${args[0] ?? "undefined"})`,
  where: (recv, args) => `${recv}.filter(${args[0] ?? "() => true"})`,
  first: (recv) => `${recv}[0]`,
  firstOrNull: (recv) => `(${recv}[0] ?? null)`,
  map: (recv, args) => `${recv}.map(${args[0]})`,
  sortBy: (recv, args, e) => {
    const desc = e ? isDescendingSort(e) : false;
    const cmp = desc ? "kb < ka ? -1 : kb > ka ? 1 : 0" : "ka < kb ? -1 : ka > kb ? 1 : 0";
    return `[...${recv}].sort((__a, __b) => { const ka = __cmpKey((${args[0]})(__a)), kb = __cmpKey((${args[0]})(__b)); return ${cmp}; })`;
  },
  distinct: (recv) => `[...new Set(${recv})]`,
  take: (recv, args) => `${recv}.slice(0, ${args[0]})`,
  skip: (recv, args) => `${recv}.slice(${args[0]})`,
  join: (recv, args) => `${recv}.join(${args[0]})`,
  // min/max return the PROJECTED value, empty → null.  The reduce keeps the
  // ORIGINAL projected value and compares through `__cmpKey`, so a money string
  // orders numerically but the answer is still the wire value the caller asserts
  // against.
  min: (recv, args) =>
    `(${recv}.length ? ${recv}.map(${args[0]}).reduce((__a, __b) => (__cmpKey(__b) < __cmpKey(__a) ? __b : __a)) : null)`,
  max: (recv, args) =>
    `(${recv}.length ? ${recv}.map(${args[0]}).reduce((__a, __b) => (__cmpKey(__b) > __cmpKey(__a) ? __b : __a)) : null)`,
};

// ---------------------------------------------------------------------------
// API call resolution
// ---------------------------------------------------------------------------

export interface ApiCallShape {
  aggregateSlug: string; // e.g. "orders"
  method: string; // e.g. "create" / "getById" / "addLine" / "byCustomer"
  args: ExprIR[];
}

/**
 * If `e` is a method-call rooted at the `api` identifier
 * (`api.<segment>.<method>(...)`), returns the resolved shape.
 * Otherwise returns null.
 */
function matchApiCall(e: ExprIR): ApiCallShape | null {
  if (e.kind !== "method-call") return null;
  if (e.receiver.kind !== "member") return null;
  const r = e.receiver;
  if (r.receiver.kind !== "ref" || r.receiver.name !== "api") return null;
  return {
    aggregateSlug: r.member,
    method: e.member,
    args: e.args,
  };
}

function renderApiCall(call: ApiCallShape, ctx: RenderCtx): string {
  // A folded projection's read surface (projection.md): `api.<proj>.byKey(k)` /
  // `.list()` read `GET /projections/<snake>[/{key}]`.  Resolved before the
  // aggregate lookup — the read verbs (`byKey`/`list`) are projection-only, so a
  // projection whose slug shadowed an aggregate would still route reads here.
  const proj = findProjectionBySlug(call.aggregateSlug, ctx.contexts);
  if (proj && (call.method === "byKey" || call.method === "list")) {
    return renderProjectionRead(proj, call, ctx);
  }

  const agg = findAggregateBySlug(call.aggregateSlug, ctx.contexts);
  if (!agg) {
    // The workflow accessor (M-T5.36 F5) — `api.<wf>.run(…)` / `.instances()` /
    // `.instance(key)`.  Tried once the aggregate lookup has failed, the same
    // precedence the two validate-time checks use, so a workflow whose slug
    // collides with an aggregate's plural changes no existing call.
    const wf = findWorkflowBySlug(call.aggregateSlug, ctx.contexts);
    if (wf) return renderWorkflowCall(wf, call, ctx);
    // An explicit `route … -> <Ctx>.<Handler>` binding, addressed as
    // `api.<contextSlug>.<handlerName>(…)`.  Tried only once the aggregate AND
    // workflow lookups have failed, so a context whose name slugs like an
    // aggregate or a workflow changes none of their existing calls.
    const routed = matchRoutedHandlerCall(call, ctx);
    if (routed) return renderRoutedHandlerCall(routed, call, ctx);
    const known = ctx.contexts
      .flatMap((c) => c.aggregates.map((a) => routeSegmentFor(a.name)))
      .sort()
      .join(", ");
    const knownWorkflows = workflowSlugHints(ctx.contexts).join(", ");
    const hints = routedHandlerCallHints(ctx.contexts, ctx.apis);
    throw new Error(
      `e2e: unknown aggregate 'api.${call.aggregateSlug}' on this deployable. ` +
        `Available aggregates: ${known || "(none)"}. ` +
        `Workflows: ${knownWorkflows || "(none)"}.` +
        (hints.length > 0 ? ` Routed handlers: ${hints.join(", ")}.` : ""),
    );
  }
  const slug = routeSegmentFor(agg.name);
  const args = call.args;

  const prefix = ctx.apiBasePath;
  if (call.method === "create") {
    const input = [...(canonicalCreate(agg)?.params ?? []), ...agg.fields];
    const body = args[0] ? renderBody(args[0], input, ctx) : "{}";
    return `await __post(\`\${base}${prefix}/${slug}\`, ${body})`;
  }
  if (call.method === "getById") {
    if (args.length < 1) {
      throw new Error(`e2e: api.${call.aggregateSlug}.getById(id) requires an id argument`);
    }
    const idExpr = renderIdArg(args[0], ctx);
    return `await __get(\`\${base}${prefix}/${slug}/\${${idExpr}}\`)`;
  }
  // Entity history (docs/audit.md) — the derived read over `audit_records`.
  // Recognised like `getById` rather than through `findRepoQuery`, because the
  // history find deliberately sits beside `finds` (see `RepositoryIR.historyFind`)
  // and its path carries the id as a segment, not a query param.
  // An operation may be named like a read verb (`operation history()`): the
  // declared operation wins, except that a bare `all()` carries no row id and
  // so can only be the list read.
  const declaredOp = agg.operations.find(
    (o) => o.visibility === "public" && o.name === call.method,
  );
  if (call.method === "history" && !declaredOp) {
    if (args.length < 1) {
      throw new Error(`e2e: api.${call.aggregateSlug}.history(id) requires an id argument`);
    }
    const idExpr = renderIdArg(args[0], ctx);
    return `await __get(\`\${base}${prefix}/${slug}/\${${idExpr}}/history\`)`;
  }
  // Canonical destroy → `DELETE /api/<aggs>/{id}`.  Resolved HERE, before the
  // operation lookup, for two reasons: the canonical destroy is not in
  // `agg.operations` at all (lowering keeps lifecycle actions in `agg.destroys`
  // / `canonicalDestroy(agg)`), and the derivation routes it to DELETE rather
  // than to `POST /{id}/<op>`.  Gated on `canonicalDestroy(agg)` — the exact
  // predicate `deriveAggregateOperations` gates the DELETE route on — so a
  // NAMED destroy (`destroy archive { }`, no route of its own) and an operation
  // whose name merely starts with "destroy" keep their ordinary handling.
  if (call.method === "destroy" && canonicalDestroy(agg)) {
    if (args.length < 1) {
      throw new Error(`e2e: api.${call.aggregateSlug}.destroy(id) requires an id argument`);
    }
    const idExpr = renderIdArg(args[0], ctx);
    const url = `\`\${base}${prefix}/${slug}/\${${idExpr}}\``;
    const options = readE2eCallOptions(args[1]);
    if (options === "malformed") {
      throw new Error(
        `e2e: api.${call.aggregateSlug}.destroy(id, options) — options must be { ifMatch: <version> }`,
      );
    }
    return options
      ? `await __delete(${url}, ${renderE2EExpr(options.ifMatch, ctx)})`
      : `await __delete(${url})`;
  }

  if (declaredOp && (call.method !== "all" || args.length > 0)) {
    return renderOperationCall(declaredOp, slug, args, ctx);
  }

  const find = agg.isAbstract
    ? polymorphicReadFind(call.method, agg, ctx)
    : findRepoQuery(call.method, agg, ctx);
  if (find) return renderFindCall(find, slug, args, ctx);

  // The slug resolved to an aggregate but the verb is none of its own — it may
  // still be a routed handler whose context name happens to slug like the
  // aggregate (`context Sales` + `aggregate Sale`).  Same precedence rule as
  // the arm above: every aggregate verb wins first.
  const routedFallback = matchRoutedHandlerCall(call, ctx);
  if (routedFallback) return renderRoutedHandlerCall(routedFallback, call, ctx);

  const ops = agg.operations.filter((o) => o.visibility === "public").map((o) => o.name);
  const finds = (
    ctx.contexts.flatMap((c) => c.repositories).find((r) => r.aggregateName === agg.name)?.finds ??
    []
  ).map((f) => f.name);
  const historyMethod = ctx.contexts
    .flatMap((c) => c.repositories)
    .find((r) => r.aggregateName === agg.name)?.historyFind
    ? ["history"]
    : [];
  const destroyMethod = canonicalDestroy(agg) ? ["destroy"] : [];
  const known = ["create", "getById", ...destroyMethod, ...historyMethod, ...ops, ...finds].join(
    ", ",
  );
  throw new Error(
    `e2e: unknown method 'api.${call.aggregateSlug}.${call.method}'. ` + `Available: ${known}.`,
  );
}

/** `api.<contextSlug>.<handlerName>(…)` → the routed handler it names, or null.
 *  A thin adapter over the shared resolver so the two arms above read the same. */
function matchRoutedHandlerCall(
  call: ApiCallShape,
  ctx: RenderCtx,
): RoutedHandlerTarget | undefined {
  return resolveRoutedHandler(call.aggregateSlug, call.method, ctx.contexts, ctx.apis);
}

/**
 * Emit the HTTP request an explicit `route <METHOD> <PATH> -> <Ctx>.<Handler>`
 * binding answers.
 *
 * Path `{token}`s are substituted from the positionally-matching argument;
 * every other param rides the JSON body (or the query string on the paged-run
 * shape and on a bodyless method).  One helper (`__route`) serves every method, because a routed call is
 * shaped by the DECLARED route rather than by an aggregate verb — the method
 * comes off the `.ddd`, not off the name.
 */
/** The reply plan as the e2e helper reads it back: the raw-body field, each
 *  header's field (with how its text reads back), and the attachment field. */
function e2eReplySpec(plan: RouteReplyPlan, redirect: readonly string[] | undefined): string {
  const kind = (t: TypeIR): string => {
    const inner = t.kind === "optional" ? t.inner : t;
    if (inner.kind !== "primitive") return "string";
    if (inner.name === "int" || inner.name === "long" || inner.name === "decimal") return "number";
    return inner.name === "bool" ? "bool" : "string";
  };
  const parts = [
    ...(plan.rawBody ? [`raw: ${JSON.stringify(plan.rawBody.field)}`] : []),
    `headers: [${plan.headers.map((h) => `[${JSON.stringify(h.field)}, ${JSON.stringify(h.header.toLowerCase())}, ${JSON.stringify(kind(h.type))}]`).join(", ")}]`,
    ...(plan.attachment ? [`attachment: ${JSON.stringify(plan.attachment)}`] : []),
    ...(redirect ? [`redirect: ${JSON.stringify(redirect)}`] : []),
  ];
  return `{ ${parts.join(", ")} }`;
}

function renderRoutedHandlerCall(
  t: RoutedHandlerTarget,
  call: ApiCallShape,
  ctx: RenderCtx,
): string {
  const hint = `api.${call.aggregateSlug}.${call.method}`;
  if (call.args.length !== t.bindings.length) {
    const sig = t.bindings.map((b) => b.param.name).join(", ");
    throw new Error(
      `e2e: '${hint}(…)' takes ${t.bindings.length} argument(s) (${sig || "none"}), ` +
        `got ${call.args.length}. A routed handler's arguments are POSITIONAL, in declared ` +
        `param order — '${t.route.method} ${t.route.path}' binds them by name.`,
    );
  }
  const rendered = t.bindings.map((b, i) => {
    const arg = call.args[i] as ExprIR;
    // An `Agg id` param takes a create result the same way `getById(id)` does,
    // so it gets the same `.id` unwrapping — and only it: appending `.id` to a
    // string/int argument would silently send `undefined`.
    return b.param.type.kind === "id" ? renderIdArg(arg, ctx) : renderE2EExpr(arg, ctx);
  });
  // A `command` / `query` record param binds field by field on the wire, so
  // an object-literal argument for it splits the same way: a field named by a
  // path placeholder fills it, the rest ride the query string or the body.
  const values = t.bindings.flatMap((b, i) => {
    const arg = call.args[i] as ExprIR;
    if (isRequestRecordType(b.param.type) && arg.kind === "object") {
      const declared = requestRecordFor(b.param.type, t.context)?.fields ?? [];
      return arg.fields.map((f) => ({
        name: routedWireName(f.name, t.route) ?? f.name,
        expr: renderE2EExpr(withRecordIds(f.value, typeOfField(declared, f.name), ctx), ctx),
        source: routedParamSource(f.name, t.route, routedPagedRun(t.handler)),
      }));
    }
    return [{ name: b.param.name, expr: rendered[i] as string, source: b.source }];
  });
  const bySource = (want: string): { name: string; expr: string }[] =>
    values.filter((v) => v.source === want).map((v) => ({ name: v.name, expr: v.expr }));

  let path = t.route.path;
  for (const p of bySource("path")) {
    path = path.replace(`{${p.name}}`, `\${encodeURIComponent(String(${p.expr}))}`);
  }
  const url = `\`\${base}${ctx.apiBasePath}${path}\``;
  const obj = (fields: { name: string; expr: string }[]): string =>
    `{ ${fields.map((f) => `${f.name}: ${f.expr}`).join(", ")} }`;

  // A `send` route's binding block: header fields ride their headers (named
  // by their wire names), a raw-body field is the whole body, sent as the
  // UTF-8 bytes of its text, and form fields and parts are a form body.
  const headerValues = bySource("header");
  const raw = bySource("raw-body")[0];
  const form = routeFormBody(t.route);
  const query = bySource("query");
  // A route with a reply block answers the result record laid on the
  // response; the call reads it back into the record (`__replied`).
  const replyPlan = routeReplyPlan(t.route, t.handler, t.context);
  const status = (() => {
    const api = ctx.apis.find((a) => a.name === t.apiName);
    return api ? routeSuccess(api, t.route, t.handler).status : 200;
  })();
  const replySpec = replyPlan
    ? e2eReplySpec(replyPlan, status >= 300 && status < 400 ? ctx.deployable.origins : undefined)
    : undefined;
  if (headerValues.length > 0 || raw || form || replySpec) {
    const headerObj = obj(
      headerValues.map((h) => ({ name: JSON.stringify(h.name), expr: h.expr })),
    );
    const json = bySource("body");
    const quoted = (vs: { name: string; expr: string }[]) =>
      obj(vs.map((f) => ({ name: JSON.stringify(f.name), expr: f.expr })));
    const formObj =
      form === "multipart"
        ? `${quoted(bySource("form"))}, files: ${quoted(bySource("part"))}`
        : quoted(bySource("form"));
    const target = query.length > 0 ? `__qs(${url}, ${obj(query)})` : url;
    const args = [
      JSON.stringify(t.route.method.toUpperCase()),
      target,
      headerObj,
      raw
        ? `{ raw: ${raw.expr} }`
        : form
          ? `{ ${form === "multipart" ? "multipart" : "form"}: ${formObj} }`
          : json.length > 0
            ? `{ json: ${obj(json)} }`
            : "{}",
      ...(replySpec ? [replySpec] : []),
    ];
    return `await __boundRoute(${args.join(", ")})`;
  }
  if (query.length > 0) {
    return `await __route(${JSON.stringify(t.route.method.toUpperCase())}, __qs(${url}, ${obj(query)}))`;
  }
  const body = bySource("body");
  if (body.length > 0) {
    return `await __route(${JSON.stringify(t.route.method.toUpperCase())}, ${url}, ${obj(body)})`;
  }
  return `await __route(${JSON.stringify(t.route.method.toUpperCase())}, ${url})`;
}

function renderOperationCall(
  op: OperationIR,
  slug: string,
  args: ExprIR[],
  ctx: RenderCtx,
): string {
  if (args.length < 1) {
    throw new Error(`e2e: api.${slug}.${op.name}(id, body?) requires an id argument`);
  }
  const idExpr = renderIdArg(args[0], ctx);
  const body = args.length >= 2 ? renderBody(args[1]!, op.params, ctx) : "{}";
  const opSnake = snake(op.name);
  const prefix = ctx.apiBasePath;
  const url = `\`\${base}${prefix}/${slug}/\${${idExpr}}/${opSnake}\``;
  // The optional third argument (validated as `loom.e2e-call-options`).
  const options = readE2eCallOptions(args[2]);
  if (options === "malformed") {
    throw new Error(
      `e2e: api.${slug}.${op.name}(id, body, options) — options must be { ifMatch: <version> }`,
    );
  }
  if (options) {
    return `await __postIfMatch(${url}, ${body}, ${renderE2EExpr(options.ifMatch, ctx)})`;
  }
  return `await __post(${url}, ${body})`;
}

function renderFindCall(find: FindIR, slug: string, args: ExprIR[], ctx: RenderCtx): string {
  const findSnake = snake(find.name);
  const queryArg = args[0] ? renderBody(args[0], find.params, ctx) : "{}";
  const prefix = ctx.apiBasePath;
  // The auto-`findAll` is NOT mounted at `/<aggs>/all` — the derivation skips
  // `all` in the declared-find loop and registers it at the bare collection
  // ROOT (`GET /api/<aggs>`), last, so `/{id}` cannot shadow it.  Rendering it
  // like a declared find produced a path no backend serves, which is why the
  // list route of every generated system had no caller.
  //
  // The RESPONSE is left exactly as the wire delivers it, the same as any other
  // collection-returning find: the paged envelope (`{ items, page, pageSize,
  // total, totalPages }`) for a relational aggregate, a bare JSON array for the
  // shapes whose `all` returns `T[]` (event-sourced / document / subtype — see
  // the `paged` branch in `enrichments.ts`).  So `let xs = api.orders.all()`
  // reads `xs.items.length`, byte-for-byte how the `paged` corpus fixture
  // already asserts a declared `find … paged`.  Unwrapping here would make the
  // one verb that exists to prove the envelope the one verb that hides it.
  if (find.name === "all") {
    return `await __getQuery(\`\${base}${prefix}/${slug}\`, ${queryArg})`;
  }
  return `await __getQuery(\`\${base}${prefix}/${slug}/${findSnake}\`, ${queryArg})`;
}

function renderIdArg(arg: ExprIR, ctx: RenderCtx): string {
  // If the argument is a let-bound name, the user probably bound the
  // result of `api.x.create(...)` which returns `{ id }` — append `.id`.
  const rendered = renderE2EExpr(arg, ctx);
  if (arg.kind === "ref" && ctx.locals.has(arg.name) && !ctx.valueLocals.has(arg.name)) {
    return `${rendered}.id`;
  }
  return rendered;
}

interface DeclaredField {
  readonly name: string;
  readonly type: TypeIR;
}

const typeOfField = (declared: readonly DeclaredField[], name: string): TypeIR | undefined =>
  declared.find((d) => d.name === name)?.type;

/** The object a call sends, whose members `declared` types. */
function renderBody(arg: ExprIR, declared: readonly DeclaredField[], ctx: RenderCtx): string {
  return renderE2EExpr(arg.kind === "object" ? withMemberIds(arg, declared, ctx) : arg, ctx);
}

/** `value`, sent where `type` is declared, with a record standing for its row's
 *  id wherever the type is an `X id` — alone, in a list, or in a value
 *  object's member — as the positional id of a call does (`renderIdArg`). */
function withRecordIds(value: ExprIR, type: TypeIR | undefined, ctx: RenderCtx): ExprIR {
  switch (type?.kind) {
    case "optional":
      return withRecordIds(value, type.inner, ctx);
    case "id":
      return value.kind === "ref" && ctx.recordLocals.has(value.name)
        ? {
            kind: "member",
            receiver: value,
            member: "id",
            receiverType: { kind: "entity", name: type.targetName, declKind: "aggregate" },
            memberType: type,
          }
        : value;
    case "array":
      return value.kind === "list"
        ? { ...value, elements: value.elements.map((e) => withRecordIds(e, type.element, ctx)) }
        : value;
    case "valueobject":
      return value.kind === "object"
        ? withMemberIds(value, valueObjectFields(type.name, ctx), ctx)
        : value;
    default:
      return value;
  }
}

/** An object literal with `withRecordIds` applied to each member. */
function withMemberIds(
  value: Extract<ExprIR, { kind: "object" }>,
  declared: readonly DeclaredField[],
  ctx: RenderCtx,
): ExprIR {
  return {
    ...value,
    fields: value.fields.map((f) => ({
      ...f,
      value: withRecordIds(f.value, typeOfField(declared, f.name), ctx),
    })),
  };
}

const valueObjectFields = (name: string, ctx: RenderCtx): readonly DeclaredField[] =>
  ctx.contexts.flatMap((c) => c.valueObjects).find((v) => v.name === name)?.fields ?? [];

/** `api.<aggs>.create(…)` / `.getById(…)`: the call answers an aggregate's
 *  record, which carries its `id`. */
function isAggregateRecordCall(e: ExprIR, ctx: RenderCtx): boolean {
  const call = matchApiCall(e);
  if (call?.method !== "create" && call?.method !== "getById") return false;
  return findAggregateBySlug(call.aggregateSlug, ctx.contexts) !== undefined;
}

/** `api.<wf>.run(…)` on a workflow whose create declares a result — the call
 *  answers the bare value (`create(…): T`), not a record. */
function isWorkflowResultCall(e: ExprIR, ctx: RenderCtx): boolean {
  const call = matchApiCall(e);
  if (call?.method !== "run") return false;
  if (findAggregateBySlug(call.aggregateSlug, ctx.contexts)) return false;
  const wf = findWorkflowBySlug(call.aggregateSlug, ctx.contexts);
  return !!wf && !!commandCreateResult(wf);
}

/**
 * Render a workflow accessor call — the three verbs of M-T5.36 §1.
 *
 *   api.<wf>.run({…})        → POST /api/workflows/<snake>
 *   api.<wf>.instances()     → GET  /api/workflows/<snake>/instances
 *   api.<wf>.instance(key)   → GET  /api/workflows/<snake>/instances/{key}
 *
 * All three paths are already mounted by every backend — hono's
 * `workflowsRoutes` under `app.route("/api/workflows", …)`, python's
 * `APIRouter(prefix="/workflows")`, java's `@RequestMapping("/api/workflows")`,
 * elixir's `workflow_instances_controller`, and .NET's workflow controller —
 * so this arm adds no wire surface, it only lets a `test e2e` body reach one.
 *
 * `.run()` answers 204 with an empty body, which `__post` already returns as
 * `{}` — or, for a `create(…): T`, 200 with the bare declared value (a `let`
 * bound to it is a `valueLocals` entry, so it is never `.id`-unwrapped); the
 * instance reads answer the persisted correlation row's
 * `instanceWireShape`, which is what makes a folded saga's scalars assertable
 * (the verb M-T9.12's follow-up said the DSL did not have).
 *
 * The two route-existence conditions are re-checked here rather than assumed:
 * `generate system` can run on IR that never passed the validator (the
 * `api.workflows` split brain is the cautionary case — a validator arm with no
 * renderer arm crashed generation with a bare stack trace), so the emitter
 * refuses in its own words instead of emitting a request nothing answers.
 */
function renderWorkflowCall(wf: WorkflowIR, call: ApiCallShape, ctx: RenderCtx): string {
  const slug = workflowRouteSlug(wf);
  const prefix = ctx.apiBasePath;
  if (call.method === "run") {
    if (!emitsCommandRoute(wf)) {
      throw new Error(
        `e2e: api.${call.aggregateSlug}.run(…) has no route — workflow '${wf.name}' is ` +
          `event-triggered, so no backend mounts POST ${prefix}/workflows/${slug}.`,
      );
    }
    // One argument, and it IS the body: the facade's `create` params by name,
    // exactly like `api.<aggs>.create({…})`.
    const body = call.args[0] ? renderBody(call.args[0], wf.params, ctx) : "{}";
    const url = `\`\${base}${prefix}${workflowRunPath(wf)}\``;
    // The optional second argument sends an `If-Match` header the workflow's
    // saves must not act on (validated as `loom.e2e-call-options`).
    const options = readE2eCallOptions(call.args[1]);
    if (options === "malformed") {
      throw new Error(
        `e2e: api.${call.aggregateSlug}.run(body, options) — options must be { ifMatch: <version> }`,
      );
    }
    if (options) {
      return `await __postIfMatch(${url}, ${body}, ${renderE2EExpr(options.ifMatch, ctx)})`;
    }
    return `await __post(${url}, ${body})`;
  }
  if (call.method === "instances" || call.method === "instance") {
    if (!emitsInstanceRoutes(wf)) {
      throw new Error(
        `e2e: api.${call.aggregateSlug}.${call.method}(…) has no route — workflow ` +
          `'${wf.name}' declares no correlation field, so it persists no instance row.`,
      );
    }
    if (call.method === "instances") {
      return listRead(`/workflows/${slug}/instances`, ctx);
    }
    if (call.args.length < 1) {
      throw new Error(`e2e: api.${call.aggregateSlug}.instance(key) requires a key argument`);
    }
    // The CORRELATION key, through the same `renderIdArg` every other accessor
    // uses — so a `let` bound to a create gets `.id` appended automatically and
    // `api.<wf>.instance(ord)` reads the row the saga keyed on that order.
    const keyExpr = renderIdArg(call.args[0], ctx);
    return `await __get(\`\${base}${prefix}/workflows/${slug}/instances/\${${keyExpr}}\`)`;
  }
  throw new Error(
    `e2e: unknown workflow verb 'api.${call.aggregateSlug}.${call.method}'. ` +
      `Available: ${E2E_WORKFLOW_VERBS.join(", ")}.`,
  );
}

/** Whether `GET <path>` is a routed handler that answers its rows a page at a
 *  time, in place of the derived list read at the same path. */
function answersPage(path: string, ctx: RenderCtx): boolean {
  return ctx.apis.some((api) =>
    api.routes.some((route) => {
      if (route.method !== "GET" || route.path !== path) return false;
      const routed = resolveRoute(route, ctx.contexts)?.routed;
      return routed?.kind === "query" && pagedReturn(routed.handler.returnType) !== null;
    }),
  );
}

/** `api.<wf>.instances()` / `api.<proj>.list()`: every row, as a list, also
 *  where the route at `path` answers them a page at a time. */
function listRead(path: string, ctx: RenderCtx): string {
  const helper = answersPage(path, ctx) ? "__getRows" : "__get";
  return `await ${helper}(\`\${base}${ctx.apiBasePath}${path}\`)`;
}

/** Render a folded-projection read (`api.<proj>.byKey(k)` / `.list()`).  The
 *  route is `GET /projections/<snake(name)>[/{key}]` on every backend (the
 *  read-model row surface projection.md emits), so one assertion runs against
 *  the whole behavioural matrix. */
function renderProjectionRead(proj: ProjectionIR, call: ApiCallShape, ctx: RenderCtx): string {
  const slug = snake(proj.name);
  const prefix = ctx.apiBasePath;
  if (call.method === "list") {
    const path = `/projections/${slug}`;
    const url = `\`\${base}${prefix}${path}\``;
    const home = ctx.contexts.find((c) => c.projections.includes(proj));
    const params = home ? projectionQueryParams(proj, home) : [];
    if (params.length === 0) return listRead(path, ctx);
    // A parameterised projection reads its DECLARED parameters off the query
    // string, positionally in declared order — the same binding a routed
    // query handler's non-path args take (`__qs`).  An `X id` param takes a
    // create result the way `getById(id)` does.
    const fields = params.map((p, i) => {
      const arg = call.args[i] as ExprIR;
      const expr = p.type.kind === "id" ? renderIdArg(arg, ctx) : renderE2EExpr(arg, ctx);
      return `${p.name}: ${expr}`;
    });
    const query = `__qs(${url}, { ${fields.join(", ")} })`;
    return answersPage(path, ctx) ? `await __getRows(${query})` : `await __route("GET", ${query})`;
  }
  // byKey(key) — the correlation column the fold routed to.
  if (call.args.length < 1) {
    throw new Error(`e2e: api.${call.aggregateSlug}.byKey(key) requires a key argument`);
  }
  const keyExpr = renderIdArg(call.args[0], ctx);
  return `await __get(\`\${base}${prefix}/projections/${slug}/\${${keyExpr}}\`)`;
}

function findProjectionBySlug(
  slug: string,
  contexts: BoundedContextIR[],
): ProjectionIR | undefined {
  for (const c of contexts) {
    for (const p of c.projections) {
      if (lowerFirst(p.name) === slug || snake(p.name) === slug) return p;
    }
  }
  return undefined;
}

function findAggregateBySlug(slug: string, contexts: BoundedContextIR[]): AggregateIR | undefined {
  for (const c of contexts) {
    for (const a of c.aggregates) {
      if (slugNamesAggregate(slug, a.name)) return a;
    }
  }
  return undefined;
}

/** An abstract base's list read: the routed polymorphic read's `all`. */
function polymorphicReadFind(name: string, base: AggregateIR, ctx: RenderCtx): FindIR | undefined {
  const owner = ctx.contexts.find((c) => c.aggregates.includes(base));
  if (!owner) return undefined;
  return polymorphicReadOperations(base, owner).find(
    (o) => o.kind === "find" && o.find?.name === name,
  )?.find;
}

function findRepoQuery(name: string, agg: AggregateIR, ctx: RenderCtx): FindIR | undefined {
  for (const c of ctx.contexts) {
    for (const r of c.repositories) {
      if (r.aggregateName !== agg.name) continue;
      for (const f of r.finds) if (f.name === name) return f;
    }
  }
  return undefined;
}

function serviceSlug(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

/** Comparison key for a WIRE value.  Emitted into every e2e suite; consumed by
 *  the ordering collection ops (`sortBy` / `min` / `max`).
 *
 *  The wire is JSON, so a value that is numeric in the domain may arrive as a
 *  STRING: `money` serializes at a fixed scale (`"12.5000"`), and a `decimal`
 *  can too.  Comparing those with `<` is lexicographic, which orders
 *  `"10.0000"` before `"9.0000"` — silently wrong, and wrong in a way a passing
 *  test hides.  Numifying them first fixes the ordering.
 *
 *  Non-numeric strings pass through unchanged, which is what ISO-8601 timestamps
 *  need: they are lexicographically ordered by construction, so `<` is already
 *  correct for them and coercing would produce NaN. */
const E2E_WIRE_HELPERS: ReadonlyArray<{ name: string; src: string }> = [
  {
    // `api.<aggs>.update(id, body, { ifMatch: v })` (e2e-call-options.ts) — the
    // operation POST with the optimistic-concurrency precondition.  The version
    // is sent as a quoted entity-tag, the form every backend's If-Match parser
    // accepts (it is what the API's own ETag hands a client).  On demand, so a
    // suite without the option carries no dead helper.
    name: "__postIfMatch",
    src: `async function __postIfMatch(url: string, body: unknown, version: unknown): Promise<__WireBody> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "if-match": \`"\${String(version)}"\`, ...__authHeaders() },
    body: JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(\`POST \${url} → \${response.status} \${response.statusText}\${text ? ": " + text : ""}\`);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error(\`POST \${url} → \${response.status}: expected JSON, got \${JSON.stringify(text.slice(0, 200))}\`);
  }
}`,
  },
  {
    // `expect(api.<aggs>.getById(id)).toBeCached()` — the by-id read's cache
    // status header (`hit` / `miss`).
    name: "__cacheStatus",
    src: `async function __cacheStatus(url: string): Promise<string | null> {
  const response = await fetch(url, { headers: __authHeaders() });
  const text = await response.text();
  if (!response.ok) throw new Error(\`GET \${url} → \${response.status} \${response.statusText}\${text ? ": " + text : ""}\`);
  return response.headers.get(${JSON.stringify(CACHE_STATUS_HEADER)});
}`,
  },
  {
    name: "__cmpKey",
    src: `// Ordering key for a wire value — see \`sortBy\`/\`min\`/\`max\` below.  Money and
// decimal cross the wire as fixed-scale STRINGS, where \`<\` compares
// lexicographically ("10.0000" < "9.0000"); numify those.  ISO timestamps and
// plain strings are already correctly ordered by \`<\`, and Number() would make
// them NaN, so they pass through.
function __cmpKey(v: unknown): unknown {
  if (typeof v !== "string" || v === "") return v;
  const n = Number(v);
  return Number.isNaN(n) ? v : n;
}`,
  },
  {
    name: "__num",
    src: `// Numeric value of a wire number — same string-crossing concern as \`__cmpKey\`,
// for the arithmetic folds (\`sum\`/\`avg\`).
function __num(v: unknown): number {
  return typeof v === "number" ? v : Number(v);
}`,
  },
  {
    name: "__count",
    src: `// Property-style collection ops (\`items.count\`, \`items.distinct\`) are written
// without parens, so they lower to a MEMBER node — which carries no
// collection-op marker, and inside a test body the receiver is an untyped wire
// value.  \`x.count\` is therefore genuinely ambiguous: the collection op, or a
// field literally named \`count\`.  The type that disambiguates exists at RUN
// time, so decide there rather than guessing at emit time.
function __count(v: unknown): unknown {
  return Array.isArray(v) ? v.length : (v as { count?: unknown })?.count;
}`,
  },
  {
    name: "__distinct",
    src: `// Property-style \`distinct\` — same runtime dispatch as \`__count\`.
function __distinct(v: unknown): unknown {
  return Array.isArray(v) ? [...new Set(v)] : (v as { distinct?: unknown })?.distinct;
}`,
  },
  {
    name: "__contains",
    src: `// Membership over a wire value — arrays and strings both answer \`contains\` in
// the DSL, and an e2e body cannot tell them apart at generation time (every
// expression there is placeholder-typed).  JS spells both \`includes\`, so the
// dispatch is only about the receiver's runtime shape.
function __contains(haystack: unknown, needle: unknown): boolean {
  if (typeof haystack === "string") return haystack.includes(String(needle));
  if (Array.isArray(haystack)) return haystack.includes(needle);
  return false;
}`,
  },
  {
    name: "__instant",
    src: `// Canonical instant for a wire timestamp — what \`datetime(x)\` renders to.
//
// The five backends do NOT agree on the SPELLING of an instant: node emits
// \`2026-08-01T00:00:00.000Z\` (\`Date#toISOString\`), and the others have each
// carried a different fractional width at some point
// (\`…00Z\`, \`…000000Z\`, \`…0000000Z\`).  The goldens normalize timestamps away, so
// a test that pins one backend's spelling is pinning the wrong thing — the
// contract an e2e body means to assert is the INSTANT.  Comparing through this
// makes the assertion portable without weakening it: a wrong instant still
// fails, and a wrong FORMAT is a separate (open) question the fixture comments
// name rather than smuggle into an equality.
function __instant(v: unknown): string {
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new Error(\`not a timestamp: \${JSON.stringify(v)}\`);
  return d.toISOString();
}`,
  },
  {
    // Emitted on demand (like the wire helpers above) so a suite that never
    // deletes carries no dead symbol for `test:biome-gen` to flag.
    name: "__delete",
    src: `// Canonical destroy — \`DELETE /api/<aggs>/{id}\`.
//
// Unlike \`__post\` / \`__get\` this asserts the SUCCESS status, not just \`response.ok\`.
// The derivation declares destroy with NO response type, and
// \`test/ir/api-surface-parity.test.ts\` reads shape "none" (204, empty body) off
// all five backends' own routers — Hono's \`204: { description: "No Content" }\`,
// FastAPI's \`status_code=204\` with no \`response_model\`, Spring's \`void\`,
// ASP.NET's bare \`[ProducesResponseType(204)]\`, Phoenix's
// \`send_resp(conn, 204, "")\`.  A backend that answers 200-with-a-body still
// satisfies \`response.ok\`, which is exactly how the canonical \`update\` route shipped a
// 200 against a declared 204 (#2342) with every spec-vs-spec gate green.  So the
// declared contract is checked here, where a real request can see it.
async function __delete(url: string, version?: unknown): Promise<__WireBody> {
  const response = await fetch(url, {
    method: "DELETE",
    headers: { ...(version === undefined ? {} : { "if-match": \`"\${String(version)}"\` }), ...__authHeaders() },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(\`DELETE \${url} → \${response.status} \${response.statusText}\${text ? ": " + text : ""}\`);
  if (response.status !== 204 || text !== "") {
    throw new Error(\`DELETE \${url} → \${response.status}: expected 204 No Content with an empty body, got \${response.status} \${JSON.stringify(text.slice(0, 200))}\`);
  }
  // 204 carries no body; there is nothing to bind.
  return null;
}`,
  },
  {
    // An explicit \`route <METHOD> <PATH> -> <Ctx>.<Handler>\` binding.  ONE
    // helper for every method, because a routed call's method is DECLARED in
    // the \`.ddd\` rather than implied by a verb name — so there is no
    // \`__post\`/\`__get\` split to mirror, and adding a \`__put\`/\`__patch\` pair
    // for the two methods no fixture uses today would ship dead symbols
    // \`test:biome-gen\` flags.  Emitted on demand like its neighbours.
    name: "__route",
    src: `// One routed-handler call.  \`body\` is omitted for a bodyless method (GET /
// DELETE), whose params are all path- or query-bound — \`fetch\` refuses a body
// there, and the e2e renderer refuses the call rather than dropping an
// argument silently.  The thrown message carries \`→ <status>\`, the shape
// \`expect(...).toThrow(N)\` matches on.
async function __route(method: string, url: string, body?: unknown): Promise<__WireBody> {
  const headers: Record<string, string> = { ...__authHeaders() };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const response = await fetch(url, init);
  const text = await response.text();
  if (!response.ok) throw new Error(\`\${method} \${url} → \${response.status} \${response.statusText}\${text ? ": " + text : ""}\`);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error(\`\${method} \${url} → \${response.status}: expected JSON, got \${JSON.stringify(text.slice(0, 200))}\`);
  }
}`,
  },
  {
    // A `send` route whose binding block reads headers or the raw body.
    name: "__boundRoute",
    src: `// One call of a route whose binding block reads request headers and, for a
// raw-body field, the whole body: \`raw\` is sent as the UTF-8 bytes of its text
// with no JSON framing; otherwise \`json\` is the JSON body.  An absent header
// value (null / undefined) sends no header.
async function __boundRoute(
  method: string,
  url: string,
  headerValues: Record<string, unknown>,
  body: {
    raw?: unknown;
    json?: unknown;
    form?: Record<string, unknown>;
    multipart?: Record<string, unknown>;
    files?: Record<string, unknown>;
  },
  reply?: __ReplySpec,
): Promise<__WireBody> {
  const headers: Record<string, string> = { ...__authHeaders() };
  for (const [k, v] of Object.entries(headerValues)) if (v != null) headers[k] = String(v);
  const init: RequestInit = { method, headers };
  if (body.form !== undefined) {
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(body.form)) if (v != null) form.set(k, String(v));
    headers["content-type"] = "application/x-www-form-urlencoded";
    init.body = form.toString();
  } else if (body.multipart !== undefined) {
    // A form field is sent as text and a part as a file of its text's UTF-8
    // bytes.  The body is written out as text, so an in-process dispatch that
    // carries string bodies sends the same bytes \`fetch\` would.
    const boundary = "e2e-form-boundary";
    let text = "";
    for (const [k, v] of Object.entries(body.multipart))
      if (v != null)
        text += \`--\${boundary}\\r\\nContent-Disposition: form-data; name="\${k}"\\r\\n\\r\\n\${String(v)}\\r\\n\`;
    for (const [k, v] of Object.entries(body.files ?? {}))
      if (v != null)
        text += \`--\${boundary}\\r\\nContent-Disposition: form-data; name="\${k}"; filename="\${k}"\\r\\nContent-Type: application/octet-stream\\r\\n\\r\\n\${String(v)}\\r\\n\`;
    headers["content-type"] = \`multipart/form-data; boundary=\${boundary}\`;
    init.body = text + \`--\${boundary}--\\r\\n\`;
  } else if (body.raw !== undefined) {
    headers["content-type"] = "application/octet-stream";
    // A string body is sent as its UTF-8 bytes, by \`fetch\` and by the
    // in-process dispatch alike.
    init.body = String(body.raw);
  } else if (body.json !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body.json);
  }
  init.redirect = "manual";
  const response = await fetch(url, init);
  const text = await response.text();
  if (!response.ok && !(reply && response.status >= 300 && response.status < 400))
    throw new Error(\`\${method} \${url} → \${response.status} \${response.statusText}\${text ? ": " + text : ""}\`);
  if (reply) return __replied(response, text, reply, url);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error(\`\${method} \${url} → \${response.status}: expected JSON, got \${JSON.stringify(text.slice(0, 200))}\`);
  }
}

type __ReplySpec = {
  raw?: string;
  headers: [string, string, string][];
  attachment?: string;
  redirect?: string[];
};

// The result record a reply route laid on the response, read back: its JSON
// fields, the raw body's text, each header (as its field's type reads), and
// the attachment's file name.
function __replied(response: Response, text: string, spec: __ReplySpec, url: string): __WireBody {
  // A redirect's Location is a same-origin path, the server's own origin or
  // one the deployable declares: anything else is an open redirect, which
  // fails the run whatever stack answered it.
  if (spec.redirect && response.status >= 300 && response.status < 400) {
    const target = response.headers.get("location") ?? "";
    const own = new URL(url).origin;
    const sameOrigin = target.startsWith("/") && !target.startsWith("//") && !target.startsWith("/\\\\");
    let origin = "";
    try {
      origin = new URL(target).origin;
    } catch {}
    if (!sameOrigin && origin !== own && !spec.redirect.includes(origin))
      throw new Error(\`open redirect: \${url} → \${response.status} Location \${target}\`);
  }
  const record: Record<string, unknown> =
    spec.raw === undefined && text && (response.headers.get("content-type") ?? "").includes("json") ? JSON.parse(text) : {};
  if (spec.raw !== undefined) record[spec.raw] = text;
  for (const [field, header, kind] of spec.headers) {
    const v = response.headers.get(header);
    record[field] = v === null ? null : kind === "number" ? Number(v) : kind === "bool" ? v === "true" : v;
  }
  if (spec.attachment !== undefined) {
    const cd = response.headers.get("content-disposition") ?? "";
    const star = /filename\\*=UTF-8''([^;]+)/.exec(cd);
    const plain = /filename="([^"]*)"/.exec(cd);
    record[spec.attachment] = star ? decodeURIComponent(star[1]) : plain ? plain[1] : null;
  }
  return record;
}`,
  },
  {
    // Query-string append for the one routed shape whose non-path params ride
    // the query string (a paged-run \`queryHandler\`).  Separate from
    // \`__getQuery\` because that one also performs the GET.
    name: "__qs",
    src: `// Append query params to a URL (the paged-run routed handler's non-path args).
function __qs(url: string, params: Record<string, unknown>): string {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v != null) search.set(k, String(v));
  }
  return search.toString().length > 0 ? \`\${url}?\${search}\` : url;
}`,
  },
];

const BEARER_FROM_ENV = "const token = process.env.E2E_BEARER_TOKEN;";

/** A principal's claims as the JSON object the dev-stub header carries —
 *  keyed by declared `user` field name — or `null` for no clause. */
function renderPrincipalClaims(p: TestPrincipalIR | undefined): string {
  if (!p) return "null";
  // A claim name is a `user` field name — always a bare identifier.
  return `{ ${p.claims.map((c) => `${c.name}: ${JSON.stringify(c.value)}`).join(", ")} }`;
}

const DEV_CLAIMS_FROM_ENV = "const claims = process.env.E2E_DEV_CLAIMS;";
const DEV_CLAIMS_FROM_PRINCIPAL =
  "const claims = __principal !== null ? JSON.stringify(__principal) : process.env.E2E_DEV_CLAIMS;";

const AUTH_HEADERS_RETURN = "  return headers;\n}\n\n// ── Test isolation";
const ORG_HEADERS_RETURN =
  "  Object.assign(headers, __orgHeaders);\n  return headers;\n}\n\n// ── Test isolation";
/** The headers a block's \`in { tenant, reason }\` line adds to every request after it. */
const ORG_SLOT = `// The org (and access reason) headers the running block's \`in { … }\` line sets.
let __orgHeaders: Record<string, string> = {};
// The tenant a path-sourced deployable reads from the URL (\`tenant: path\`): every
// request after the block's \`in { tenant }\` line is prefixed with it.
let __orgPath = "";
function __orgFetch(url: string, init?: RequestInit): Promise<Response> {
  if (__orgPath === "") return fetch(url, init);
  const u = new URL(url);
  u.pathname = \`/\${__orgPath}\${u.pathname}\`;
  return fetch(u, init);
}`;

/** The suite's way to a test hook: every backend that serves them, each under
 *  the reset's opt-in (\`TEST_RESET=1\`), token and loopback address. */
function hookHelper(deployables: readonly string[]): string {
  return `const __HOOKED = [${deployables.map((d) => `"${d}"`).join(", ")}];

async function __hook(path: string, what: string, body: unknown): Promise<unknown[]> {
  const token = process.env.${TEST_RESET_TOKEN_ENV} ?? "";
  const answers: unknown[] = [];
  for (const name of __HOOKED) {
    const url = \`\${ENDPOINTS[name]}\${path}\`;
    if (token === "" || !__isLoopbackBase(url)) {
      throw new Error(
        \`\${what} needs the test hook at \${url}: start the backend with ${TEST_RESET_ENV}=1 ${TEST_RESET_TOKEN_ENV}=<secret> and run this suite with ${TEST_RESET_TOKEN_ENV}=<secret> against a loopback address\`,
      );
    }
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "${TEST_RESET_HEADER}": token },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(\`POST \${url} → \${response.status}: \${what} failed\`);
    answers.push(await response.json());
  }
  return answers;
}`;
}

/** The suite's half of the test clock (\`advance <duration>\`). */
function clockHelpers(): string {
  return `// The test clock (\`advance <duration>\`).
// The suite reads the wall clock off performance, not Date: a harness that
// hosts the backend in this process shares Date, which the backend moves.
const __wallNow = (): number => performance.timeOrigin + performance.now();
let __clockMs = 0;

async function __advance(ms: number): Promise<void> {
  await __hook(${JSON.stringify(TEST_CLOCK_PATH)}, "\`advance\`", { ms });
  __clockMs += ms;
}

async function __resetClocks(): Promise<void> {
  // A suite holding no token never moved a clock, so there is nothing to undo.
  if (!process.env.${TEST_RESET_TOKEN_ENV}) return;
  __clockMs = 0;
  await __hook(${JSON.stringify(TEST_CLOCK_PATH)}, "\`advance\`", { reset: true });
}`;
}

/** The suite's half of \`settle\`, \`toPark\` and \`fail send\`. */
function deliveryHelpers(faults: boolean): string {
  const clearFaults = faults
    ? `\n  await __hook(${JSON.stringify(TEST_FAIL_SEND_PATH)}, "\`fail send\`", { clear: true });`
    : "";
  const failSend = faults
    ? `

async function __failSend(records: readonly string[]): Promise<void> {
  await __hook(${JSON.stringify(TEST_FAIL_SEND_PATH)}, "\`fail send\`", { records });
}`
    : "";
  return `// Delivery: \`settle\` waits until every listener has finished or parked.
type __Parked = { type: string; destination: string | null; error: string | null };

async function __settle(): Promise<__Parked[]> {
  const parked: __Parked[] = [];
  // Twice over every backend: one's listener may raise work for another.
  for (let pass = 0; pass < 2; pass++) {
    for (const answer of await __hook(${JSON.stringify(TEST_SETTLE_PATH)}, "\`settle\`", {})) {
      const { settled, parked: rows } = answer as { settled: boolean; parked: __Parked[] };
      if (!settled) throw new Error("settle: a listener was still running after 30s");
      parked.push(...rows);
    }
  }
  return parked;
}

async function __settled(): Promise<void> {
  const parked = await __settle();
  if (parked.length === 0) return;
  const rows = parked.map((p) => \`\${p.type} → \${p.destination ?? "?"}: \${p.error}\`);
  throw new Error(\`settle: a listener parked (\${rows.join("; ")})\`);
}${failSend}

async function __resetDelivery(): Promise<void> {
  if (!process.env.${TEST_RESET_TOKEN_ENV}) return;${clearFaults}
  // Report only what parks from here on.
  await __hook(${JSON.stringify(TEST_SETTLE_PATH)}, "\`settle\`", { forget: true });
}`;
}

/** The running block's principal slot — emitted only for a suite that
 *  declares an `as { … }` principal. */
const PRINCIPAL_SLOT = `// The claims the running block's \`as { … }\` principal sets over the dev-stub
// identity (keyed by declared \`user\` field), or null when it declares none —
// then \`E2E_DEV_CLAIMS\` applies.  Every dev-stub verifier merges the header
// over its built-in identity, so a block asserts what a SECOND principal sees.
let __principal: Record<string, unknown> | null = null;`;
/** Under sign-in a block's principal is the token `ddd conform --suite` minted
 *  for exactly its claims, found by the claims' JSON with keys in code-unit
 *  order (\`e2ePrincipalKey\`).  A block whose principal has no token fails
 *  here, loudly, rather than running as someone else. */
const PRINCIPAL_TOKEN = `// A block's \`as { … }\` principal under sign-in: the token minted for its claims.
// \`E2E_PRINCIPAL_TOKENS\` is a JSON map from the claims (keys in code-unit
// order) to a bearer token; \`ddd conform --suite\` builds it from the claims
// the model's blocks declare.
function __principalToken(p: Record<string, unknown>): string {
  const key = JSON.stringify(
    Object.fromEntries(Object.entries(p).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  );
  const raw = process.env.E2E_PRINCIPAL_TOKENS;
  const token = raw ? (JSON.parse(raw) as Record<string, string>)[key] : undefined;
  if (!token) {
    throw new Error(
      \`no token for the principal \${key}: run this suite through \\\`ddd conform --suite\\\`, or set E2E_PRINCIPAL_TOKENS to a JSON map from those claims to a bearer token\`,
    );
  }
  return token;
}`;
/** `e2ePrincipalKey`'s spelling: the claims as JSON, keys in code-unit order. */
function principalKey(claims: Record<string, unknown>): string {
  return JSON.stringify(
    Object.fromEntries(Object.entries(claims).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  );
}

interface PrincipalSignIns {
  /** Claims key → the dev-realm user carrying every one of those claims. */
  users: Record<string, DevIdpUser>;
  available: DevIdpUser[];
}

/** Each `as { … }` principal of the suite with the first dev-realm user whose
 *  token carries all the claims it names.  `demo` comes first in the realm, so
 *  a principal it satisfies signs in as it. */
function principalSignIns(tests: readonly TestE2EIR[], available: DevIdpUser[]): PrincipalSignIns {
  const users: Record<string, DevIdpUser> = {};
  const principals = tests.flatMap((t) => [
    ...(t.principal ? [t.principal] : []),
    ...t.statements.flatMap((s) => (s.kind === "principal" ? [s.principal] : [])),
  ]);
  for (const principal of principals) {
    const claims = Object.fromEntries(principal.claims.map((c) => [c.name, c.value]));
    const match = available.find((u) =>
      Object.entries(claims).every(([name, value]) => {
        const carried = u.claims[name];
        if (!carried) return false;
        const wanted = (Array.isArray(value) ? value : [value]).map(String);
        return wanted.length === carried.length && wanted.every((w) => carried.includes(w));
      }),
    );
    if (match) users[principalKey(claims)] = match;
  }
  return { users, available };
}

const PRINCIPAL_TOKEN_DEV_IDP = `// A block's \`as { … }\` principal under sign-in: the token of the dev-realm
// user carrying those claims.  \`E2E_PRINCIPAL_TOKENS\` (a JSON map from the
// claims, keys in code-unit order, to a bearer token) wins when it is set.
function __principalToken(p: Record<string, unknown>): string {
  const key = JSON.stringify(
    Object.fromEntries(Object.entries(p).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  );
  const raw = process.env.E2E_PRINCIPAL_TOKENS;
  const token = raw ? (JSON.parse(raw) as Record<string, string>)[key] : __principalTokens[key];
  if (!token) {
    const users = __DEV_IDP_USERS.join("\\n  ");
    throw new Error(
      \`no token for the principal \${key}: no dev-realm user carries those claims. The users:\\n  \${users}\\nSet E2E_PRINCIPAL_TOKENS to a JSON map from the claims to a bearer token.\`,
    );
  }
  return token;
}`;
const BEARER_FROM_ENV_OR_DEV_IDP = "const token = process.env.E2E_BEARER_TOKEN || __devIdpBearer;";

/** The suite's own bearer token, minted from the compose stack's bundled dev
 *  IdP by password grant (the realm's seeded `demo`/`demo` user), so the suite
 *  runs against `docker compose up` with nothing exported first.
 *
 *  It stands aside whenever the caller chose a principal: an explicit
 *  `E2E_BEARER_TOKEN` wins, `E2E_DEV_CLAIMS` means a dev-stub target (the
 *  playground preview), and `E2E_DEV_IDP=off` opts out outright.  A realm that
 *  is still importing answers 404/connection-refused for a few seconds after
 *  `up`, hence the short retry; the failure names the remedies. */
function renderDevIdpBearerWithSignIns(src: DevIdpTokenSource, signIns: PrincipalSignIns): string {
  const users = signIns
    ? `
// Who the realm holds, and which of them each \`as { … }\` principal is.
const __DEV_IDP_USERS: string[] = ${JSON.stringify(
        signIns.available.map((u) => `${u.username} ${JSON.stringify(u.claims)}`),
      )};
const __PRINCIPAL_USERS: Record<string, { username: string; password: string }> = ${JSON.stringify(
        Object.fromEntries(
          Object.entries(signIns.users).map(([key, u]) => [
            key,
            { username: u.username, password: u.password },
          ]),
        ),
      )};
const __principalTokens: Record<string, string> = {};`
    : "";
  const mintPrincipals = signIns
    ? `
  if (!process.env.E2E_PRINCIPAL_TOKENS && process.env.E2E_DEV_IDP !== "off") {
    for (const [key, user] of Object.entries(__PRINCIPAL_USERS)) {
      __principalTokens[key] ??= await __mintToken(user.username, user.password);
    }
  }`
    : "";
  return `// Bearer token minted from the bundled dev IdP (docker-compose \`keycloak\`).
const __DEV_IDP_TOKEN_URL = process.env.E2E_OIDC_TOKEN_URL ?? ${JSON.stringify(src.tokenUrl)};
const __DEV_IDP_CLIENT_ID = process.env.E2E_OIDC_CLIENT_ID ?? ${JSON.stringify(src.clientId)};
let __devIdpBearer = "";${users}

async function __ensureBearer(): Promise<void> {${mintPrincipals}
  if (__devIdpBearer !== "") return;
  if (process.env.E2E_BEARER_TOKEN || process.env.E2E_DEV_CLAIMS) return;
  if (process.env.E2E_DEV_IDP === "off") return;
  __devIdpBearer = await __mintToken(
    process.env.E2E_OIDC_USERNAME ?? "demo",
    process.env.E2E_OIDC_PASSWORD ?? "demo",
  );
}

async function __mintToken(username: string, password: string): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "password",
    client_id: __DEV_IDP_CLIENT_ID,
    username,
    password,
    scope: "openid",
  });
  let last = "";
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const response = await fetch(__DEV_IDP_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      const text = await response.text();
      if (response.ok) {
        const token = (JSON.parse(text) as { access_token?: string }).access_token;
        if (token) return token;
        last = "the token response carried no access_token";
        break;
      }
      last = \`\${response.status} \${text.slice(0, 200)}\`;
      // A 4xx other than 404 is a wrong client/user, not a realm still loading.
      if (response.status !== 404 && response.status < 500) break;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    [
      \`Could not mint a bearer token from the dev IdP at \${__DEV_IDP_TOKEN_URL}: \${last}\`,
      "Start the stack first (docker compose up -d) and give Keycloak a few seconds to",
      "import its realm, or pass a token yourself with E2E_BEARER_TOKEN=<jwt>.",
    ].join("\\n"),
  );
}`;
}

function renderDevIdpBearer(src: DevIdpTokenSource): string {
  return `// Bearer token minted from the bundled dev IdP (docker-compose \`keycloak\`).
const __DEV_IDP_TOKEN_URL = process.env.E2E_OIDC_TOKEN_URL ?? ${JSON.stringify(src.tokenUrl)};
const __DEV_IDP_CLIENT_ID = process.env.E2E_OIDC_CLIENT_ID ?? ${JSON.stringify(src.clientId)};
let __devIdpBearer = "";

async function __ensureBearer(): Promise<void> {
  if (__devIdpBearer !== "") return;
  if (process.env.E2E_BEARER_TOKEN || process.env.E2E_DEV_CLAIMS) return;
  if (process.env.E2E_DEV_IDP === "off") return;
  const body = new URLSearchParams({
    grant_type: "password",
    client_id: __DEV_IDP_CLIENT_ID,
    username: process.env.E2E_OIDC_USERNAME ?? "demo",
    password: process.env.E2E_OIDC_PASSWORD ?? "demo",
    scope: "openid",
  });
  let last = "";
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const response = await fetch(__DEV_IDP_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      const text = await response.text();
      if (response.ok) {
        const token = (JSON.parse(text) as { access_token?: string }).access_token;
        if (token) {
          __devIdpBearer = token;
          return;
        }
        last = "the token response carried no access_token";
        break;
      }
      last = \`\${response.status} \${text.slice(0, 200)}\`;
      // A 4xx other than 404 is a wrong client/user, not a realm still loading.
      if (response.status !== 404 && response.status < 500) break;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    [
      \`Could not mint a bearer token from the dev IdP at \${__DEV_IDP_TOKEN_URL}: \${last}\`,
      "Start the stack first (docker compose up -d) and give Keycloak a few seconds to",
      "import its realm, or pass a token yourself with E2E_BEARER_TOKEN=<jwt>.",
    ].join("\\n"),
  );
}`;
}

const E2E_HELPERS = `
// The parsed JSON body of one generated call.  A generated assertion reads
// DECLARED wire fields straight off it (\`read.code\`, \`page.items[0].total\`),
// and this project has no DTO types to import — the wire schemas live inside
// the backend project, which the suite deliberately does not depend on (it
// talks HTTP to a RUNNING service, possibly a different backend than the one
// the types would come from).  So the JSON boundary is typed once, here, with
// a name that says what it is.  Typing it \`unknown\` instead made EVERY emitted
// assertion a \`TS18046: 'x' is of type 'unknown'\` error — the emitted \`e2e/\`
// project did not type-check for any system, which nothing noticed because
// nothing compiled it.
// biome-ignore lint/suspicious/noExplicitAny: the boundary of an untyped JSON wire; narrowing it would require importing the backend's DTOs, which is exactly the coupling this suite avoids.
type __WireBody = any;

// When the target system requires auth, every request must carry a principal
// or the backend rejects it 401 before the assertion's real path
// (create/validation/not-found) is ever reached.  The harness stays
// provider-agnostic and supports both auth modes:
//   • OIDC systems — forward a JWT from \`E2E_BEARER_TOKEN\` (the runner mints it).
//   • dev-stub systems (no \`auth {}\` block) — inject \`${RUNTIME_HEADERS.devClaims}\`, a
//     base64-encoded JSON of principal claims (keyed by declared \`user\` field,
//     e.g. \`{"tenantId":"acme","role":"agent"}\`), which every backend's dev-stub
//     verifier merges over its built-in identity.  This is the exact mechanism
//     the tenancy-e2e isolation harness uses.  \`E2E_DEV_CLAIMS\` is the raw JSON;
//     an unset/empty value sends no header (auth-less systems ignore it anyway).
function __authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const token = process.env.E2E_BEARER_TOKEN;
  if (token) headers.authorization = \`Bearer \${token}\`;
  const claims = process.env.E2E_DEV_CLAIMS;
  if (claims) headers["${RUNTIME_HEADERS.devClaims}"] = Buffer.from(claims).toString("base64");
  return headers;
}

// ── Test isolation ─────────────────────────────────────────────────────────
// This suite drives a REAL database through a RUNNING backend, so without a
// reset between blocks it is not idempotent: an exact count assertion is
// green on a fresh database and red on the second run of the same one, and
// every \`it()\` is coupled to the blocks that ran before it.  A per-test
// TRANSACTION cannot close that — the suite talks HTTP to a separate process,
// so it has no transaction to share — so each block instead asks the backend
// to put its own state back.
//
// SAFETY.  The reset truncates every table, so it never fires unless BOTH
// ends opted in on purpose.  Three gates:
//
//   • here — the request is only SENT when this suite was handed the reset
//     token (\`${RUNTIME_ENV.testResetToken}\`) AND the target is a loopback address.
//     Without the token the suite warns once and runs against SHARED state;
//     pointing it at a deployed environment
//     (\`E2E_<DEPLOYABLE>_BASE=https://staging.example.com\`) disables it by
//     construction, with deliberately NO remote override.
//
//   • on the backend — the route is served only with an explicit
//     \`${RUNTIME_ENV.testReset}=1\` AND the same \`${RUNTIME_ENV.testResetToken}\`, and refuses
//     (403) a request whose \`${RUNTIME_HEADERS.testResetToken}\` header does not carry it.
//     Neither the generated docker-compose.yml nor any dev profile turns it on.
//
// \`E2E_RESET=off\` turns it off entirely, for a suite whose blocks are written
// to accumulate on purpose.
const __RESET_PATH = ${JSON.stringify(TEST_RESET_PATH)};
const __RESET_HEADER = ${JSON.stringify(TEST_RESET_HEADER)};

function __isLoopbackBase(base: string): boolean {
  let host: string;
  try {
    host = new URL(base).hostname.toLowerCase();
  } catch {
    // Not a URL this can reason about — treat as remote and reset nothing.
    return false;
  }
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  // \`URL.hostname\` KEEPS the brackets on an IPv6 literal (and normalizes the
  // long form, so \`[0:0:0:0:0:0:0:1]\` already arrives as \`[::1]\`); strip them
  // anyway so this does not rest on that normalization.
  if (host.replace(/^\\[|\\]$/g, "") === "::1") return true;
  // The whole 127.0.0.0/8 block, not just 127.0.0.1.
  return /^127\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}$/.test(host);
}

// Bases already reset in this process, for the default per-file mode.
const __resetOnce = new Set<string>();
// Bases that answered 404 — warned about once, then left alone.
const __resetUnavailable = new Set<string>();
// Whether the "no reset token, shared state" warning has printed.
let __resetTokenWarned = false;

/** Print a warning without ever being the reason a suite fails.
 *
 *  Two hosts, two different gaps, both measured:
 *
 *    • under vitest, \`console\` output from a PASSING test is swallowed by the
 *      default reporter — and this warning prints exactly when the suite goes
 *      on to pass — so \`process.stderr\` is tried first;
 *    • under a harness that evaluates this file with a partial \`process\` shim,
 *      \`process.stderr\` is UNDEFINED, and reaching for \`.write\` on it threw
 *      "Cannot read properties of undefined" out of the reset and took 59 cases
 *      down with it.
 *
 *  So: try stderr, fall back to console, and swallow anything either throws.
 *  A diagnostic must never become the fault it was describing. */
function __warnOnce(message: string): void {
  try {
    const err = typeof process !== "undefined" ? process.stderr : undefined;
    if (err && typeof err.write === "function") {
      err.write(message);
      return;
    }
  } catch {
    // fall through to console
  }
  try {
    console.warn(message);
  } catch {
    // nowhere left to print — still not a reason to fail the suite
  }
}

/** Put the target back to its just-migrated-and-seeded state.
 *
 *  Only when this suite holds \`${TEST_RESET_TOKEN_ENV}\` (and the target is
 *  loopback); otherwise it warns once and resets nothing.
 *
 *  \`E2E_RESET\` picks WHEN:
 *
 *    per-file  (default)  once per target, before the first test that uses it
 *    per-test             before every test
 *    off                  never
 *
 *  The default is per-FILE because per-test changes what a \`test e2e\` block
 *  MEANS.  A block is free to build on rows an earlier block created — several
 *  do on purpose, one of them named "the second … beside the first" — and
 *  resetting between them turns those into failures.  Per-file is what the
 *  finding actually asks for: the suite starts from the same state every run,
 *  so a second \`npm test\` against the same stack behaves exactly like the
 *  first, and nothing that passed before stops passing.
 *
 *  \`per-test\` is the stronger contract — each block sees only the rows it
 *  creates, so a count assertion no longer depends on block ORDER — and is
 *  worth opting into for a suite written that way.  It costs one extra round
 *  trip per block (measured: median 6.0 ms against a local Postgres). */
async function __resetState(base: string): Promise<void> {
  const mode = process.env.E2E_RESET ?? "per-file";
  if (mode === "off") return;
  if (mode !== "per-test" && __resetOnce.has(base)) return;
  if (!__isLoopbackBase(base)) return;
  // Opt-in: no token, no reset — never truncate a stack nobody pointed this
  // suite at on purpose (finding H-30 erased a dev database exactly so).
  const token = process.env.${TEST_RESET_TOKEN_ENV} ?? "";
  if (token === "") {
    if (!__resetTokenWarned) {
      __resetTokenWarned = true;
      __warnOnce(
        [
          "",
          "[e2e] No state reset: ${TEST_RESET_TOKEN_ENV} is not set — these tests SHARE a database.",
          "      They are green on a fresh one and can fail on a re-run.",
          "      The reset TRUNCATES EVERY TABLE of the target, so it is opt-in. To use it",
          "      against a THROWAWAY stack, start each backend with",
          "        ${TEST_RESET_ENV}=1 ${TEST_RESET_TOKEN_ENV}=<secret>",
          "      and run this suite with ${TEST_RESET_TOKEN_ENV}=<secret>. Otherwise use a",
          "      fresh database per run:",
          "        docker compose down -v && docker compose up --build -d",
          "",
        ].join("\\n"),
      );
    }
    return;
  }
  __resetOnce.add(base);
  const url = \`\${base}\${__RESET_PATH}\`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { ...__authHeaders(), [__RESET_HEADER]: token },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(\`E2E state reset could not reach \${url}: \${message}\`);
  }
  if (response.ok) return;
  const detail = await response.text().catch(() => "");
  if (response.status === 404) {
    // NOT fatal: the suite holds a token but this backend was not started with
    // the reset switched on (it answers 404 having touched nothing).  Degrade
    // to shared state and SAY SO once, rather than surfacing it later as a
    // bare \`expected 6 to be 2\` in whichever block happened to count rows.
    if (!__resetUnavailable.has(base)) {
      __resetUnavailable.add(base);
      __warnOnce(
        [
          "",
          \`[e2e] No state reset at \${base} (404) — these tests SHARE a database.\`,
          "      They are green on a fresh one and can fail on a re-run.",
          "      Enable it by starting the backend with ${TEST_RESET_ENV}=1 and the same",
          "      ${TEST_RESET_TOKEN_ENV}. Otherwise use a fresh database per run:",
          "        docker compose down -v && docker compose up --build -d",
          "",
        ].join("\\n"),
      );
    }
    return;
  }
  // Anything else IS a fault the author has to see — a 500 from the truncate,
  // a proxy in the way — and silently carrying on would hide it.
  throw new Error(
    [
      \`E2E state reset failed: POST \${url} → \${response.status}\${detail ? ": " + detail.slice(0, 200) : ""}\`,
      "",
      response.status === 403
        ? "The backend refused the token: ${TEST_RESET_TOKEN_ENV} here must equal the one the backend was started with."
        : "",
      "Without it this suite is NOT idempotent — it passes on a fresh database",
      "and fails on the second run of the same one, because every test shares",
      "state with the tests before it.",
      "",
      "Otherwise: run against a FRESH database each time (docker compose down -v),",
      "or set E2E_RESET=off to accept shared state and write assertions that",
      "tolerate it.",
    ]
      .filter(Boolean)
      .join("\\n"),
  );
}
`;

/** The request helpers most test calls go through.  A suite carries the ones its
 *  tests call, so an emitted helper is never dead code.  In dependency order from
 *  the end: `__getQuery` calls `__get`. */
const E2E_REQUEST_HELPERS: ReadonlyArray<{ name: string; src: string }> = [
  {
    name: "__post",
    src: `async function __post(url: string, body: unknown): Promise<__WireBody> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...__authHeaders() },
    body: JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  // Check the status BEFORE parsing: a 404 (or any error) often carries a
  // non-JSON body (e.g. Hono's "404 Not Found"), and parsing it first would
  // mask the real status behind an opaque "JSON Parse error".
  if (!response.ok) throw new Error(\`POST \${url} → \${response.status} \${response.statusText}\${text ? ": " + text : ""}\`);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error(\`POST \${url} → \${response.status}: expected JSON, got \${JSON.stringify(text.slice(0, 200))}\`);
  }
}`,
  },
  {
    name: "__get",
    src: `async function __get(url: string): Promise<__WireBody> {
  const response = await fetch(url, { headers: __authHeaders() });
  const text = await response.text();
  if (!response.ok) throw new Error(\`GET \${url} → \${response.status} \${response.statusText}\${text ? ": " + text : ""}\`);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error(\`GET \${url} → \${response.status}: expected JSON, got \${JSON.stringify(text.slice(0, 200))}\`);
  }
}`,
  },
  {
    name: "__getQuery",
    src: `async function __getQuery(url: string, params: Record<string, unknown>): Promise<__WireBody> {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v != null) search.set(k, String(v));
  }
  const full = search.toString().length > 0 ? \`\${url}?\${search}\` : url;
  return __get(full);
}`,
  },
  {
    // The rows of every page of a list read.
    name: "__getRows",
    src: `async function __getRows(url: string): Promise<__WireBody> {
  const first = await __get(url);
  const rows = [...first.items];
  for (let page = 2; page <= first.totalPages; page++) {
    rows.push(...(await __get(\`\${url}\${url.includes("?") ? "&" : "?"}page=\${page}\`)).items);
  }
  return rows;
}`,
  },
];
