// AUTHORIZATION-GATE CENSUS (M-T9.28 slice 2) — every emitted gate has a
// caller that must be REFUSED, or a reasoned pin.
//
// Slice 1 (#2515) gave the behavioural tier a SECOND identity
// (`UNAUTHORIZED_CLAIMS` / `oidc.unauthorizedToken`), because until then the
// tier held exactly one, and the only authorization statement one identity can
// make is "the satisfying principal gets through" — which a `requires` emitted
// as a NO-OP passes identically.  That is not hypothetical: #2446 shipped a
// guarded `create` on an OPEN route with every gate green, because every gate
// was blind in the same direction.
//
// Slice 2 is the census the negative direction demands.  `api-caller-census`
// asks "is every derived route ever CALLED"; this asks the strictly harder
// question one layer in: **for every authorization gate the pipeline emits, is
// there a caller anywhere that must be DENIED?**  An authz test that only ever
// asserts the allowed case cannot distinguish an enforced gate from an absent
// one, so a census over the ALLOWED side alone is exactly the instrument that
// cannot fail.
//
// ── WHAT COUNTS AS A GATE ───────────────────────────────────────────────────
// The four authorization surfaces `docs/auth.md` defines, read off the enriched
// IR (never re-derived, never grepped from source):
//
//   requires  — the in-handler / read-header 403 gate.  Per surface:
//               `operationGates` for an operation, `lifecycleGates` for the
//               canonical create/destroy, `FindIR.requires`, a projection
//               header's `query.requires`, `RepositoryIR.historyFind.requires`,
//               `WorkflowIR.instanceReadGate`, and a `requires` statement in a
//               workflow command entry or a route-bound explicit handler.
//   policy    — an `authz-filter` sentinel (`policy { deny [write] }`) in the aggregate's read `contextFilters` or its
//               `writeScopeFilter`.
//   mask      — a `maskUnless` predicate on a field the surface RETURNS.
//   tenancy   — a PRINCIPAL-referencing capability filter (the `tenantOwned`
//               tenant floor, a registry self-scope) on the read or write seam.
//
// ── HOW THE POPULATION IS ENUMERATED ────────────────────────────────────────
// By UNIONING `deriveContextOperations` with the six route classes
// `apiSurfaceCoverage.notLifted` names (`prepare`, `workflow`,
// `workflowInstances`, `explicitHandler`, `projectionQuery`, `history`).  The
// union is the REQUIREMENT, not an optimisation: a census built on the
// derivation alone under-counts exactly the surfaces #2446 shipped ungated, and
// two of the gate sites `read-gates.ddd` exists for (a folded projection's
// header gate and a query-time projection's) live in the not-lifted half — the
// derivation cannot see either.  The not-lifted classes are enumerated the way
// `validateDefaultDeny` (`src/ir/validate/checks/system-checks.ts`) enumerates
// them, which is the one place in `src/` that already walks all eight.
//
// (The M-T3.15-era note that `validateDefaultDeny` misses classes is STALE on
// this head — re-checked at the source: it walks aggregate actions, workflow
// command entries, finds, history, projections, workflow instance reads and
// route-bound command/query handlers.  This file mirrors that walk rather than
// inventing a ninth answer.)
//
// ── HOW REFUSAL IS PROVEN ───────────────────────────────────────────────────
// By an `AUTHZ_LADDERS` entry (`test/behavioral/cases.mjs`) whose `gated` probe
// addresses the surface's own route and whose `unauthorized` arm expects a
// REFUSAL status (an anonymous 401 proves sign-in, not the gate).  Not by a string in a `.ddd`, and not by this file
// re-deciding what "denied" means: the ladder is what the five behavioural legs
// actually DRIVE, so a refusal on record here is a refusal five booted backends
// answer.  Everything else is an explicit pin with a reason
// (`authz-gate-census-pins.ts`), and the gate compares the two sets EXACTLY, so
// it fails when
//   (1) a NEW gated surface has no refusal arm and no pin, and
//   (2) a pin goes STALE — the surface gained an arm, or was renamed/removed —
//       which forces a drain to delete its pin in the same change.
//
// Pure parse → lower → enrich.  No boot, no docker: it belongs in the fast
// suite, and it answers a question no booted gate asks of itself.
//
// Honest exemptions REUSE `E2E_LESS_CORPUS_FIXTURES` — the register M-T9.13
// already keeps of corpus fixtures with no `test e2e` block at all.  A fixture
// nothing drives at runtime cannot have a refused caller by construction, and
// minting a second exemption list beside that one is how two registers start
// disagreeing about the same fixture.
//
// Mutation-proven twice, at the foot of this file and in the behavioural tier:
//   • the LADDER proof (the one the packet requires): a no-op `requires` in the
//     canonical create — the #2446 defect, re-seeded in the Hono create-route
//     emitter — leaves `corpus/lifecycle-guard`'s `test e2e` GREEN and fails
//     the ladder arm this change added, by name.  Recorded in the pins file.
//   • the CENSUS proof: the last describe block seeds an inline `.ddd` whose
//     gated operation has no ladder, asserts the gate names it, then supplies a
//     refusing ladder and asserts it goes green — plus both stale-pin arms.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { handlerReadAggregates } from "../../src/ir/enrich/policy-read-gates.js";
import { withoutBaseReadRoutes } from "../../src/ir/plan/base-reads.js";
import { contextOperations } from "../../src/ir/plan/repo-polymorphic.js";
import { routeContext, routeHandler } from "../../src/ir/plan/route-handler.js";
import {
  type AggregateIR,
  type BoundedContextIR,
  type ExprIR,
  exprUsesCurrentUser,
  isQueryTimeProjection,
  type LoomModel,
  type ProjectionIR,
  type RepositoryIR,
  type SystemIR,
  type WorkflowIR,
} from "../../src/ir/types/loom-ir.js";
import {
  loweredAggregate,
  loweredFind,
  loweredProjectionQuery,
  loweredWorkflow,
} from "../../src/ir/types/lowered.js";
import { aggregateSegment } from "../../src/ir/util/api-surface.js";
import { canonicalCreate, canonicalDestroy } from "../../src/ir/util/canonical-lifecycle.js";
import { fieldMask } from "../../src/ir/util/mask-of.js";
import { lifecycleGates, operationGates } from "../../src/ir/util/op-gates.js";
import { isAlwaysDenyGate } from "../../src/ir/util/read-gates.js";
import { platformFor } from "../../src/platform/registry.js";
import { API_BASE_PATH } from "../../src/util/api-base.js";
import { snake } from "../../src/util/naming.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { installPlurals, withPlurals } from "../_helpers/plurals.js";
import { systemsOf } from "../_helpers/system-view.js";
import { AUTHZ_LADDERS } from "../behavioral/registers.mjs";
import { E2E_LESS_CORPUS_FIXTURES } from "./api-caller-census-pins.js";
import { AUTHZ_GATE_PINS, NON_PARSING_SOURCES, R } from "./authz-gate-census-pins.js";
import { type CensusCase, loadPopulation } from "./authz-gate-census-population.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Parse → lower → enrich, memoised on the source text.  Four of this file's
 *  gates ask the same ~87 sources the same question, and this runs in the FAST
 *  suite: without the memo the population is lowered four times over for no
 *  extra claim.  Keyed on the source, not the case key, so a memo hit is
 *  byte-identical input by construction. */
