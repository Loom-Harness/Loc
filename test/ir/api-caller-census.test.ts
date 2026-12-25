// API-operation CALLER CENSUS (quality-audit R5).
//
// `api-surface.test.ts` + `api-surface-parity.test.ts` gate that every derived
// api operation is MOUNTED — the route exists on all five backends and answers
// the declared success shape.  Nothing gated that any of them is ever CALLED.
//
// That gap is not hypothetical.  #2342 found the canonical `update` route
// carrying two contract bugs at once (a `PATCH` its own OpenAPI never
// advertised, and a `200` + body against a declared `204`), on the one route
// NO test in the repo called.  Both were invisible to every compile and
// spec-parity gate, because a spec-vs-spec comparison cannot see a route
// nothing drives.  `experience_gathered.md` §59 ("write-path client methods
// emitted but never driven") and §62 ("zero callers in any test") are the same
// class.
//
// So this censuses, per `.ddd` system, the two sets:
//
//   DERIVED  — `deriveContextOperations` (the SAME derivation #2342 gated the
//              backends against; never re-invented here), restricted to the
//              contexts a BACKEND deployable actually serves.
//   CALLED   — the operations invoked from that system's own `test e2e` blocks,
//              read off the LOWERED IR via `collectApiCallShapes`, the exact
//              matcher `src/system/e2e-render.ts` uses to emit the suite.  A
//              second copy of the match would let this credit a caller the
//              emitter never emits.
//
// Pure parse → lower → enrich.  No boot, no docker: it belongs in the fast
// suite, and it answers a question no booted gate asks.
//
// The scaffolded handler surface adds explicit `route:` operations the derived
// verbs do not name.  A folded projection's `list()` / `byKey(key)`, a workflow's
// `instances()` / `instance(key)` and an audited aggregate's `history(id)` credit
// the routes they read (`projectionOrWorkflowRead`, the `history` arm below); a
// route with no such verb is called as `api.<context>.<handler>(…)`.
//
// RATCHET, not big-bang.  The uncovered set today is 13 operations (216 at
// #2380 → 210 once `destroy`/`all` became reachable in #2429 → 126 once the
// `crud` `update` class was drained → 13 once `destroy` + `all` and their
// tails were); each is an explicit entry in `UNCALLED_PINS`
// (`api-caller-census-pins.ts`) with a reason, and NONE of the 13 is an
// un-authored test any more — every one names a route the `test e2e` surface
// cannot reach as it stands, so the file has become a findings list.
// The gate compares the two sets EXACTLY, so it fails when
//   (1) a NEW derived operation has no caller and no pin, and
//   (2) a pin goes STALE — the op gained a caller, or was renamed/removed —
//       which forces a drain to delete its pin in the same PR.
//
// Mutation-proven (CLAUDE.md → "Mutation-prove a new gate"): the last describe
// block seeds an inline `.ddd` whose `rename` operation has no caller, asserts
// the gate names it, then adds the caller and asserts it goes green.  A second
// proof runs against real data — the wire GOLDENS, which record what each
// booted backend actually requested, must attribute to exactly the same called
// set this census computes from the IR.  (That cross-check earned its place
// during authoring: it caught this file crediting `getOrderById` as called in
// `corpus/state-gate`, where the golden shows only two routes were ever hit.)

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { withoutBaseReadRoutes } from "../../src/ir/plan/base-reads.js";
import { contextOperations } from "../../src/ir/plan/repo-polymorphic.js";
import { resolveRoute } from "../../src/ir/plan/route-handler.js";
import type { BoundedContextIR, LoomModel } from "../../src/ir/types/loom-ir.js";
import { aggregateSegment } from "../../src/ir/util/api-surface.js";
import { findWorkflowBySlug, workflowRouteSlug } from "../../src/ir/util/e2e-workflow-accessor.js";
import {
  camelId,
  opCreate,
  opFind,
  opGetById,
  opOperation,
} from "../../src/ir/util/openapi-ids.js";
import { apisServedBy, resolveRoutedHandler } from "../../src/ir/util/routed-handler.js";
import { platformFor } from "../../src/platform/registry.js";
import { collectApiCallShapes } from "../../src/system/e2e-render.js";
import { API_BASE_PATH } from "../../src/util/api-base.js";
import { lowerFirst, plural, snake } from "../../src/util/naming.js";
import { requiredGoldenCaseNames } from "../_helpers/golden-coverage.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";
import { corpusSource } from "../fixtures/corpus/harness.js";
import { CORPUS } from "../fixtures/corpus/manifest.js";
import {
  E2E_LESS_CORPUS_FIXTURES,
  R,
  UNATTRIBUTED_CALLS,
  UNCALLED_PINS,
} from "./api-caller-census-pins.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// ---------------------------------------------------------------------------
// Population — every `.ddd` a per-PR behavioural leg BOOTS and whose e2e suite
// it runs.  Three sources, all already single-sourced elsewhere:
//   systems/  — the shared behavioural systems (one wire golden each)
//   broad/    — the api-tier entries of test/behavioral/corpus.json
//   corpus/   — the typed corpus manifest, minus fixtures with no `test e2e`
// ---------------------------------------------------------------------------

