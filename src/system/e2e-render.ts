import { nullishOperand } from "../generator/_expr/coalesce.js";
import { groupedOperand, groupedOperands } from "../generator/_expr/grouping.js";
import { FRONTEND_DECIMAL } from "../generator/_expr/js-decimal.js";
import { jsIntrinsicRenderers } from "../generator/_expr/js-intrinsics.js";
import { isDescendingSort } from "../generator/typescript/render-expr.js";
import { CACHE_STATUS_HEADER } from "../ir/plan/cache.js";
import {
  E2E_IF_MATCH,
  type E2eCall,
  type E2eOperation,
  type E2eParam,
  e2eCallOf,
  e2eCallsIn,
  e2eOperationOf,
  e2eOperations,
} from "../ir/plan/e2e-calls.js";
import { seededOrgId, tenantSourceOf } from "../ir/plan/tenant-source.js";
import { advancesTime } from "../ir/plan/test-clock.js";
import { failedRecords, failsSends, settlesDelivery } from "../ir/plan/test-delivery.js";
import { servesSeatMember } from "../ir/plan/test-members.js";
import { e2ePrincipalsOfTest, memberRoleOf, tokenPrincipal } from "../ir/plan/test-principal.js";
import type {
  BoundedContextIR,
  DeclaredSystemIR,
  DeployableIR,
  ExprIR,
  Platform,
  SubdomainIR,
  SystemIR,
  TestE2EIR,
  TestPrincipalIR,
  TestStmtIR,
  TypeIR,
} from "../ir/types/loom-ir.js";
import { type RouteReplyPlan, routeFormBody, routeReplyPlan } from "../ir/util/routed-handler.js";
import { deployableView } from "../ir/util/tenancy-view.js";
import { walkExprDeep } from "../ir/util/walk.js";
import { platformFor } from "../platform/registry.js";
import { intrinsicKey } from "../util/intrinsics.js";
import { escapeTsIdent } from "../util/naming.js";
import {
  ACCESS_REASON_HEADER,
  CURRENT_TENANT_HEADER,
  INVITE_EMAIL_CLAIM,
} from "../util/principal.js";
import { RUNTIME_ENV, RUNTIME_HEADERS } from "../util/runtime-wire-names.js";
import { DURATION_UNIT_MS } from "../util/temporal.js";
import {
  TEST_CLOCK_PATH,
  TEST_FAIL_SEND_PATH,
  TEST_MEMBER_PATH,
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
// A body calls an api the deployable serves by name, one operation per written
// route, its arguments named after the values the route parses:
//
//   SalesApi.createOrder(code: "A-1")       → POST /api/orders           {"code":"A-1"}
//   SalesApi.shipOrder(id: o.id, carrier: c) → POST /api/orders/{id}/ship {"carrier":…}
//   SalesApi.listOrders(page: 2)            → GET  /api/orders?page=2
//
// `src/ir/plan/e2e-calls.ts` resolves the call to its operation, for the checks
// and for this renderer alike; each argument goes where the operation says it
// rides (path, query, header, body).  `ifMatch: v` sends the `If-Match` header.
//
// Each call awaits, parses JSON, and returns the response.  An `expect`
// statement maps directly to vitest `expect(<expr>).toBe(true)`.
// ---------------------------------------------------------------------------

interface RenderCtx {
  sys: DeclaredSystemIR;
  deployable: DeployableIR;
  /** The operations this deployable answers, over the apis it serves. */
  operations: readonly E2eOperation[];
  /** Locals introduced by `let`. */
  locals: Set<string>;
  /** `let` names that are actually referenced later in the test body.
   *  A `let` whose binding is unused emits as a bare expression so the
   *  generated test doesn't carry a dead `const` (Biome's noUnusedVariables). */
  usedLetNames: Set<string>;
  /** Some block of the suite declares an `as { … }` principal, so every
   *  block sets the `__principal` slot (its own, or null). */
  principals?: boolean;
  /** The system as the block's backend sees it: its one tenancy. */
  view: SystemIR;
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
  // The backends that keep the memberships some `as { role: … }` clause names.
  const seated = sys.deployables
    .filter((d) => carriesTestHooks(d) && servesSeatMember(deployableView(sys, d), d.contextNames))
    .map((d) => serviceSlug(d.name));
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
  const answered = new Map<string, readonly E2eOperation[]>();
  const operationsOf = (d: DeployableIR): readonly E2eOperation[] => {
    const known = answered.get(d.name);
    if (known) return known;
    const own = e2eOperations(d, sys.apis, collectContextsFor(d, modulesByName));
    answered.set(d.name, own);
    return own;
  };
  const testLines: string[] = [];
  testLines.push(`describe(${JSON.stringify(`${sys.name} e2e`)}, () => {`);
  for (const t of apiTests) {
    const declared = sys.deployables.find((x) => x.name === t.deployableName);
    if (!declared) continue;
    // Multi-backend replay: the block runs against every backend that answers
    // all of its calls (it serves the named apis and hosts the contexts behind
    // them), not just the named one.  That catches behavioral divergences the
    // OpenAPI parity check cannot see.  The named deployable is always
    // included; a frontend never is.
    // Another tenancy's backend has neither the tenants nor the claims the block
    // names, so a block about shared data stays in its target's tenancy too.
    const tenancy = deployableView(sys, declared).tenancy?.registryName;
    const peers = sys.deployables.filter(
      (d) => deployableView(sys, d).tenancy?.registryName === tenancy,
    );
    const replay = compatibleBackends(
      e2eCallsIn(t.statements, sys.apis),
      peers,
      operationsOf,
      declared,
    );
    // A block that uses a test hook replays only where the hooks are served.
    const hooked = advancesTime(t.statements) || actsOnDelivery(t.statements);
    const compatible = hooked ? replay.filter(carriesTestHooks) : replay;
    for (const d of compatible) {
      const ctx: RenderCtx = {
        sys,
        view: deployableView(sys, d),
        deployable: d,
        operations: operationsOf(d),
        locals: new Set(),
        usedLetNames: collectUsedLetNames(t.statements),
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
    principals && sys.auth && devIdp?.users
      ? principalSignIns(sys, apiTests, devIdp.users)
      : undefined;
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
  if (moves || delivers || seated.length > 0) {
    const hooked = sys.deployables.filter(carriesTestHooks).map((d) => serviceSlug(d.name));
    lines.push(hookHelper(hooked));
    lines.push("");
    if (moves) {
      lines.push(clockHelpers());
      lines.push("");
    }
    if (seated.length > 0) {
      lines.push(memberHelper(seated));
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
  if (ctx.principals) out.push(`  __principal = ${renderPrincipalClaims(t.principal, ctx)};`);
  if (ctx.tenantContexts) out.push(`  __orgHeaders = {};`, `  __orgPath = "";`);
  out.push(`  await __resetState(base);`);
  if (ctx.moves) out.push(`  await __resetClocks();`);
  if (ctx.delivers) out.push(`  await __resetDelivery();`);
  out.push(...seatMember(t.principal, ctx).map((l) => `  ${l}`));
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

/** Every backend that answers all of `calls`, in declaration order, and the
 *  `declared` one in any case: a block that makes no call still runs somewhere. */
function compatibleBackends(
  calls: readonly E2eCall[],
  deployables: readonly DeployableIR[],
  operationsOf: (d: DeployableIR) => readonly E2eOperation[],
  declared: DeployableIR,
): DeployableIR[] {
  const out = deployables.filter(
    (d) =>
      isBackendPlatform(d.platform) &&
      calls.every((c) => e2eOperationOf(c, operationsOf(d)) !== undefined),
  );
  return out.some((d) => d.name === declared.name) ? out : [...out, declared];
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
    // Drop the `const <name> =` binding when nothing in the test body
    // references it — `let o = SalesApi.createOrder(…)` as a bare seed line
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
    const seat = seatMember(s.principal, ctx).map((l) => `\n${l}`);
    return `__principal = ${renderPrincipalClaims(s.principal, ctx)};${reset}${seat.join("")}`;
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

/** `expect(SalesApi.getOrderById(id: o.id)).toBeCached()` — re-issue the by-id
 *  read and assert its cache status (`hit`; `.not.` — `miss`).  The subject is
 *  such a read by `loom.cached-subject-invalid`'s guarantee. */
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
  const call = e2eCallOf(subject, ctx.sys.apis);
  if (!call) throw new Error("e2e: toBeCached() needs a by-id api read");
  const { target } = requestOf(call, ctx);
  return `expect(await __cacheStatus(${target})).toBe(${JSON.stringify(negate ? "miss" : "hit")});`;
}

// ---------------------------------------------------------------------------
// Expressions — most are inert, but a call on an api becomes a typed
// fetch + await + JSON parse expression.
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
  const apiCall = e2eCallOf(e, ctx.sys.apis);
  if (apiCall) return renderApiCall(apiCall, ctx);

  switch (e.kind) {
    case "literal":
      return renderLiteral(e.lit, e.value, ctx.moves);
    case "ref":
      // An enum's value crosses the wire as its name.
      if (e.refKind === "enum-value") return JSON.stringify(e.name);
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
 *  `SalesApi.getOrderById(id: o.id).placedAt` rendered `await __get(…).placedAt` —
 *  which reads `.placedAt` off the PROMISE (always `undefined`) and leaves the
 *  request in flight, so the assertion compares undefined and the late response
 *  lands after the test's database has closed.  An inline call as a receiver is
 *  ordinary `.ddd` (`expect(SalesApi.getCustomerById(id: c.id).name).toBe(…)`), so the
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
  // response field is `z.string()` too.  A bare literal would put a JSON NUMBER
  // in the request body, which every backend rejects with 422.  Quoting also makes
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

interface SentValue {
  readonly name: string;
  readonly expr: string;
  readonly list?: boolean;
}

/** The request a call sends, each argument where its operation reads it. */
function requestOf(
  call: E2eCall,
  ctx: RenderCtx,
): {
  readonly op: E2eOperation;
  /** The URL expression, query string included. */
  readonly target: string;
  readonly url: string;
  readonly sent: (source: E2eParam["source"]) => readonly SentValue[];
  readonly ifMatch?: string;
} {
  const spelled = `${call.api}.${call.operation}`;
  const op = e2eOperationOf(call, ctx.operations);
  if (!op) {
    throw new Error(`e2e: '${spelled}' names no operation '${ctx.deployable.name}' answers`);
  }
  let ifMatch: string | undefined;
  const values = call.args.flatMap((arg, i) => {
    const name = call.argNames[i];
    const expr = renderE2EExpr(arg, ctx);
    const param = op.params.find((p) => p.name === name);
    if (!param && name === E2E_IF_MATCH) {
      ifMatch = expr;
      return [];
    }
    if (!param) throw new Error(`e2e: '${spelled}' takes no argument '${name ?? i + 1}'`);
    const kind = param.type.kind === "optional" ? param.type.inner.kind : param.type.kind;
    return [{ name: param.wire, expr, source: param.source, list: kind === "array" }];
  });
  const sent = (source: E2eParam["source"]): SentValue[] =>
    values.filter((v) => v.source === source);
  // An id is a UUID, which a path carries as it is; any other value is escaped.
  const path = op.params
    .filter((p) => p.source === "path")
    .reduce((path, p) => {
      const value = values.find((v) => v.name === p.wire)?.expr;
      if (value === undefined) return path;
      const segment = p.type.kind === "id" ? value : `encodeURIComponent(String(${value}))`;
      return path.replace(`{${p.wire}}`, `\${${segment}}`);
    }, op.path);
  const url = `\`\${base}${path}\``;
  const query = sent("query");
  return {
    op,
    url,
    target: query.length > 0 ? withQuery(url, query) : url,
    sent,
    ...(ifMatch !== undefined ? { ifMatch } : {}),
  };
}

const objectOf = (values: readonly SentValue[]): string =>
  values.length === 0
    ? "{}"
    : `{ ${values.map((v) => `${/^[A-Za-z_$][\w$]*$/.test(v.name) ? v.name : JSON.stringify(v.name)}: ${v.expr}`).join(", ")} }`;

/** The URL with its query string.  A list rides one key per element. */
const withQuery = (url: string, query: readonly SentValue[]): string =>
  `${query.some((v) => v.list) ? "__qsList" : "__qs"}(${url}, ${objectOf(query)})`;

/** Emit the request a call sends. */
function renderApiCall(call: E2eCall, ctx: RenderCtx): string {
  const { op, url, target, sent, ifMatch } = requestOf(call, ctx);
  const method = JSON.stringify(op.method);
  // A `send` route's binding block: header fields ride their headers (named
  // by their wire names), a raw-body field is the whole body, sent as the
  // UTF-8 bytes of its text, and form fields and parts are a form body.
  const headers = [
    ...sent("header"),
    ...(ifMatch !== undefined && op.method !== "POST" && op.method !== "DELETE"
      ? [{ name: "if-match", expr: `\`"\${${ifMatch}}"\`` }]
      : []),
  ];
  const body = sent("body");
  const raw = sent("raw-body")[0];
  const form = op.routed && routeFormBody(op.routed.route);
  // A route with a reply block answers the result record laid on the
  // response; the call reads it back into the record (`__replied`).
  const replyPlan = op.routed && routeReplyPlan(op.routed.route, op.routed.handler, op.context);
  if (headers.length > 0 || raw || form || replyPlan) {
    const quoted = (vs: readonly SentValue[]): string =>
      vs.length === 0
        ? "{}"
        : `{ ${vs.map((v) => `${JSON.stringify(v.name)}: ${v.expr}`).join(", ")} }`;
    const payload = raw
      ? `{ raw: ${raw.expr} }`
      : form === "multipart"
        ? `{ multipart: ${quoted(sent("form"))}, files: ${quoted(sent("part"))} }`
        : form
          ? `{ form: ${quoted(sent("form"))} }`
          : body.length > 0
            ? `{ json: ${objectOf(body)} }`
            : "{}";
    const { status } = op.answer;
    const args = [
      method,
      target,
      quoted(headers),
      payload,
      ...(replyPlan
        ? [
            e2eReplySpec(
              replyPlan,
              status >= 300 && status < 400 ? ctx.deployable.origins : undefined,
            ),
          ]
        : []),
    ];
    return `await __boundRoute(${args.join(", ")})`;
  }
  if (op.method === "GET") {
    const query = sent("query");
    const read =
      query.length === 0
        ? `__get(${url})`
        : query.some((v) => v.list)
          ? `__get(${withQuery(url, query)})`
          : `__getQuery(${url}, ${objectOf(query)})`;
    return op.rowsOnly ? `await __asPage(${read})` : `await ${read}`;
  }
  if (op.method === "POST" && (op.sendsRecord || body.length > 0 || ifMatch !== undefined)) {
    return ifMatch !== undefined
      ? `await __postIfMatch(${target}, ${objectOf(body)}, ${ifMatch})`
      : `await __post(${target}, ${objectOf(body)})`;
  }
  if (op.method === "DELETE" && op.answer.body === "none") {
    return ifMatch !== undefined
      ? `await __delete(${target}, ${ifMatch})`
      : `await __delete(${target})`;
  }
  return body.length > 0
    ? `await __route(${method}, ${target}, ${objectOf(body)})`
    : `await __route(${method}, ${target})`;
}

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
    // `SalesApi.updateOrder(…, ifMatch: v)` — the operation POST with the optimistic-concurrency precondition.  The version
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
    // `expect(SalesApi.getOrderById(id: …)).toBeCached()` — the by-id read's cache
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
    // A list a frozen target reads whole, as the page a live one answers.
    name: "__asPage",
    src: `async function __asPage(read: Promise<__WireBody>): Promise<__WireBody> {
  const rows = await read;
  if (!Array.isArray(rows)) return rows;
  return { items: rows, page: 1, pageSize: rows.length, total: rows.length, totalPages: 1 };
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
  {
    name: "__qsList",
    src: `// Append query params to a URL, a list as one key per element.
function __qsList(url: string, params: Record<string, unknown>): string {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    for (const x of Array.isArray(v) ? v : [v]) {
      if (x != null) search.append(k, String(x));
    }
  }
  return search.toString().length > 0 ? \`\${url}?\${search}\` : url;
}`,
  },
];

const BEARER_FROM_ENV = "const token = process.env.E2E_BEARER_TOKEN;";

/** A principal's claims as the JSON object the dev-stub header carries —
 *  keyed by declared `user` field name — or `null` for no clause. */
function renderPrincipalClaims(p: TestPrincipalIR | undefined, ctx: RenderCtx): string {
  if (!p) return "null";
  // A claim name is a `user` field name — always a bare identifier.
  return `{ ${tokenPrincipal(ctx.view, p)
    .claims.map((c) => `${c.name}: ${JSON.stringify(c.value)}`)
    .join(", ")} }`;
}

/** The line that gives an `as { role: … }` principal its membership, where roles
 *  are memberships. */
function seatMember(p: TestPrincipalIR | undefined, ctx: RenderCtx): string[] {
  const role = p && memberRoleOf(ctx.view, p);
  if (!role) return [];
  const claim = (name: string): string =>
    JSON.stringify(p.claims.find((c) => c.name === name)?.value ?? null);
  const member = [
    `user: ${claim("id")}`,
    `tenant: ${claim(ctx.view.tenancy!.claimField)}`,
    `role: ${JSON.stringify(role.value)}`,
    `email: ${claim(INVITE_EMAIL_CLAIM)}`,
  ];
  return [`await __seatMember({ ${member.join(", ")} });`];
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

async function __hook(path: string, what: string, body: unknown, on = __HOOKED): Promise<unknown[]> {
  const token = process.env.${TEST_RESET_TOKEN_ENV} ?? "";
  const answers: unknown[] = [];
  for (const name of on) {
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

/** The suite's half of an `as { role: … }` principal. */
function memberHelper(seated: readonly string[]): string {
  return `// Roles are memberships: \`as { role: … }\` gives the person an active one.
type __Member = { user: string; tenant: string; role: string; email: string | null };

async function __seatMember(member: __Member): Promise<void> {
  await __hook(${JSON.stringify(TEST_MEMBER_PATH)}, "\`as { role: … }\`", member, [${seated.map((d) => `"${d}"`).join(", ")}]);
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
function principalSignIns(
  sys: DeclaredSystemIR,
  tests: readonly TestE2EIR[],
  available: DevIdpUser[],
): PrincipalSignIns {
  const users: Record<string, DevIdpUser> = {};
  const principals = tests.flatMap((t) => {
    const target = sys.deployables.find((d) => d.name === t.deployableName);
    const declared = e2ePrincipalsOfTest(t);
    return target ? declared.map((p) => tokenPrincipal(deployableView(sys, target), p)) : declared;
  });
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
];