const MODELS = new Map<string, Promise<LoomModel>>();
function modelOf(source: string): Promise<LoomModel> {
  const hit = MODELS.get(source);
  if (hit) return hit;
  const built = buildLoomModel(withPlurals(source));
  MODELS.set(source, built);
  return built;
}

/** The ladder map the five runners hand to `__authzLadder` — the SAME object,
 *  from the dependency-free `registers.mjs`, so this census cannot credit an
 *  arm no runner drives.  Each entry is a corpus fixture sidecar's
 *  `authzLadder`. */
function loadAuthzLadders(): Record<string, LadderSpec> {
  return AUTHZ_LADDERS as Record<string, LadderSpec>;
}

interface LadderArms {
  readonly anonymous?: number | null;
  readonly unauthorized?: number | null;
  /** The CROSS-TENANT rung (wave-3 row 3.3): a principal with the SAME granting
   *  role and permissions as the authorized one, in a different tenant.  It
   *  counts as a refusal ONLY on a surface whose gates are the tenancy
   *  predicate and nothing else (`isSurfaceRefused`): a tenancy statement and an
   *  authorization statement are different claims, and letting a hidden-row
   *  arm satisfy the census for a surface that ALSO carries a `requires`,
   *  `policy` stance or mask would let that gate look covered while it was
   *  never exercised.  With no other gate on the surface there is nothing for
   *  it to stand in for — the foreign tenant's 404 IS the gate refusing
   *  (wave C3 packet 3c, M-T9.28 residue). */
  readonly otherTenant?: number | null;
  readonly authorized?: number | null;
}
interface LadderSurface {
  readonly label?: string;
  /** The surface's OWN seed (run right before its arms) — see `__authzLadder`. */
  readonly seed?: unknown;
  /** Why a `null` arm on this surface is skipped. */
  readonly note?: string;
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
  readonly arms?: LadderArms;
  /** The probe targets a route that must NOT exist (an unaudited aggregate's
   *  `/{id}/history`): its 404 is the framework's route miss, not a gate, so
   *  the route ratchet below asserts the route is ABSENT rather than present,
   *  and the probe credits no refusal. */
  readonly absentRoute?: boolean;
}
interface LadderSpec {
  readonly seed: unknown;
  readonly gated: LadderSurface | readonly LadderSurface[];
  readonly arms: LadderArms;
}

/** A status that REFUSES the caller: 401 (not authenticated), 403 (denied), or
 *  404 (denied by hiding existence — what a `deny` carve-out and a tenancy
 *  filter answer, since a filtered read cannot 403 a row it cannot see). */
const isRefusal = (s: number | null | undefined): boolean => s === 401 || s === 403 || s === 404;

const POPULATION = loadPopulation().filter((c) => !NON_PARSING_SOURCES.includes(c.key));

// ---------------------------------------------------------------------------
// The gate enumeration
// ---------------------------------------------------------------------------

/** The gate kinds `docs/auth.md` defines.  Ordered so a surface's label reads
 *  the same way every time. */
const GATE_KINDS = ["requires", "policy", "mask", "tenancy"] as const;
type GateKind = (typeof GATE_KINDS)[number];

interface GatedSurface {
  /** `<route class> <METHOD> <path>` — the `AUTHZ_GATE_PINS` key. */
  readonly key: string;
  readonly routeClass: string;
  readonly method: string;
  readonly path: string;
  readonly gates: readonly GateKind[];
  /** A built-in aggregate's route under the gate enrichment stamps when the
   *  author wrote no `policy` line: the same `false` in every model that sees
   *  the built-in, so it is censused in {@link UNGATED_BUILTIN_WITNESSES} only. */
  readonly ungatedBuiltin: boolean;
}

/** The fixtures that see the built-ins' routes with no `policy` line and refuse
 *  a caller on them. */
const UNGATED_BUILTIN_WITNESSES: ReadonlySet<string> = new Set([
  "corpus/access-record-ungated",
  "corpus/builtin-records-ungated",
]);

/** The surfaces `caseKey` answers for. */
const censused = (caseKey: string, gated: readonly GatedSurface[]): readonly GatedSurface[] =>
  UNGATED_BUILTIN_WITNESSES.has(caseKey) ? gated : gated.filter((s) => !s.ungatedBuiltin);

/** Every route the case serves, gated or not — the ladder-side ratchet compares
 *  against this so a probe pointing at a renamed route fails. */