interface CensusCase {
  /** Stable key, also the `UNCALLED_PINS` key. */
  readonly key: string;
  /** Repo-relative `.ddd` path, quoted in the failure remedy. */
  readonly file: string;
  readonly source: string;
}

/** A fixture carries an api behavioural block iff its source has a `test e2e`.
 *  Same detection as `behavioural-coverage.test.ts` / `cases.mjs`. */
const hasE2EBlock = (src: string): boolean => /(^|\n)\s*test\s+e2e\s+"/.test(src);

/** The shared systems + corpus fixtures spell `platform: __PLATFORM__`; the
 *  census is platform-independent (it reads routes, not emitted code), so it
 *  resolves the token to the node backend the way `run.mjs` does. */
const asNode = (src: string): string => src.replaceAll("__PLATFORM__", platformSource("node"));

function loadPopulation(): { cases: CensusCase[]; e2eLessCorpus: string[] } {
  const cases: CensusCase[] = [];

  const systemsDir = path.join(REPO, "test/behavioral/systems");
  for (const f of fs
    .readdirSync(systemsDir)
    .filter((n) => n.endsWith(".ddd"))
    .sort()) {
    const rel = `test/behavioral/systems/${f}`;
    cases.push({
      key: `systems/${f.replace(/\.ddd$/, "")}`,
      file: rel,
      source: asNode(fs.readFileSync(path.join(REPO, rel), "utf8")),
    });
  }

  const corpusJson = JSON.parse(
    fs.readFileSync(path.join(REPO, "test/behavioral/corpus.json"), "utf8"),
  ) as { cases: { name: string; ddd: string; api?: boolean }[] };
  for (const c of corpusJson.cases) {
    // `api: false` entries are UI-tier only — their `test e2e` blocks lower to
    // Playwright specs, not api calls, so they have no callers to census.
    if (!c.api) continue;
    cases.push({
      key: `broad/${c.name}`,
      file: c.ddd,
      source: asNode(fs.readFileSync(path.join(REPO, c.ddd), "utf8")),
    });
  }

  const e2eLessCorpus: string[] = [];
  for (const feature of CORPUS) {
    const raw = corpusSource(feature.id);
    if (!hasE2EBlock(raw)) {
      e2eLessCorpus.push(feature.id);
      continue;
    }
    cases.push({
      key: `corpus/${feature.id}`,
      file: `test/fixtures/corpus/${feature.id}.ddd`,
      source: asNode(raw),
    });
  }
  return { cases, e2eLessCorpus };
}

const { cases: POPULATION, e2eLessCorpus: E2E_LESS } = loadPopulation();

/** Where a case's pins are written: a corpus fixture's sidecar, or the map in
 *  `api-caller-census-pins.ts` for every other case. */
function pinHome(key: string, field: "uncalled" | "unattributed"): string {
  const corpus = /^corpus\/(.+)$/.exec(key);
  if (corpus) return `apiCaller.${field} in test/fixtures/corpus/${corpus[1]}.corpus.json`;
  const map = field === "uncalled" ? "UNCALLED_PINS" : "UNATTRIBUTED_CALLS";
  return `${map}["${key}"] (test/ir/api-caller-census-pins.ts)`;
}

// ---------------------------------------------------------------------------
// The census
// ---------------------------------------------------------------------------

