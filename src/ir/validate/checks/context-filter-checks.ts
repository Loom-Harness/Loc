// -------------------------------------------------------------------------
// Split out of system-checks.ts by packet 2.6 (wave-2) — mechanical move,
// no logic change.  (The `ignoring` filter-bypass section keeps its own
// header below the capability-filter one — no duplication with the
// reattached comment.)
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { platformOwnsBackend } from "../../../language/validators/data/platform-rules.js";
import { factsFor } from "../../../platform/metadata.js";
import { repoOpVerb } from "../../../util/repository-contract.js";
import type {
  AggregateIR,
  BoundedContextIR,
  Bypassing,
  DeclaredSystemIR,
  ExprIR,
  SystemIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { exprUsesCurrentUser } from "../../types/loom-ir.js";
import { loweredAggregate } from "../../types/lowered.js";
import type { OriginRef } from "../../types/origin.js";
import { type Body, type BodyKind, eachContextBody } from "../../util/bodies.js";
import { concretesOf } from "../../util/inheritance.js";
import { writtenByMembershipEntry } from "../../util/membership-aggregate.js";
import { projectionSourceContext } from "../../util/projection-source.js";
import { TENANCY_SELF_SCOPE_ORIGIN, TENANT_OWNED_CAPABILITY } from "../../util/tenant-stance.js";
import {
  walkExprDeep,
  walkStmtExprsDeep,
  walkTestStmtExprsDeep,
  walkWorkflowStmtExprsDeep,
  walkWorkflowStmtsDeep,
} from "../../util/walk.js";
import { writtenName } from "../../util/written-name.js";
import type { LoomDiagnostic } from "./diagnostic.js";

// ---------------------------------------------------------------------------
// Capability-filter support on the Hono and Phoenix backends (partial
// today).  A `filter <expr>` capability installs at the query layer on
// every read.  On .NET it rides EF Core's `HasQueryFilter` (global,
// DI-resolved) — no restriction.  Hono AND-s the predicate into each
// Drizzle read site; Phoenix AND-s it into each Ecto read.  Two cases are
// not yet wired on either and would otherwise emit silently-wrong query
// behaviour (a soft-delete / tenancy-isolation footgun), so reject them
// with a clear error instead:
//
//   1. Principal-referencing filters (`this.tenantId ==
//      currentUser.tenantId`).  Binding the request principal into the
//      always-on read path is deferred (Hono: thread through findById +
//      callers; Phoenix: an actor-bound Ecto `where:`) — see
//      https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/criterion-everywhere.md.
//   2. Non-relational shapes (`shape: document` / `shape: embedded`).
//      Fields live inside a jsonb column, so `this.isDeleted` is not a
//      top-level column the predicate can reference without JSON-path
//      lowering — deferred.  (Phoenix only emits relational anyway, so
//      the saving-shape validator usually blocks this upstream.)
//
// Non-principal capability filters on a relational aggregate
// (`filter not this.isDeleted`) ARE emitted on both backends.
// ---------------------------------------------------------------------------
// Java/JPA gate: a SINGLE (non-collection) containment has no clean
// unidirectional JPA mapping with the FK on the part table (the shared
// schema's shape) — @OneToOne + @JoinColumn puts the FK on the owner,
// and mappedBy needs an entity-typed back-reference the domain model
// doesn't carry.  Fail fast (the parity contract: never silently
// downgrade) until the shadow-parent mapping lands.  Collection
// containments (the overwhelmingly common case) are fully supported via
// unidirectional @OneToMany.

export function validateContextFilterSupport(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const m of sys.subdomains) for (const c of m.contexts) ctxByName.set(c.name, c);

  // Every backend family x every saving shape wires capability filters, so this
  // gate carries no per-backend deferral table — including elixir +
  // `shape: document`, which evaluates the predicate IN-APP over the rehydrated
  // `%<Agg>.Data{}` embed on every read (`vanillaDocCapabilityFilter`).  A
  // stale deferral table is worse than none: it reads as an authoritative
  // statement of what a backend cannot do, and sends the author to a
  // workaround they do not need.
  //
  // What this check DOES enforce is shape- and backend-independent: a principal-referencing filter needs a REQUEST PRINCIPAL to scope
  // by.  Without `auth: required` on the deployable and a system `user {}`
  // block there is no actor at all — node opens every `work` for nobody, python
  // emits no ambient accessor, elixir has no `current_user` to thread,
  // and .NET's `HasQueryFilter` NREs on `RequestContext.Current!.CurrentUser!`
  // on every read (finding 20 / B16).  Mirrors the `validateStampSupport`
  // precedent with a clear, actionable error.
  //
  // Scoped to backend deployables: a deployable with no database read path
  // never carries a capability filter to begin with.
  for (const dep of sys.deployables) {
    if (!platformOwnsBackend(dep.platform)) continue;
    if (dep.auth?.required && sys.user) continue;
    for (const ctxName of dep.contextNames) {
      const ctx = ctxByName.get(ctxName);
      if (!ctx) continue;
      for (const agg of ctx.aggregates) {
        const filters = loweredAggregate(agg).contextFilters;
        if (!filters.some((p) => exprUsesCurrentUser(p))) continue;
        diags.push({
          severity: "error",
          code: "loom.context-filter-no-principal",
          message: diagMessage("loom.context-filter-no-principal", {
            name: dep.name,
            platform: dep.platform,
            ctxName,
            aggName: agg.name,
          }),
          source: `${sys.name}/${dep.name}`,
          origin: dep.origin,
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// `ignoring` filter-bypass support gate (named-filter-bypass.md §11).
//
// A read (repository `find`, or inline `Repo.all(...)`/`Repo.run`)
// may carry an `ignoring *` / `ignoring <Cap>, …` clause that bypasses a
// capability's query-filter(s).  Two fail-fast gates run over the FULLY-
// RESOLVED IR (the capability provenance lives on `agg.contextFilterOrigins`):
//
//   loom.filter-bypass-unknown-capability — `ignoring X` where the target
//       aggregate does NOT implement capability X (X ∉ agg.capabilities).
//   loom.filter-bypass-no-filter — X is implemented but contributes NO filter
//       (X ∉ agg.contextFilterOrigins), e.g. `ignoring timestamped` (stamps-only).
//       `ignoring *` is a harmless no-op when the aggregate has zero capability
//       filters (only an EXPLICIT named cap errors) — bypassing "all of nothing"
//       is intent-neutral, whereas naming a specific cap that contributes no
//       filter is a likely authoring mistake.
//
// Every backend honors the bypass: dotnet (EF `IgnoreQueryFilters`), node
// (Drizzle omits the bypassed conjunct from the `and(...)` chain), elixir (plain
// Ecto omits the bypassed `where:`), java (§11.6 hybrid — a bypassed capability
// leaves the always-on `@SQLRestriction` for a bypassable Hibernate named
// `@Filter`, which a bypassing read disables via
// `session.disableFilter`/`enableFilter`; principal filters omit the JPQL
// conjunct; document repos re-apply promoted caps per-find), and python
// (one `do_orm_execute` hook adds every restriction as `with_loader_criteria`;
// a bypassing read carries the `ignoring` execution option naming what it
// drops, and a shared `run_<retrieval>` names the union of its inline
// call-sites' bypasses).  A new backend must OMIT the bypassed
// predicate before it ships — accepting `ignoring` while silently filtering is
// the regression `backend-parity-gates.test.ts` pins against.
// ---------------------------------------------------------------------------

/** A read carrying an `ignoring` clause, plus the aggregate it targets and a
 *  human-readable site label for diagnostics. */

interface BypassRead {
  bypassAll?: boolean;
  bypassCaps?: string[];
  aggName: string;
  /** The context `aggName` is declared in, when it is not the one hosting the
   *  read — a query-time projection may read another context's aggregate. */
  aggContext?: BoundedContextIR;
  site: string;
  /** The body a `membership using` entry wrote around the read: its `ignoring`
   *  is not the author's to change, and its gate and row condition come with it. */
  fromMembership?: boolean;
}

const fromMembership = (n: { origin?: OriginRef }): Pick<BypassRead, "fromMembership"> =>
  writtenByMembershipEntry(n) ? { fromMembership: true } : {};

/** One read inside a body, with the parts that can carry its `ignoring`. */
interface InlineRead {
  aggName: string;
  /** How the message cites it: the `let` it binds, else the call. */
  what: string;
  stances: readonly (Bypassing | undefined)[];
}

/** The read `e` makes: a domain service's, or one of a context test, which reads
 *  through the aggregate's name. */
function readOfExpr(e: ExprIR): InlineRead | undefined {
  if (e.kind === "call" && e.callKind === "repo-read") {
    const r = e.repoRead;
    return {
      aggName: r.aggregate,
      // A verb the contract lacks (`loom.repo-unknown-read`) is cited as written.
      what: `read '${r.aggregate}.${r.op === "unknown-read" ? e.name : repoOpVerb(r.op)}(…)'`,
      stances: [r, r.key, r.bypassRead],
    };
  }
  if (e.kind === "method-call" && e.bypassRead && e.receiver.kind === "ref")
    return {
      aggName: e.receiver.name,
      what: `read '${e.receiver.name}.find(…)'`,
      stances: [e.bypassRead],
    };
  return undefined;
}

/** The read the workflow statement `s` itself makes. */
function readOfStmt(s: WorkflowStmtIR): InlineRead | undefined {
  if (s.kind !== "repo-run" && s.kind !== "repo-let" && s.kind !== "if-let") return undefined;
  if (s.kind === "if-let" && s.op === "bound") return undefined;
  return {
    aggName: s.aggName,
    what: `inline read '${writtenName(s)}'`,
    stances: s.kind === "repo-run" ? [s] : [s.key, s.bypassRead],
  };
}

/** Every read of a body, at any depth. */
function readsOf(b: Body): InlineRead[] {
  const out: (InlineRead | undefined)[] = [];
  const expr = (e: ExprIR): void => {
    out.push(readOfExpr(e));
  };
  switch (b.form) {
    case "expr":
      walkExprDeep(b.expr, expr);
      break;
    case "stmts":
      for (const s of b.stmts) walkStmtExprsDeep(s, expr);
      break;
    case "workflow":
      for (const root of b.stmts) {
        walkWorkflowStmtsDeep(root, (s) => out.push(readOfStmt(s)));
        walkWorkflowStmtExprsDeep(root, expr);
      }
      break;
    case "test":
      for (const s of b.stmts) walkTestStmtExprsDeep(s, expr);
      break;
    default: {
      const _exhaustive: never = b;
      void _exhaustive;
    }
  }
  return out.filter((r): r is InlineRead => r !== undefined);
}

const BODY_WORDS: Partial<Record<BodyKind, string>> = {
  "command-handler": "commandHandler",
  "query-handler": "queryHandler",
  "domain-service": "domainService",
};

/** The body as a message names it (`workflow 'x'`, `domainService 'S.op'`). */
function bodyLabel(b: Body): string {
  if (b.workflow) return `workflow '${b.workflow.name}'`;
  const kind = b.entry ?? b.kind;
  const path = b.source.split("/").slice(1).join(".");
  return `${BODY_WORDS[kind] ?? kind.replaceAll("-", " ")} '${path}'`;
}

/** Every `ignoring`-bearing read in a context, paired with its target
 *  aggregate: those in its bodies, of whatever kind, and its query-time
 *  projections, whose `ignoring` stands on the declaration.  The repository
 *  methods and retrievals a widened read runs are derived from the read, so
 *  they are not listed again. */

function bypassReadsInContext(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): BypassRead[] {
  const out: BypassRead[] = [];
  // Every kind of body may read, so none is left out.
  eachContextBody(ctx, {}, (b) => {
    for (const read of readsOf(b)) {
      const bypassCaps = read.stances.flatMap((s) => s?.bypassCaps ?? []);
      const bypassAll = read.stances.some((s) => s?.bypassAll);
      if (!bypassAll && bypassCaps.length === 0) continue;
      out.push({
        bypassAll,
        bypassCaps,
        aggName: read.aggName,
        site: `${bodyLabel(b)} ${read.what}`,
        ...fromMembership(b.workflow ?? (b.decl as { origin?: OriginRef })),
      });
    }
  });
  // A query-time projection's `ignoring` clause bypasses its `from` source
  // aggregate's capability filters — same triage as any other read.
  for (const p of ctx.projections ?? []) {
    const q = p.query;
    if (!q?.source) continue;
    if (q.bypassAll || (q.bypassCaps?.length ?? 0) > 0) {
      const home = projectionSourceContext(p, ctx, contexts);
      out.push({
        bypassAll: q.bypassAll,
        bypassCaps: q.bypassCaps,
        aggName: q.source,
        ...(home && home !== ctx ? { aggContext: home } : {}),
        site: `query-time projection '${p.name}'`,
        ...fromMembership(p),
      });
    }
  }
  return out;
}

/** Capitalize the first letter of a diagnostic site label (sentence-start). */

function capitalizeSite(s: string): string {
  return s.length === 0 ? s : `${s[0]!.toUpperCase()}${s.slice(1)}`;
}

/** The aggregate a bypassing read targets, in its declaring context, and the
 *  concrete aggregates its rows are (`rows`): the read of an abstract base runs
 *  each one's own, with that one's filters. */
function bypassTarget(
  read: BypassRead,
  host: BoundedContextIR,
): { agg: AggregateIR | undefined; rows: readonly AggregateIR[]; ctxName: string } {
  const home = read.aggContext ?? host;
  const agg = home.aggregates.find((a) => a.name === read.aggName);
  return { agg, rows: agg ? concretesOf(agg, home.aggregates) : [], ctxName: home.name };
}

/** The verdict needs only the read and its target aggregate, so it runs per
 *  context whether or not a deployable hosts it: a wrong capability name is
 *  wrong before anything generates the read. */
export function validateFilterBypassSupport(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  diags: LoomDiagnostic[],
): void {
  for (const read of bypassReadsInContext(ctx, contexts)) {
    const { agg, ctxName: aggCtxName } = bypassTarget(read, ctx);
    const caps = new Set(agg?.capabilities ?? []);
    const filterOrigins = new Set(
      (agg ? loweredAggregate(agg).contextFilterOrigins : []).filter((o): o is string => o != null),
    );
    // Per named capability: must be implemented AND contribute a filter.
    //    `ignoring *` skips both checks (it's keyed on nothing specific).
    for (const cap of read.bypassCaps ?? []) {
      if (!caps.has(cap)) {
        diags.push({
          severity: "error",
          code: "loom.filter-bypass-unknown-capability",
          message: diagMessage("loom.filter-bypass-unknown-capability", {
            site: capitalizeSite(read.site),
            ctxName: aggCtxName,
            aggName: read.aggName,
            cap,
          }),
          source: ctx.name,
          origin: ctx.origin,
        });
      } else if (!filterOrigins.has(cap)) {
        diags.push({
          severity: "error",
          code: "loom.filter-bypass-no-filter",
          message: diagMessage("loom.filter-bypass-no-filter", {
            site: capitalizeSite(read.site),
            ctxName: aggCtxName,
            aggName: read.aggName,
            cap,
          }),
          source: ctx.name,
          origin: ctx.origin,
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Tenancy-bypass loudness gate (`loom.tenancy-filter-bypass`).
//
// `ignoring tenantOwned` / `ignoring *` is the LEGITIMATE escape hatch for a
// deliberate platform-admin cross-tenant report, and this check keeps it
// working — it is a warning, never an error.  What it is NOT is a quiet one:
// unlike `ignoring softDeletable` (which widens a read to rows the caller's
// own tenant already owns), dropping the tenancy conjunct removes the SECURITY
// BOUNDARY the feature exists to provide — the emitted query loses its
// `tenant_id = <claim>` predicate entirely and answers with every tenant's
// rows.
//
// So the warning is unconditional on the `auth { enforcement: }` mode:
//
//   * `enforcement: opt` (the language default until M-T3.1; now an explicit
//     opt-out) runs no ungated-read gate at all, so before this check a one-word `ignoring tenantOwned` on an
//     un-`requires`d projection validated 0 errors / 0 warnings while serving
//     cross-tenant totals to any authenticated caller.
//   * `enforcement: denyByDefault` catches only the ABSENCE of a gate
//     (`loom.default-deny-ungated`) — and `requires true` satisfies it while
//     leaking just as hard.  "Has some gate" is therefore the wrong question;
//     "does this read drop the tenant filter" is the right one, and it is the
//     only one this check asks.
//
// Non-vacuity is the point of the two conditions below: the warning fires
// ONLY when the bypass actually drops a TENANCY-origin filter that is in
// scope — never for `ignoring softDeletable`, never for `ignoring *` on an
// aggregate with no tenancy filter, never on a named bypass of some other
// capability.
// ---------------------------------------------------------------------------

/** The tenancy-origin filters a read's `ignoring` clause drops, as
 *  human-readable clause names.  They are those of every concrete aggregate the
 *  read answers: a subtype that adds `tenantOwned` is named when its base, which
 *  the read names, does not carry it.  Empty when the bypass touches no tenancy
 *  filter — the silent, legitimate case (`ignoring softDeletable`, `ignoring *`
 *  on an untenanted aggregate). */
function droppedTenancyFilters(
  read: BypassRead,
  agg: AggregateIR | undefined,
  rows: readonly AggregateIR[],
): string[] {
  const filtered = (a: AggregateIR, origin: string): boolean =>
    loweredAggregate(a).contextFilterOrigins.includes(origin);
  const dropped: string[] = [];
  const named = (read.bypassCaps ?? []).includes(TENANT_OWNED_CAPABILITY);
  const owned = rows.filter((a) => filtered(a, TENANT_OWNED_CAPABILITY));
  if ((named || read.bypassAll) && agg && owned.length > 0) {
    const whose = filtered(agg, TENANT_OWNED_CAPABILITY) ? "" : ` of ${quotedNames(owned)}`;
    dropped.push(`the '${TENANT_OWNED_CAPABILITY}' tenant floor${whose}`);
  }
  // The registry's DERIVED self-scope filter (`this.id == currentUser.<claim>`)
  // carries the `tenancy` origin, which is not a capability name — only
  // `ignoring *` can reach it (a named `ignoring tenancy` is already refused by
  // `loom.filter-bypass-unknown-capability`).
  if (read.bypassAll && rows.some((a) => filtered(a, TENANCY_SELF_SCOPE_ORIGIN))) {
    dropped.push("the tenant-registry self-scope filter");
  }
  return dropped;
}

const quotedNames = (aggs: readonly AggregateIR[]): string =>
  aggs.map((a) => `'${a.name}'`).join(", ");

/** The frozen backends that host context `name`. */
function frozenHosts(sys: SystemIR, name: string): string[] {
  return sys.deployables
    .filter((d) => d.contextNames.includes(name) && factsFor(d.platform)?.frozen === true)
    .map((d) => d.name);
}

/** What still narrows a read whose `ignoring` drops the tenant floor. */
function whatStays(rows: readonly AggregateIR[], frozen: readonly string[]): string {
  const ruled = rows.filter((a) => a.rowScopeSplit?.read).map((a) => a.name);
  if (ruled.length === 0)
    return "A 'deny' and the aggregate's own 'filter's still apply, and nothing else narrows it.";
  const rules = `The 'allow … on ${ruled.join(", ")}' rules, a 'deny' and the aggregate's own 'filter's still apply`;
  return frozen.length === 0
    ? `${rules}.`
    : `${rules}, except on ${frozen.map((d) => `'${d}'`).join(", ")}: its frozen backend drops the 'allow' rules too.`;
}

/** Warn on every read whose `ignoring` clause drops a tenancy filter —
 *  model-level, so it is independent of both the hosting deployable and the
 *  `auth { enforcement: }` mode (see the header above).  Walking contexts
 *  rather than deployables also keeps it at exactly one diagnostic per read,
 *  where the support gate above deliberately reports per hosting deployable. */
export function validateTenancyFilterBypass(sys: SystemIR, diags: LoomDiagnostic[]): void {
  if (!sys.tenancy) return;
  const contexts = sys.subdomains.flatMap((m) => m.contexts);
  for (const mod of sys.subdomains) {
    for (const ctx of mod.contexts) {
      for (const read of bypassReadsInContext(ctx, contexts)) {
        if (read.fromMembership) continue;
        const { agg, rows, ctxName: aggCtxName } = bypassTarget(read, ctx);
        const dropped = droppedTenancyFilters(read, agg, rows);
        if (dropped.length === 0) continue;
        diags.push({
          severity: "warning",
          code: "loom.tenancy-filter-bypass",
          message: diagMessage("loom.tenancy-filter-bypass", {
            site: capitalizeSite(read.site),
            ctxName: aggCtxName,
            aggName: read.aggName,
            dropped: dropped.join(" and "),
            clause: read.bypassAll ? "*" : TENANT_OWNED_CAPABILITY,
            stays: whatStays(rows, frozenHosts(sys, aggCtxName)),
          }),
          source: `${sys.name}/${ctx.name}`,
          origin: ctx.origin,
        });
      }
    }
  }
}