interface Surfaces {
  readonly gated: GatedSurface[];
  readonly allRoutes: Set<string>;
}

/** Is this route class a READ (its response projects the aggregate) or a WRITE
 *  (it loads-then-mutates)?  The split matters because the two policy seams are
 *  different: a read `contextFilters` gate narrows reads AND the write
 *  command-load that reuses it, while a `writeScopeFilter` narrows ONLY the
 *  write load — tagging a `deny write` onto a read surface would claim a gate
 *  the emitters do not put there. */
const READ_CLASSES = new Set(["getById", "find", "gateProbe", "history"]);
const WRITE_CLASSES = new Set(["create", "destroy", "operation", "workflow", "explicitHandler"]);

const isAuthzFilter = (e: ExprIR | undefined): boolean => e?.kind === "authz-filter";
/** A principal-referencing capability filter that is NOT a policy sentinel —
 *  the `tenantOwned` tenant floor and the registry self-scope. */
const isTenancyFilter = (e: ExprIR): boolean => !isAuthzFilter(e) && exprUsesCurrentUser(e);

function aggregateSeamGates(agg: AggregateIR | undefined, routeClass: string): GateKind[] {
  if (!agg) return [];
  const out: GateKind[] = [];
  const read = loweredAggregate(agg).contextFilters ?? [];
  const isRead = READ_CLASSES.has(routeClass);
  const isWrite = WRITE_CLASSES.has(routeClass);
  // The read seam gates reads and — because every backend's mutation load
  // reuses the read filter (which is what makes a denied `update` 404) — writes
  // too.
  if (read.some(isAuthzFilter)) out.push("policy");
  if (read.some(isTenancyFilter)) out.push("tenancy");
  // The write seam gates writes only.
  if (isWrite && loweredAggregate(agg).writeScopeFilter) {
    out.push(isAuthzFilter(loweredAggregate(agg).writeScopeFilter) ? "policy" : "tenancy");
  }
  // A read mask redacts a field of the RETURNED projection, so it is a gate on
  // read surfaces only.  `create` answers `{ id }` and `destroy` answers 204,
  // so neither carries the masked shape.
  if (isRead && (agg.fields ?? []).some(fieldMask)) out.push("mask");
  return out;
}

/** The contexts a BACKEND deployable serves — a context no backend ships has no
 *  HTTP surface to gate.  Same rule `api-caller-census` applies. */
function servedContexts(sys: SystemIR): Set<string> {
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
  return served;
}

/** `GET /api/projections/<snake>` (+ `/{key}` when the projection is keyed) —
 *  the slug every emitter and the frontend client derive with `snake(name)`. */
function projectionRoutes(proj: ProjectionIR): { method: string; path: string }[] {
  const base = `${API_BASE_PATH}/projections/${snake(proj.name)}`;
  const out = [{ method: "GET", path: base }];
  // A query-time projection keyed by a field is read as rows only; a folded
  // one also has the read by key.
  if (proj.correlationField && !isQueryTimeProjection(proj))
    out.push({ method: "GET", path: `${base}/{id}` });
  return out;
}

/** `GET /api/<aggs>/{id}/history` — the audit-history read. */
const historyRoute = (repo: RepositoryIR): { method: string; path: string } => ({
  method: "GET",
  path: `${API_BASE_PATH}/${aggregateSegment(repo.aggregateName)}/{id}/history`,
});

/** `POST /api/workflows/<snake>` (the one command route per workflow) plus the
 *  two instance reads an observable workflow serves. */
const workflowRoute = (wf: WorkflowIR): { method: string; path: string } => ({
  method: "POST",
  path: `${API_BASE_PATH}/workflows/${snake(wf.name)}`,
});
const workflowInstanceRoutes = (wf: WorkflowIR): { method: string; path: string }[] => [
  { method: "GET", path: `${API_BASE_PATH}/workflows/${snake(wf.name)}/instances` },
  { method: "GET", path: `${API_BASE_PATH}/workflows/${snake(wf.name)}/instances/{id}` },
];

/** A workflow's client-reachable command entries — the same set
 *  `validateDefaultDeny`'s `workflowCommandEntries` walks (command-triggered
 *  creates; event-triggered creates and `on(...)`
 *  reactors are never a client POST). */
function workflowCommandGated(wf: WorkflowIR): boolean {
  const gated = (statements: { kind: string }[]): boolean =>
    statements.some((s) => s.kind === "requires");
  for (const cr of wf.creates) {
    if (cr.triggerKind === "command" && gated(cr.statements)) return true;
  }
  return false;
}