interface DerivedOp {
  readonly id: string;
  readonly kind: string;
  readonly method: string;
  readonly path: string;
  readonly aggregate: string;
  /** `api.<seg>.<verb>` shape a `test e2e` body would write to call it. */
  readonly callHint: string;
  /** Set only for an explicit `route … -> <Ctx>.<Handler>` binding: the route's
   *  own `{token}` template.  The wire goldens template a path by collapsing
   *  VOLATILE segments (uuid / all-digits / long-opaque) to a literal `{id}`,
   *  so a routed path cannot be joined to the golden by string equality — `GET
   *  /api/sum/{a}/{b}` is recorded as `/api/sum/{id}/{id}` and `POST
   *  /api/echo/{text}` as `/api/echo/hi`.  The cross-check below matches those
   *  through this template instead. */
  readonly routeTemplate?: string;
}

interface Census {
  readonly derived: DerivedOp[];
  readonly called: Set<string>;
  /** `api.<slug>.<method>` calls that resolve to NO derived operation — a
   *  projection read or a workflow run (the `apiSurfaceCoverage.notLifted`
   *  classes), or a typo.  Pinned rather than discarded: a call this census
   *  cannot attribute is a call it cannot credit, and silently dropping one
   *  would let an operation look uncovered for the wrong reason. */
  readonly unattributed: Set<string>;
}

/** The e2e call a derived operation would answer.  Mirrors `renderApiCall`'s
 *  dispatch (`create` / `getById` / `destroy` / operation name / find name);
 *  only `gateProbe` still has NO e2e verb at all — see `R.gateProbe`. */
function callHint(op: { kind: string; idTokens: readonly string[]; aggregate: string }): string {
  const seg = aggregateSegment(op.aggregate);
  switch (op.kind) {
    case "create":
      return `api.${seg}.create({…})`;
    case "getById":
      return `api.${seg}.getById(id)`;
    case "destroy":
      return `api.${seg}.destroy(id)`;
    case "operation":
      return `api.${seg}.${op.idTokens[0]}(id, {…})`;
    case "find":
      // The auto-`findAll` reads the bare collection root; its verb is `all`,
      // which is `idTokens[0]` like any other find.
      return `api.${seg}.${op.idTokens[0]}({…})`;
    default:
      // gateProbe — no `can_<op>` verb reaches the probe route today.
      return `(no e2e verb reaches api.${seg} ${op.kind})`;
  }
}

/** Every slug `src/system/e2e-render.ts` accepts for an aggregate. */
const slugsFor = (agg: string): Set<string> =>
  new Set([lowerFirst(agg), snake(plural(agg)), lowerFirst(plural(agg))]);

/** The census id of an explicit `route <METHOD> <PATH> -> <Ctx>.<Handler>`
 *  binding.  The ROUTE is the identity — it is what the api declares and what
 *  every backend mounts — rather than a per-backend operationId (the five
 *  explicit-route emitters build theirs by hand, so there is no shared token
 *  helper to borrow and inventing one here would be a second source of truth
 *  nothing pins). */
const routedOpId = (method: string, path: string): string =>
  `route:${method.toUpperCase()} ${path}`;

/** The verb dispatch `renderApiCall` performs: `create` / `getById` are fixed
 *  names; anything else is an operation OR a repository find, and both render
 *  their operationId from the same token pair. */
const aggregateVerbCandidates = (
  agg: string,
  method: string,
  createIds: ReadonlyMap<string, string>,
): string[] =>
  method === "create"
    ? [createIds.get(agg) ?? camelId(opCreate(agg))]
    : method === "getById"
      ? [camelId(opGetById(agg))]
      : [camelId(opOperation(agg, method)), camelId(opFind(agg, method))];

/** Does this verb resolve to a derived operation on `agg`?  The routed-handler
 *  fallback below consults it so an aggregate verb always wins — exactly the
 *  precedence `renderApiCall` and `checkApiVerb` apply. */
const verbOf = (
  agg: string,
  method: string,
  ids: ReadonlySet<string>,
  createIds: ReadonlyMap<string, string>,
): boolean => aggregateVerbCandidates(agg, method, createIds).some((c) => ids.has(c));

/** The route id a projection or workflow read verb answers, if the call is one. */
function projectionOrWorkflowRead(
  call: { aggregateSlug: string; method: string },
  contexts: readonly BoundedContextIR[],
): string | undefined {
  const proj = contexts
    .flatMap((c) => c.projections)
    .find((p) => lowerFirst(p.name) === call.aggregateSlug || snake(p.name) === call.aggregateSlug);
  if (proj) {
    const base = `${API_BASE_PATH}/projections/${snake(proj.name)}`;
    if (call.method === "list") return routedOpId("GET", base);
    if (call.method === "byKey") return routedOpId("GET", `${base}/{key}`);
    return undefined;
  }
  const wf = findWorkflowBySlug(call.aggregateSlug, contexts);
  if (wf) {
    const base = `${API_BASE_PATH}/workflows/${workflowRouteSlug(wf)}/instances`;
    if (call.method === "instances") return routedOpId("GET", base);
    if (call.method === "instance") return routedOpId("GET", `${base}/{id}`);
  }
  return undefined;
}