function surfacesOf(model: LoomModel): Surfaces {
  installPlurals(model);
  const gated: GatedSurface[] = [];
  const allRoutes = new Set<string>();
  const add = (
    routeClass: string,
    method: string,
    routePath: string,
    gates: readonly GateKind[],
    ungatedBuiltin = false,
  ): void => {
    allRoutes.add(`${method} ${routePath}`);
    const uniq = GATE_KINDS.filter((k) => gates.includes(k));
    if (uniq.length === 0) return;
    gated.push({
      key: `${routeClass} ${method} ${routePath}`,
      routeClass,
      method,
      path: routePath,
      gates: uniq,
      ungatedBuiltin,
    });
  };

  for (const sys of systemsOf(model)) {
    const served = servedContexts(sys);
    const ctxByName = new Map<string, BoundedContextIR>();
    for (const sd of sys.subdomains) for (const c of sd.contexts) ctxByName.set(c.name, c);

    for (const ctx of ctxByName.values()) {
      if (!served.has(ctx.name)) continue;
      const aggs = new Map(ctx.aggregates.map((a) => [a.name, a]));

      // ── LIFTED: `deriveContextOperations` ────────────────────────────────
      for (const op of contextOperations(ctx)) {
        const agg = aggs.get(op.aggregate);
        const gates: GateKind[] = [...aggregateSeamGates(agg, op.kind)];
        const hasRequires =
          (op.operation !== undefined && operationGates(op.operation).length > 0) ||
          loweredFind(op.find)?.requires !== undefined ||
          (op.kind === "create" && lifecycleGates(canonicalCreate(agg)).length > 0) ||
          (op.kind === "destroy" && lifecycleGates(canonicalDestroy(agg)).length > 0);
        if (hasRequires) gates.push("requires");
        const denied =
          isAlwaysDenyGate(loweredFind(op.find)?.requires) ||
          (op.operation !== undefined &&
            operationGates(op.operation).some((g) => isAlwaysDenyGate(g.expr)));
        add(op.kind, op.method.toUpperCase(), op.path, gates, !!agg?.builtin && denied);
      }

      // ── NOT LIFTED (`apiSurfaceCoverage.notLifted`), all five classes ────
      for (const repo of ctx.repositories) {
        if (!repo.historyFind) continue;
        const r = historyRoute(repo);
        const gates: GateKind[] = [...aggregateSeamGates(aggs.get(repo.aggregateName), "history")];
        if (loweredFind(repo.historyFind).requires) gates.push("requires");
        add("history", r.method, r.path, gates);
      }
      for (const proj of ctx.projections) {
        const gates: GateKind[] = [];
        if (proj.query && loweredProjectionQuery(proj.query).requires) gates.push("requires");
        if (exprUsesCurrentUser(proj.query?.filter)) gates.push("tenancy");
        for (const r of projectionRoutes(proj)) add("projectionQuery", r.method, r.path, gates);
      }
      for (const wf of ctx.workflows) {
        const r = workflowRoute(wf);
        add("workflow", r.method, r.path, workflowCommandGated(wf) ? ["requires"] : []);
        if (wf.instanceWireShape) {
          for (const ir of workflowInstanceRoutes(wf)) {
            add(
              "workflowInstances",
              ir.method,
              ir.path,
              loweredWorkflow(wf).instanceReadGate ? ["requires"] : [],
            );
          }
        }
      }
    }

    // Explicit handlers reach HTTP only through an `api { route … }` binding —
    // the route IS the reachability proof, exactly as `visibility === "public"`
    // is for an aggregate operation.
    for (const written of sys.apis) {
      // A base read's route is the base reader's, listed with the derived reads.
      for (const route of withoutBaseReadRoutes(written, [...ctxByName.values()]).routes) {
        const ctx = ctxByName.get(routeContext(route));
        if (!ctx || !served.has(ctx.name)) continue;
        const aggs = new Map(ctx.aggregates.map((a) => [a.name, a]));
        const handler = routeHandler(route, ctx)?.handler;
        if (!handler) continue; // no handler of that name
        // A routed handler is a gated surface on two counts: its own `requires`
        // statements (which, since enrichment prepends the aggregate's
        // `policy { read X requires … }` gate to every body that reads X,
        // include that gate), and the read-seam filters of every aggregate its
        // body reads — a `policy { allow … / deny }` sentinel or a principal-
        // referencing tenancy floor narrows the handler's repository read just
        // as it narrows the derived `GET /<aggs>`.
        const gates: GateKind[] = handler.statements.some((s) => s.kind === "requires")
          ? ["requires"]
          : [];
        for (const aggName of handlerReadAggregates(handler.statements)) {
          const read = aggs.get(aggName);
          const reads = read ? (loweredAggregate(read).contextFilters ?? []) : [];
          if (reads.some(isAuthzFilter)) gates.push("policy");
          if (reads.some(isTenancyFilter)) gates.push("tenancy");
        }
        // `routes(of:)` writes a built-in's list read as a handler, which carries
        // the same stamped `false`.
        const ungatedBuiltin = handler.statements.some(
          (s) =>
            s.kind === "requires" &&
            isAlwaysDenyGate(s.expr) &&
            !!s.readGateOf &&
            !!aggs.get(s.readGateOf)?.builtin,
        );
        add(
          "explicitHandler",
          route.method.toUpperCase(),
          `${API_BASE_PATH}${route.path.startsWith("/") ? "" : "/"}${route.path}`,
          gates,
          ungatedBuiltin,
        );
      }
    }
  }
  return { gated, allRoutes };
}

// ---------------------------------------------------------------------------
// Refusal, read off the ladder
// ---------------------------------------------------------------------------

/** The ladder's surfaces, normalised: `gated` may be one probe or a list, and a
 *  probe may override the spec-level arms. */
function ladderSurfaces(spec: LadderSpec | undefined): (LadderSurface & { arms: LadderArms })[] {
  if (!spec) return [];
  const list = Array.isArray(spec.gated) ? spec.gated : [spec.gated];
  return list.map((g) => ({ ...g, arms: g.arms ?? spec.arms }));
}

/** A probe path as the census spells a route: query string dropped (a find's
 *  `?a=b` is not part of its route), and a literal uuid segment (a probe of an
 *  ABSENT row) read as the `{id}` placeholder — the ladder's own `{id}` is
 *  already the derivation's spelling. */
const probePath = (p: string): string =>
  samePlaceholders(
    p
      .split("?")[0]
      .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, "/{id}"),
  );

/** A route path with every path parameter spelled `{id}`: a route is the same
 *  route whatever its parameter is named (`/{key}` on a projection read is the
 *  ladder's `/{id}`). */
const samePlaceholders = (p: string): string => p.replace(/\{[A-Za-z_]\w*\}/g, "{id}");

/** `<METHOD> <path>` keys of every route a ladder probe REFUSES someone on,
 *  plus `tenant:<METHOD> <path>` for a route only the CROSS-TENANT rung
 *  refuses (credited to tenancy-only surfaces by `isSurfaceRefused`). */
function refusedRoutes(spec: LadderSpec | undefined): Set<string> {
  const out = new Set<string>();
  for (const s of ladderSurfaces(spec)) {
    if (s.absentRoute) continue;
    const route = `${s.method.toUpperCase()} ${probePath(s.path)}`;
    // A signed-in caller's refusal: an anonymous 401 only shows that the route
    // needs sign-in, not that its gate runs.
    if (isRefusal(s.arms.unauthorized) || s.arms.authorized === 403) out.add(route);
    if (isRefusal(s.arms.otherTenant)) out.add(`tenant:${route}`);
  }
  return out;
}

/** Is gated surface `s` refused by some ladder arm?  An authorization-rung
 *  refusal covers any surface; a cross-tenant refusal covers only a surface
 *  whose sole gate is the tenancy predicate (see `LadderArms.otherTenant`). */
function isSurfaceRefused(s: GatedSurface, refused: ReadonlySet<string>): boolean {
  const route = `${s.method} ${samePlaceholders(s.path)}`;
  if (refused.has(route)) return true;
  return s.gates.every((g) => g === "tenancy") && refused.has(`tenant:${route}`);
}

/** The gate, as data: one message per gated surface that is unrefused-and-
 *  unpinned, or pinned-but-now-refused.  Shared by the real cases and by the
 *  mutation proof below, so the proof exercises the SHIPPED logic. */
function censusFailures(
  c: Pick<CensusCase, "key" | "file">,
  surfaces: readonly GatedSurface[],
  refused: ReadonlySet<string>,
  pins: Record<string, string>,
): string[] {
  const unrefused = surfaces.filter((s) => !isSurfaceRefused(s, refused));
  const unrefusedKeys = new Set(unrefused.map((s) => s.key));
  const out: string[] = [];
  for (const s of unrefused) {
    if (s.key in pins) continue;
    out.push(
      `${c.key}: gated api surface \`${s.key}\` (gates: ${s.gates.join(", ")}) has NO caller ` +
        `that must be REFUSED. An authz gate driven only from the allowed side cannot be ` +
        `told apart from an absent one. Remedy: add a \`gated\` probe for ${s.method} ` +
        `${s.path} to the fixture's \`authzLadder\` (test/fixtures/corpus/` +
        `${c.key.replace(/^[a-z/]*\//, "")}.corpus.json) whose \`unauthorized\` arm expects ` +
        `401/403/404, or pin it with a reason in ${pinHome(c.key)}.`,
    );
  }
  for (const s of unrefused) {
    const reason = pins[s.key];
    if (reason === undefined) continue;
    const cls = Object.entries(R).find(([, v]) => v === reason)?.[0] as keyof typeof R | undefined;
    const misfit = cls === undefined ? "" : classMisfit(cls, s);
    if (misfit)
      out.push(
        `${c.key}: pin \`${s.key}\` is \`${cls}\`, which ${misfit} (gates: ${s.gates.join(", ")}). ` +
          `Pin it under the class that explains it (${pinHome(c.key)}).`,
      );
  }
  for (const key of Object.keys(pins)) {
    if (unrefusedKeys.has(key)) continue;
    const exists = surfaces.some((s) => s.key === key);
    out.push(
      `${c.key}: STALE pin \`${key}\` — ` +
        (exists
          ? "this surface now HAS a refused caller. Delete the pin in the same change that " +
            "added the ladder arm."
          : `no such gated surface in ${c.file} (the gate, or the route, was renamed or ` +
            "removed). Delete the pin.") +
        ` (${pinHome(c.key)})`,
    );
  }
  return out;
}

/** The gate each reason class explains: a pin's surface must carry it, so a
 *  pin cannot be moved to a class that does not describe the surface (out of
 *  a class the emitted census re-checks, say).  The two harness classes
 *  explain a limit of the runners, not a gate, and fit any surface. */
const CLASS_GATE: Readonly<Record<keyof typeof R, GateKind | null>> = {
  oneSeededId: null,
  notABehaviouralCase: null,
  rowDataGate: "requires",
  seededMembershipRole: "requires",
  admitsEveryCaller: "requires",
  requestDataGate: "requires",
  trailGate: "requires",
  importGateOnly: "requires",
  contradictoryGates: "requires",
  closedErasureRead: "requires",
  macroClosedGate: "requires",
  signedInGate: "requires",
  tenancyProvenByFixture: "tenancy",
  levelRuleByFixture: "tenancy",
  streamDenyByFixture: "policy",
  probeAnswersFalse: "requires",
  principalFreeGate: "policy",
  sharedTenancyIdentity: "tenancy",
  sharedPrincipalId: "tenancy",
  maskIsNotAStatus: "mask",
};

/** Why `cls` does not describe surface `s` (empty when it does). */
function classMisfit(cls: keyof typeof R, s: GatedSurface): string {
  const gate = CLASS_GATE[cls];
  if (gate !== null && !s.gates.includes(gate))
    return `explains a \`${gate}\` gate the surface does not carry`;
  if (cls === "probeAnswersFalse" && s.routeClass !== "gateProbe")
    return "explains a `can_<op>` probe route";
  return "";
}

/** Where a case's pins are written: a corpus fixture's in its sidecar, any
 *  other source's in `AUTHZ_GATE_PINS`. */