function censusOf(model: LoomModel): Census {
  const derived: DerivedOp[] = [];
  // Derived operation id → the explicit route that serves its slot.  An
  // aggregate verb (`api.orders.getById(id)`) whose slot a route claims is
  // answered by that route, so the call is credited to the route.
  const claimedBy = new Map<string, string>();
  // The operationId each aggregate's REST create answers to: an event-sourced
  // aggregate's named factory (`openAccount`) names it, `api.<aggs>.create` calls it.
  const createIds = new Map<string, string>();
  const aggregates: string[] = [];
  const builtinSlots = new Set<string>();
  for (const sys of model.systems) {
    // Only contexts a BACKEND deployable serves are exposed over HTTP; a
    // context no deployable ships has no route surface to call.
    const served = new Set<string>();
    for (const d of sys.deployables) {
      let frontend = false;
      try {
        frontend = platformFor(d.platform).isFrontend;
      } catch {
        frontend = false; // unknown platform → treat as backend, like e2e-render
      }
      if (!frontend) for (const n of d.contextNames) served.add(n);
    }
    for (const sd of sys.subdomains) {
      for (const ctx of sd.contexts) {
        if (!served.has(ctx.name)) continue;
        // A built-in aggregate's routes (`DeadLetter`) are driven by its
        // runtime check, `test/behavioral/dead-letters.mjs`: a `test e2e`
        // block cannot park a delivery, so no system's own suite can call them.
        const builtins = new Set(ctx.aggregates.filter((a) => a.builtin).map((a) => a.name));
        for (const op of contextOperations(ctx)) {
          if (builtins.has(op.aggregate)) {
            builtinSlots.add(`${ctx.name} ${op.method.toUpperCase()} ${op.path}`);
            continue;
          }
          if (op.kind === "create") createIds.set(op.aggregate, op.id);
          // A slot an explicit route claims is served by that route, which the
          // routed-handler pass below lists.
          if (op.claimedByExplicitRoute) {
            claimedBy.set(op.id, routedOpId(op.method, op.path));
            continue;
          }
          derived.push({
            id: op.id,
            kind: op.kind,
            method: op.method,
            path: op.path,
            aggregate: op.aggregate,
            callHint: callHint(op),
          });
        }
        for (const a of ctx.aggregates) aggregates.push(a.name);
      }
    }
    // Explicit `route … -> <Ctx>.<Handler>` bindings.  NOT part of
    // `deriveContextOperations` (which covers aggregate verbs only), and until
    // the `api.<context>.<handler>(…)` call form landed there was no way to
    // call one — so this whole route class was invisible to the census and a
    // fixture whose entire api is routed handlers looked fully covered by
    // having no derived operations at all.
    for (const d of sys.deployables) {
      let frontend = false;
      try {
        frontend = platformFor(d.platform).isFrontend;
      } catch {
        frontend = false;
      }
      if (frontend) continue;
      const ctxs = sys.subdomains
        .flatMap((sd) => sd.contexts)
        .filter((c) => d.contextNames.includes(c.name));
      for (const written of apisServedBy(d, sys.apis)) {
        // A base read's route is the base reader's, which the derived pass lists.
        for (const route of withoutBaseReadRoutes(written, ctxs).routes) {
          // An unresolved target is `loom.route-handler-unresolved`'s problem.
          const resolved = resolveRoute(route, ctxs);
          if (!resolved) continue;
          const ctx = resolved.context;
          const full = `${API_BASE_PATH}${route.path}`;
          const id = routedOpId(route.method, full);
          if (derived.some((x) => x.id === id)) continue;
          // The written route of a built-in aggregate is that aggregate's own.
          if (builtinSlots.has(`${ctx.name} ${route.method} ${full}`)) continue;
          derived.push({
            id,
            kind: "routedHandler",
            method: route.method.toLowerCase(),
            path: full,
            aggregate: ctx.name,
            callHint: `api.${lowerFirst(ctx.name)}.${lowerFirst(resolved.routed.handler.name)}(…)`,
            routeTemplate: full,
          });
        }
      }
    }
  }

  const ids = new Set(derived.map((d) => d.id));
  const called = new Set<string>();
  const unattributed = new Set<string>();
  for (const sys of model.systems) {
    const backendCtxs = sys.subdomains
      .flatMap((sd) => sd.contexts)
      .filter((c) => sys.deployables.some((d) => d.contextNames.includes(c.name)));
    const servedApis = sys.deployables.flatMap((d) => apisServedBy(d, sys.apis));
    for (const t of sys.e2eTests) {
      if (t.kind !== "api") continue; // ui e2e drives pages, not routes
      for (const call of collectApiCallShapes(t.statements)) {
        const agg = aggregates.find((a) => slugsFor(a).has(call.aggregateSlug));
        // A routed handler — `api.<contextSlug>.<handlerName>(…)`.  Resolved
        // through the SAME helper the renderer and the two IR-validate checks
        // use, and in the same PRECEDENCE order (aggregate verbs first), so a
        // call this credits is a call the emitter emits.
        if (!agg || !verbOf(agg, call.method, ids, createIds)) {
          const routed = resolveRoutedHandler(
            call.aggregateSlug,
            call.method,
            backendCtxs,
            servedApis,
          );
          if (routed) {
            const full = `${API_BASE_PATH}${routed.route.path}`;
            // A built-in aggregate's route is out of the derived set, so a call
            // to it is known but credits nothing.
            const builtin = backendCtxs.some((c) =>
              builtinSlots.has(`${c.name} ${routed.route.method.toUpperCase()} ${full}`),
            );
            if (!builtin) called.add(routedOpId(routed.route.method, full));
            continue;
          }
        }
        // A folded projection's `list()` / `byKey(key)` and a workflow's
        // `instances()` / `instance(key)` read the explicit routes the api's
        // scaffolded handlers serve, so they credit those routes.  The same
        // slug resolution `renderApiCall` applies, tried after the aggregate.
        if (!agg) {
          const read = projectionOrWorkflowRead(call, backendCtxs);
          if (read && ids.has(read)) {
            called.add(read);
            continue;
          }
        }
        if (!agg) {
          unattributed.add(`api.${call.aggregateSlug}.${call.method} (no such aggregate)`);
          continue;
        }
        // `history(id)` reads the audit trail the scaffolded `get<Agg>History`
        // query handler serves.
        const historyRoute = routedOpId(
          "GET",
          `${API_BASE_PATH}/${aggregateSegment(agg)}/{id}/history`,
        );
        if (call.method === "history" && ids.has(historyRoute)) {
          called.add(historyRoute);
          continue;
        }
        const candidates = aggregateVerbCandidates(agg, call.method, createIds);
        const hits = candidates.filter((c) => ids.has(c));
        const claimedHits = candidates.flatMap((c) => {
          const route = claimedBy.get(c);
          return route && ids.has(route) ? [route] : [];
        });
        for (const route of claimedHits) called.add(route);
        if (hits.length === 0 && claimedHits.length === 0) {
          unattributed.add(`api.${call.aggregateSlug}.${call.method} (no derived operation)`);
        }
        for (const h of hits) called.add(h);
      }
    }
  }
  return { derived, called, unattributed };
}