function pinHome(caseKey: string): string {
  const corpus = /^corpus\/(.+)$/.exec(caseKey);
  if (!corpus) return `AUTHZ_GATE_PINS["${caseKey}"] (test/ir/authz-gate-census-pins.ts)`;
  const sidecar = (id: string) => `test/fixtures/corpus/${id}.corpus.json`;
  const own = JSON.parse(fs.readFileSync(path.join(REPO, sidecar(corpus[1])), "utf8"));
  const home = own.authzGate === undefined && own.inherits ? own.inherits : corpus[1];
  return `${sidecar(home)} → "authzGate" (value: an R class name)`;
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

const LADDERS = loadAuthzLadders();

describe("authz gate census — every emitted gate has a refused caller or a pin", () => {
  it("censuses a non-trivial population", () => {
    // A silently-empty population is the classic way a census gate passes
    // without reaching anything (`experience_gathered.md` §63).
    expect(POPULATION.length).toBeGreaterThanOrEqual(60);
  });

  it("reads the ladder map the behavioural runners actually drive", () => {
    // If the literal ever stops being statically readable this fails here
    // rather than silently censusing against an empty ladder set — which would
    // turn every refusal into a pin-or-fail and read as a real finding.
    expect(Object.keys(LADDERS).length).toBeGreaterThanOrEqual(4);
    for (const [name, spec] of Object.entries(LADDERS)) {
      expect(
        ladderSurfaces(spec).length,
        `AUTHZ_LADDERS["${name}"] declares no gated probe`,
      ).toBeGreaterThan(0);
    }
  });

  it("pins only to a declared reason class", () => {
    // Matched by the `R.*` STRING (the pins store the value, not the key), so a
    // renamed class shows up as an unknown reason.  No per-class tally is
    // pinned: it is a pure function of the pins.
    const reasons = new Set<string>(Object.values(R));
    for (const surfaces of Object.values(AUTHZ_GATE_PINS))
      for (const reason of Object.values(surfaces))
        expect(reasons.has(reason), `pin reason is not one of the R.* constants: ${reason}`).toBe(
          true,
        );
  });

  it("pins no case that left the population", () => {
    const keys = new Set(POPULATION.map((c) => c.key));
    const orphans = Object.keys(AUTHZ_GATE_PINS).filter((k) => !keys.has(k));
    expect(
      orphans,
      `AUTHZ_GATE_PINS names cases that are no longer censused (renamed/deleted .ddd): ` +
        `${orphans.join(", ")}. Delete them.`,
    ).toEqual([]);
  });

  it("lists every source in the population that does not parse", async () => {
    // The other direction of the same ratchet: a `.ddd` the toolchain cannot
    // read is a bigger finding than an ungated route, and `examples/` outside
    // `acme.ddd` is parsed by no CI gate at all.
    const broken: string[] = [];
    for (const c of loadPopulation()) {
      try {
        await modelOf(c.source);
      } catch {
        broken.push(c.key);
      }
    }
    expect(
      broken.sort(),
      "the set of non-parsing sources changed. A repaired source drops out of " +
        "NON_PARSING_SOURCES (and joins the census with its own pins); a newly-broken one is a " +
        "regression, not an entry to add.",
    ).toEqual([...NON_PARSING_SOURCES].sort());
  }, 600_000);

  it("names an exemption for every censused fixture with no `test e2e` block", () => {
    // Reuses M-T9.13's register rather than minting a second one: a fixture
    // nothing boots cannot have a refused caller by construction.  The
    // intersection is asserted, so a fixture that GAINS an e2e block loses its
    // exemption here and its gates become real holes.
    const exempt = POPULATION.filter((c) => c.ladderKey === null && c.key.startsWith("corpus/"))
      .map((c) => c.key.slice("corpus/".length))
      .sort();
    expect(
      exempt,
      "the e2e-less corpus fixtures this census exempts are no longer exactly " +
        "E2E_LESS_CORPUS_FIXTURES (test/ir/api-caller-census-pins.ts). Do not add a second " +
        "exemption list — drain or extend that one.",
    ).toEqual([...E2E_LESS_CORPUS_FIXTURES].sort());
  });

  it("points every ladder probe at a route that still exists", async () => {
    // The ladder-side ratchet.  A probe whose route was renamed keeps passing
    // as long as the backend answers the expected status for the WRONG reason
    // (a 404 on a path that no longer exists is indistinguishable from a 404
    // the gate answered) — the exact shape `experience_gathered.md` §59 keeps
    // finding.  So every probe must resolve to a route the derivation knows.
    const byLadderKey = new Map(
      POPULATION.filter((c) => c.ladderKey !== null).map((c) => [c.ladderKey as string, c]),
    );
    const problems: string[] = [];
    for (const [name, spec] of Object.entries(LADDERS)) {
      const c = byLadderKey.get(name);
      if (!c) {
        problems.push(`AUTHZ_LADDERS["${name}"] names no censused case`);
        continue;
      }
      const { allRoutes } = surfacesOf(await modelOf(c.source));
      for (const s of ladderSurfaces(spec)) {
        const route = `${s.method.toUpperCase()} ${probePath(s.path)}`;
        if (s.absentRoute) {
          // The inverse claim: a probe that exists to see a route MISS must
          // not quietly start landing on a served route.
          if (allRoutes.has(route)) {
            problems.push(
              `AUTHZ_LADDERS["${name}"] marks \`${route}\` absentRoute, but ${c.file} serves it`,
            );
          }
        } else if (!allRoutes.has(route)) {
          problems.push(
            `AUTHZ_LADDERS["${name}"] probes \`${route}\`, which ${c.file} serves no longer`,
          );
        }
      }
    }
    expect(problems, `\n${problems.join("\n")}\n`).toEqual([]);
  }, 600_000);

  for (const c of POPULATION) {
    it(`${c.key}`, async () => {
      const { gated } = surfacesOf(await modelOf(c.source));
      if (c.exempt) {
        // An e2e-less fixture is exempt from the REQUIREMENT, never from the
        // count — and never from the ratchet either: a pin here would be
        // meaningless (nothing can drain it without an e2e block first), so
        // pinning one is a mistake worth failing on.
        expect(
          AUTHZ_GATE_PINS[c.key],
          `${c.key} is on E2E_LESS_CORPUS_FIXTURES, so its gated surfaces are exempt — a pin ` +
            "here cannot be drained and would go stale silently. Delete it; the whole-fixture " +
            "gap is already recorded in that register.",
        ).toBeUndefined();
        return;
      }
      const refused =
        c.ladderKey === null ? new Set<string>() : refusedRoutes(LADDERS[c.ladderKey]);
      const failures = censusFailures(
        c,
        censused(c.key, gated),
        refused,
        AUTHZ_GATE_PINS[c.key] ?? {},
      );
      expect(failures, `\n${failures.join("\n\n")}\n`).toEqual([]);
    }, 120_000);
  }

  it("censuses the ungated built-ins in their witnesses", async () => {
    const seen: string[] = [];
    for (const c of POPULATION.filter((p) => UNGATED_BUILTIN_WITNESSES.has(p.key))) {
      const { gated } = surfacesOf(await modelOf(c.source));
      for (const s of gated) if (s.ungatedBuiltin) seen.push(s.key);
    }
    expect(seen.sort()).toEqual([
      "explicitHandler GET /api/access",
      "explicitHandler GET /api/access_records",
      "explicitHandler GET /api/access_records/{id}",
      "explicitHandler GET /api/access_via/{id}",
      "explicitHandler GET /api/audit/trail",
      "explicitHandler GET /api/audit/trail_via/{id}",
      "explicitHandler GET /api/audit_entries",
      "explicitHandler GET /api/audit_entries/{id}",
      "explicitHandler GET /api/dead_letters",
      "explicitHandler GET /api/dead_letters/{id}",
      "explicitHandler GET /api/ops/stuck",
      "explicitHandler GET /api/ops/stuck_direct/{id}",
      "explicitHandler GET /api/ops/stuck_via/{id}",
      "find GET /api/access_records",
      "find GET /api/audit_entries",
      "find GET /api/dead_letters",
      "getById GET /api/access_records/{id}",
      "getById GET /api/audit_entries/{id}",
      "getById GET /api/dead_letters/{id}",
      "operation POST /api/dead_letters/{id}/discard",
      "operation POST /api/dead_letters/{id}/retry",
    ]);
  }, 120_000);

  it("records the census totals it measured", async () => {
    // The number this census exists to produce, computed rather than narrated —
    // the mistake `api-caller-census-pins`' prose tallies made twice.  Bounds
    // rather than an exact figure, because the corpus grows: what matters is
    // that the population is reached (a zero here is the vacuous pass) and that
    // the REFUSED count cannot silently fall to nothing.
    let gatedTotal = 0;
    let refusedTotal = 0;
    let exemptTotal = 0;
    for (const c of POPULATION) {
      const gated = censused(c.key, surfacesOf(await modelOf(c.source)).gated);
      gatedTotal += gated.length;
      if (c.exempt) {
        exemptTotal += gated.length;
        continue;
      }
      const refused =
        c.ladderKey === null ? new Set<string>() : refusedRoutes(LADDERS[c.ladderKey]);
      refusedTotal += gated.filter((s) => isSurfaceRefused(s, refused)).length;
    }
    const pinned = Object.values(AUTHZ_GATE_PINS).reduce((n, m) => n + Object.keys(m).length, 0);
    expect(
      gatedTotal,
      "no gated surface was censused — the enumeration has broken",
    ).toBeGreaterThan(80);
    expect(
      refusedTotal,
      "no gated surface has a refused caller any more — either every ladder arm was deleted or " +
        "the route matching has broken (which reads identically to a drained census)",
    ).toBeGreaterThanOrEqual(8);
    expect(
      exemptTotal + pinned + refusedTotal,
      "the three buckets do not account for every gated surface",
    ).toBe(gatedTotal);
  }, 600_000);
});

// ---------------------------------------------------------------------------
// Mutation proof — the gate must FAIL on a seeded defect.  Inline sources, so
// no real fixture is mutated.  (The LADDER proof — a no-op `requires` in the
// create emitter, caught by the arm this change added and NOT by the e2e — is
// recorded in `authz-gate-census-pins.ts`; it needs a booted backend, so it
// cannot live in the fast suite.)
// ---------------------------------------------------------------------------

const MUT_SOURCE = `
system Mut {
  roles { agent }
  user { id: string  role: string }
  subdomain Core {
    context Ops has handlers {
      aggregate Widget is optimisticallyConcurrent, has crud {
        name: string
        operation rename(to: string) requires currentUser.role == agent {
          name := to
        }
      }
    }
  }
  api OpsApi has routes(of: Core)
  storage primary { type: postgres }
  resource widgetState { for: Ops, kind: state, use: primary }
  deployable d {
    platform: node
    contexts: [Ops]
    dataSources: [widgetState]
    serves: OpsApi
    port: 3000
    auth: required
  }
}
`;

const MUT_CASE = { key: "mutation/widget", file: "(inline)" };

/** A ladder that REFUSES the guarded operation — the shape a drain writes. */
const MUT_LADDER: LadderSpec = {
  seed: { path: "/api/widgets", body: { name: "a" } },
  gated: { method: "POST", path: "/api/widgets/{id}/rename", body: { to: "b" } },
  arms: { anonymous: null, unauthorized: 403, authorized: 204 },
};

/** The same ladder with the denial arm removed — a probe that only ever drives
 *  the ALLOWED side, which is the instrument this census exists to reject. */
const MUT_LADDER_ALLOWED_ONLY: LadderSpec = {
  ...MUT_LADDER,
  arms: { anonymous: null, unauthorized: null, authorized: 204 },
};

describe("authz gate census — mutation proof", () => {
  it("FAILS, naming the surface, when a gated operation has no refused caller", async () => {
    const { gated } = surfacesOf(await modelOf(MUT_SOURCE));
    const surface = gated.find((s) => s.key === "operation POST /api/widgets/{id}/rename");
    // The gate is real and lifted…
    expect(surface, `censused surfaces: ${gated.map((s) => s.key).join(", ")}`).toBeDefined();
    expect(surface?.gates).toContain("requires");

    const failures = censusFailures(MUT_CASE, gated, new Set(), {});
    const named = failures.filter((f) => f.includes("`operation POST /api/widgets/{id}/rename`"));
    expect(
      named.length,
      `expected a failure naming the guarded rename, got:\n${failures.join("\n")}`,
    ).toBe(1);
    expect(named[0]).toContain("gates: requires");
    expect(named[0]).toContain("has NO caller that must be REFUSED");
    expect(named[0]).toContain("whose `unauthorized` arm expects 401/403/404");
    expect(named[0]).toContain("or pin it with a reason in AUTHZ_GATE_PINS");
  });

  it("FAILS a pin whose class does not describe the surface", async () => {
    const { gated } = surfacesOf(await modelOf(MUT_SOURCE));
    const key = "operation POST /api/widgets/{id}/rename";
    expect(censusFailures(MUT_CASE, gated, new Set(), { [key]: R.rowDataGate })).toEqual([]);
    const failures = censusFailures(MUT_CASE, gated, new Set(), { [key]: R.maskIsNotAStatus });
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(
      "is `maskIsNotAStatus`, which explains a `mask` gate the surface does not carry",
    );
  });

  it("STILL FAILS when the ladder drives only the ALLOWED side", async () => {
    // The whole point of the census: a probe whose only arm is `authorized`
    // passes just as well against a gate emitted as a no-op.
    const { gated } = surfacesOf(await modelOf(MUT_SOURCE));
    const failures = censusFailures(MUT_CASE, gated, refusedRoutes(MUT_LADDER_ALLOWED_ONLY), {});
    expect(failures.some((f) => f.includes("operation POST /api/widgets/{id}/rename"))).toBe(true);
  });

  it("goes GREEN for that surface once a REFUSING ladder arm exists", async () => {
    const { gated } = surfacesOf(await modelOf(MUT_SOURCE));
    const refused = refusedRoutes(MUT_LADDER);
    expect(refused).toContain("POST /api/widgets/{id}/rename");
    expect(
      censusFailures(MUT_CASE, gated, refused, {}).filter((f) =>
        f.includes("operation POST /api/widgets/{id}/rename"),
      ),
    ).toEqual([]);
  });

  it("FAILS on a STALE pin — the surface gained a refused caller", async () => {
    const { gated } = surfacesOf(await modelOf(MUT_SOURCE));
    const failures = censusFailures(MUT_CASE, gated, refusedRoutes(MUT_LADDER), {
      "operation POST /api/widgets/{id}/rename": "pinned yesterday",
    });
    expect(
      failures.some((f) => f.includes("STALE pin `operation POST /api/widgets/{id}/rename`")),
    ).toBe(true);
    expect(failures.find((f) => f.includes("STALE pin"))).toContain("Delete the pin");
  });

  it("FAILS on a STALE pin — the gated surface no longer exists", async () => {
    const { gated } = surfacesOf(await modelOf(MUT_SOURCE));
    const failures = censusFailures(MUT_CASE, gated, new Set(), {
      "operation POST /api/widgets/{id}/renamed_away": "pinned yesterday",
    });
    expect(
      failures.some((f) => f.includes("STALE pin `operation POST /api/widgets/{id}/renamed_away`")),
    ).toBe(true);
    expect(failures.find((f) => f.includes("STALE pin"))).toContain("renamed or removed");
  });

  it("counts an UNGATED surface as no surface at all", async () => {
    // The inverse mistake — a census that flags every route would be satisfied
    // by pinning everything and would say nothing about gates.
    const { gated } = surfacesOf(await modelOf(MUT_SOURCE));
    expect(gated.map((s) => s.key)).not.toContain("getById GET /api/widgets/{id}");
    expect(gated.map((s) => s.key)).not.toContain("create POST /api/widgets");
  });
});

// A routed handler is a gated surface when its body reads an aggregate guarded
// by `policy { read X requires … }` (enrichment prepends the gate) or by a
// read-seam filter — not only when it spells a `requires` itself.
const MUT_HANDLER_SOURCE = `
system MutHandler {
  roles { agent }
  user { id: string  role: string }
  subdomain Core {
    context Ops has handlers {
      aggregate Widget is optimisticallyConcurrent, has crud { name: string }
      aggregate Gadget is optimisticallyConcurrent, has crud { name: string }
      criterion ByName(name: string) of Widget = this.name == name
      policy { read Widget requires currentUser.role == agent }
      query GetWidget { name: string }
      queryHandler GetWidget(q: GetWidget): Widget {
        if let w = Widget.find(ByName(q.name)) { return w } else { notFound }
      }
      query GetGadget { gadgetId: Gadget id }
      queryHandler GetGadget(q: GetGadget): Gadget {
        let g = Gadget.get(q.gadgetId)
        return g
      }
    }
  }
  api OpsApi has routes(of: Core) {
    route GET "/widgets/by_name/{name}" send Ops.GetWidget
    route GET "/gadgets/one/{gadgetId}" send Ops.GetGadget
  }
  storage primary { type: postgres }
  resource st { for: Ops, kind: state, use: primary }
  deployable d {
    platform: node
    contexts: [Ops]
    dataSources: [st]
    serves: OpsApi
    port: 3000
    auth: required
  }
}
`;

describe("authz gate census — routed handler reads", () => {
  it("counts a handler that reads a read-gated aggregate, not one over an ungated aggregate", async () => {
    const { gated, allRoutes } = surfacesOf(await modelOf(MUT_HANDLER_SOURCE));
    const keys = gated.map((s) => s.key);
    expect(keys).toContain("explicitHandler GET /api/widgets/by_name/{name}");
    expect(keys).not.toContain("explicitHandler GET /api/gadgets/one/{gadgetId}");
    expect(allRoutes).toContain("GET /api/gadgets/one/{gadgetId}");
    const failures = censusFailures(
      { key: "mutation/handler", file: "(inline)" },
      gated,
      new Set(),
      {},
    );
    expect(
      failures.some((f) => f.includes("explicitHandler GET /api/widgets/by_name/{name}")),
    ).toBe(true);
  });
});