/** The gate, as data: one message per operation that is uncovered-and-unpinned
 *  or pinned-but-no-longer-uncovered.  Shared by the real cases and by the
 *  mutation proof below, so the proof exercises the SHIPPED logic. */
function censusFailures(
  c: CensusCase,
  census: Census,
  pins: Record<string, string>,
  unattributedPins: readonly string[] = [],
): string[] {
  const uncovered = census.derived.filter((d) => !census.called.has(d.id));
  const uncoveredIds = new Set(uncovered.map((d) => d.id));
  const out: string[] = [];
  for (const op of uncovered) {
    if (op.id in pins) continue;
    out.push(
      `${c.key}: derived api operation \`${op.id}\` (${op.method.toUpperCase()} ${op.path}) ` +
        `has NO caller in any \`test e2e\` block of ${c.file}. ` +
        `Remedy: add a call to ${op.callHint} in a \`test e2e\` block of ${c.file}, ` +
        `or pin it with a reason class in ${pinHome(c.key, "uncalled")}.`,
    );
  }
  for (const id of Object.keys(pins)) {
    if (uncoveredIds.has(id)) continue;
    const exists = census.derived.some((d) => d.id === id);
    out.push(
      `${c.key}: STALE pin \`${id}\` — ` +
        (exists
          ? "this operation now HAS a caller. Delete the pin in the same PR that added the caller."
          : `no such derived operation in ${c.file} (renamed or removed). Delete the pin.`) +
        ` (${pinHome(c.key, "uncalled")})`,
    );
  }
  // A call the census cannot map to a derived operation credits nothing — so an
  // UNEXPECTED one means either a not-yet-lifted route class reached a test body
  // (fine, pin it) or the attribution is broken (not fine).  Either way it must
  // be looked at, not swallowed.
  const seen = [...census.unattributed].sort();
  const expected = [...unattributedPins].sort();
  if (JSON.stringify(seen) !== JSON.stringify(expected)) {
    out.push(
      `${c.key}: unattributable \`api.*\` calls changed — got [${seen.join(", ")}], ` +
        `pinned [${expected.join(", ")}]. A call that maps to no derived operation credits no ` +
        "coverage: confirm it is a not-yet-lifted route class (projection read, workflow run — " +
        `\`apiSurfaceCoverage.notLifted\`) and update ${pinHome(c.key, "unattributed")}, ` +
        "or fix the call.",
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

describe("api caller census — every derived operation has a runtime caller or a pin", () => {
  it("censuses a non-trivial population", () => {
    // A silently-empty population is the classic way a census gate passes
    // without reaching anything (`experience_gathered.md` §63).
    expect(POPULATION.length).toBeGreaterThanOrEqual(30);
  });

  it("every pin names one of the R reason classes", () => {
    // The class is the honest explanation of a pin, so an unclassified one is
    // refused.  There is no per-class COUNT to keep in step: the exact-set
    // comparison per case already makes every added or drained pin a failing
    // test until it is reviewed, and a shared counter only made two trains that
    // each added a pin of one class merge cleanly into a wrong number.
    const reasons = new Set<string>(Object.values(R));
    const unclassified = Object.entries(UNCALLED_PINS).flatMap(([key, ops]) =>
      Object.entries(ops)
        .filter(([, reason]) => !reasons.has(reason))
        .map(([op]) => `${key}: ${op}`),
    );
    expect(unclassified, "pin reason is not one of the R.* constants").toEqual([]);
  });

  it("pins no case that left the population", () => {
    const keys = new Set(POPULATION.map((c) => c.key));
    const orphans = Object.keys(UNCALLED_PINS).filter((k) => !keys.has(k));
    expect(
      orphans,
      `UNCALLED_PINS names cases that are no longer censused (renamed/deleted .ddd, or a ` +
        `corpus fixture that lost its \`test e2e\` block): ${orphans.join(", ")}. Delete them.`,
    ).toEqual([]);
  });

  it("lists every corpus fixture that has no `test e2e` block at all", () => {
    // Not this gate's drain (M-T9.13 owns authoring those blocks), but never a
    // silent cap: the excluded set is committed, so a fixture gaining an e2e
    // block — or a new e2e-less fixture landing — fails here first.
    expect(
      [...E2E_LESS].sort(),
      "corpus fixtures with no `test e2e` block changed. A fixture that GAINED one must be " +
        "removed from E2E_LESS_CORPUS_FIXTURES (delete `apiCaller.e2eLess` from its " +
        "test/fixtures/corpus/<id>.corpus.json) and gains a census case (with pins); a NEW " +
        "e2e-less fixture sets `apiCaller.e2eLess` to why, and is a runtime-coverage gap in its own right.",
    ).toEqual([...E2E_LESS_CORPUS_FIXTURES].sort());
  });

  for (const c of POPULATION) {
    it(`${c.key}`, async () => {
      const census = censusOf(await buildLoomModel(c.source));
      expect(
        census.derived.length,
        `${c.key} derived no api operations — the census would pass vacuously`,
      ).toBeGreaterThan(0);
      const failures = censusFailures(
        c,
        census,
        UNCALLED_PINS[c.key] ?? {},
        UNATTRIBUTED_CALLS[c.key] ?? [],
      );
      expect(failures, `\n${failures.join("\n\n")}\n`).toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------
// Cross-check against the wire goldens — the census, measured against what a
// booted backend ACTUALLY requested.
// ---------------------------------------------------------------------------

interface WireGolden {
  entries: { method: string; path: string }[];
}

/** A census key is `<tier>/<case>`; the golden is keyed by the case alone. */
const caseNameOf = (key: string): string => key.replace(/^[a-z]+\//, "");

/** The wire golden for a case, if one exists (`test/behavioral/wire-golden/`). */
function goldenFor(key: string): WireGolden | undefined {
  const p = path.join(REPO, "test/behavioral/wire-golden", `${caseNameOf(key)}.json`);
  return fs.existsSync(p) ? (JSON.parse(fs.readFileSync(p, "utf8")) as WireGolden) : undefined;
}

const WITH_GOLDEN = POPULATION.filter((c) => goldenFor(c.key) !== undefined);

/** The census cases a behavioural runner RECORDS, so a golden must exist for
 *  each — derived from the runners' own case assembly, not counted by hand
 *  (`test/_helpers/golden-coverage.ts`, the source `golden-coverage.test.ts`
 *  gates). */
const REQUIRED_GOLDEN = new Set(requiredGoldenCaseNames());
const EXPECT_GOLDEN = POPULATION.filter((c) => REQUIRED_GOLDEN.has(caseNameOf(c.key)));

describe("api caller census — cross-checked against the wire goldens", () => {
  it("cross-checks every census case the behavioural tier records", () => {
    // Was `>= 20` against a population of 45+ — ~25 cases of slack, so a case
    // that lost its golden (or never got one) silently dropped out of the
    // cross-check while this stayed green.  The expectation is now DERIVED:
    // exactly the census cases the runners record must carry a golden, so the
    // set can only change when the case list does.
    expect(
      EXPECT_GOLDEN.length,
      "no census case is expected to carry a golden — the derivation has broken",
    ).toBeGreaterThan(20);
    expect(
      WITH_GOLDEN.map((c) => c.key).sort(),
      "the census cases WITH a wire golden are no longer exactly the cases the behavioural " +
        "runners record. A case that gained one belongs in the derivation " +
        "(test/_helpers/golden-coverage.ts); a case that LOST one is a hole in the " +
        "cross-check — capture it with `cd test/behavioral && LOOM_WIRE_UPDATE=1 node run.mjs " +
        "<case>` (golden-coverage.test.ts names it too).",
    ).toEqual(EXPECT_GOLDEN.map((c) => c.key).sort());
  });

  for (const c of WITH_GOLDEN) {
    it(`${c.key}: the IR-derived caller set equals the requests actually made`, async () => {
      const census = censusOf(await buildLoomModel(c.source));
      const byRoute = new Map(census.derived.map((d) => [`${d.method} ${d.path}`, d.id]));
      // A ROUTED handler cannot be joined by string equality: the golden
      // templates a path by collapsing VOLATILE segments (uuid / all-digits /
      // long-opaque) to `{id}`, so `GET /api/sum/{a}/{b}` is recorded as
      // `/api/sum/{id}/{id}` and `POST /api/echo/{text}` as `/api/echo/hi`.
      // Match those through the route template instead — one segment per
      // `{token}`, literals compared verbatim, so it cannot merge two routes
      // that differ anywhere outside a token.
      const routed = census.derived
        .filter((d) => d.routeTemplate)
        .map((d) => ({
          id: d.id,
          method: d.method,
          re: new RegExp(
            `^${(d.routeTemplate as string)
              .split("/")
              .map((seg) =>
                /^\{\w+\}$/.test(seg) ? "[^/]+" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
              )
              .join("/")}$`,
          ),
        }));
      // A golden entry is `{method, templated path}` — the same vocabulary the
      // derivation speaks, so the join needs no heuristics beyond dropping the
      // query string a find carries.
      const fromGolden = new Set<string>();
      for (const e of goldenFor(c.key)!.entries) {
        const method = e.method.toLowerCase();
        const full = e.path.split("?")[0] as string;
        const find = (p: string) =>
          byRoute.get(`${method} ${p}`) ??
          routed.find((r) => r.method === method && r.re.test(p))?.id;
        // A `tenant: path` deployable is called as `/<tenant id>/…`; the tenant id is
        // the source, not part of the route.
        const id = find(full) ?? (full.startsWith("/{id}/") ? find(full.slice(5)) : undefined);
        // Unmapped routes are the NOT-LIFTED classes (projection reads,
        // workflows) — `apiSurfaceCoverage.notLifted`, out of scope by design.
        // A `can_<op>` probe has no e2e verb: when the fixture's authz ladder
        // requests it, that is the ladder's call, not one the e2e IR makes.
        if (id && UNCALLED_PINS[c.key]?.[id] !== R.gateProbe) fromGolden.add(id);
      }
      expect(
        [...fromGolden].sort(),
        `${c.key}: the operations the booted backend actually requested disagree with the ` +
          "operations this census reads off the e2e IR. Either the census mis-attributes a " +
          "call (it credits a caller that never runs), or the golden is stale — rebaseline it " +
          "with `cd test/behavioral && LOOM_WIRE_UPDATE=1 node run.mjs`.",
      ).toEqual([...census.called].sort());
    });
  }
});

// ---------------------------------------------------------------------------
// Mutation proof — the gate must FAIL on a seeded defect.  Inline sources, so
// no real fixture is mutated.
// ---------------------------------------------------------------------------

const MUT_HEAD = `
system Mut {
  subdomain Core {
    context Ops has handlers {
      aggregate Widget has crud {
        name: string
        operation rename(to: string) { name := to }
      }
    }
  }
  storage primary { type: postgres }
  resource widgetState { for: Ops, kind: state, use: primary }
  deployable d { platform: node contexts: [Ops] dataSources: [widgetState] port: 3000  serves: none }
`;

/** Only `create` + `getById` are driven — `rename` is emitted and never called. */
const MUT_UNCALLED = `${MUT_HEAD}
  test e2e "create and read back" against d {
    let w = api.widgets.create({ name: "a" })
    let read = api.widgets.getById(w)
    expect(read.name).toBe("a")
  }
}
`;

/** The same system with the one missing caller added. */
const MUT_CALLED = `${MUT_HEAD}
  test e2e "create, rename and read back" against d {
    let w = api.widgets.create({ name: "a" })
    api.widgets.rename(w, { to: "b" })
    let read = api.widgets.getById(w)
    expect(read.name).toBe("b")
  }
}
`;

const MUT_CASE = (source: string): CensusCase => ({
  key: "mutation/widget",
  file: "(inline)",
  source: withPlurals(source),
});

describe("api caller census — mutation proof", () => {
  it("FAILS, naming the operation, when a derived operation has no caller", async () => {
    const c = MUT_CASE(MUT_UNCALLED);
    const census = censusOf(await buildLoomModel(c.source));
    // The op is real and mounted…
    expect(census.derived.map((d) => d.id)).toContain("renameWidget");
    // …and the census says nothing calls it.
    expect(census.called).not.toContain("renameWidget");

    const failures = censusFailures(c, census, {});
    const named = failures.filter((f) => f.includes("`renameWidget`"));
    expect(
      named.length,
      `expected a failure naming renameWidget, got:\n${failures.join("\n")}`,
    ).toBe(1);
    expect(named[0]).toContain("mutation/widget"); // the system
    expect(named[0]).toContain("POST /api/widgets/{id}/rename"); // the route
    expect(named[0]).toContain("add a call to api.widgets.rename(id, {…})"); // the remedy
    expect(named[0]).toContain("or pin it with a reason class in UNCALLED_PINS"); // the other remedy
  });

  it("goes GREEN for that operation once the caller is added", async () => {
    const c = MUT_CASE(MUT_CALLED);
    const census = censusOf(await buildLoomModel(c.source));
    expect(census.called).toContain("renameWidget");
    expect(censusFailures(c, census, {}).filter((f) => f.includes("`renameWidget`"))).toEqual([]);
  });

  it("FAILS on a STALE pin — the op gained a caller", async () => {
    const c = MUT_CASE(MUT_CALLED);
    const census = censusOf(await buildLoomModel(c.source));
    const failures = censusFailures(c, census, { renameWidget: "pinned yesterday" });
    expect(failures.some((f) => f.includes("STALE pin `renameWidget`"))).toBe(true);
    expect(failures.find((f) => f.includes("STALE pin"))).toContain("Delete the pin");
  });

  it("FAILS on a STALE pin — the op no longer exists", async () => {
    const c = MUT_CASE(MUT_UNCALLED);
    const census = censusOf(await buildLoomModel(c.source));
    const failures = censusFailures(c, census, { renamedAwayWidget: "pinned yesterday" });
    expect(failures.some((f) => f.includes("STALE pin `renamedAwayWidget`"))).toBe(true);
    expect(failures.find((f) => f.includes("STALE pin"))).toContain("renamed or removed");
  });
});
