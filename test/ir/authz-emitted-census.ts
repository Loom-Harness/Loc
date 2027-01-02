// The EMITTED-SOURCE authorization census (M-T9.41) — the engine.
//
// `authz-gate-census.test.ts` (M-T9.28 slice 2) asks, of the enriched IR, which
// route surfaces carry an authorization gate.  That answers "was the gate
// DERIVED?".  It cannot answer "was the gate APPLIED?", and the two historical
// leaks this mission names were both of the second kind — the IR was correct
// and the emitted read was not:
//
//   * F2-ADP-1 (#2668 wave 1) — `find … ignoring *` on a `policy { deny }`
//     aggregate: .NET dropped the always-false deny conjunct with the bypass
//     (Dapper omitted the `1 = 0` term; EF called the parameterless
//     `IgnoreQueryFilters()`), serving read-denied rows.
//   * audit A1 (`projection-agg-filters`' minting defect, 9b9bed126) — a
//     query-time projection AGGREGATION reads the source table directly, and
//     four targets ANDed in only the projection's own `where`: a cross-tenant
//     COUNT/SUM.
//
// So this census reads EMITTED CODE.  Per backend (and per persistence adapter
// where the filter renders differently), it LOCATES every read of a filtered
// aggregate's storage — every repository method, every projection handler —
// classifies the read against the IR (root read / declared find / projection /
// command load / write), and asserts the site carries each conjunct the IR says
// applies to it, and DROPS each conjunct an `ignoring` clause bypasses.  The
// sweep is over the axis the leaks travelled on (every storage read the
// generator produced), not a spot check of the reads someone thought to test;
// a read site the census cannot classify FAILS rather than being skipped, so a
// new read path is censused the day it is emitted.
//
// Two further sweeps ride the same scope machinery:
//   * `requires` GATES — every `requires` gate the IR census enumerates is
//     located in the emitted source by its 403 detail literal, inside a scope
//     the gate's surface names (op / find / projection / …).  On node a site is
//     a guard the running app reaches, or an awaited call of a gated function
//     holding one: a gate no body calls protects nothing (`node-calls.ts`);
//   * `mask unless` CLOSURE — every emitted serializer that writes a masked
//     field's wire key must also carry that field's mask predicate.
//
// This file is the engine; the gates and the pins are in
// `authz-emitted-census-gate.ts` / `authz-emitted-census-pins.ts`.  It reads
// `generateSystems` output alone — text, and for node the calls the TypeScript
// checker resolves in it.  No boot, no docker.

import { queryModuleName } from "../../src/generator/elixir/find-facade-name.js";
import { contextFiles } from "../../src/generator/typescript/layout.js";
import { maskedReadPredicates } from "../../src/ir/enrich/mask-members.js";
import { polymorphicReadFor } from "../../src/ir/enrich/read-scope.js";
import { withWidenedLoads } from "../../src/ir/enrich/widened-loads.js";
import { workflowStartOperation } from "../../src/ir/plan/command-bus.js";
import { callGates, routedGates } from "../../src/ir/plan/gate-ladder.js";
import { pageMethodName, queryMethodName } from "../../src/ir/plan/query-method.js";
import type { RoutedHandler } from "../../src/ir/plan/route-handler.js";
import { resolveRoute } from "../../src/ir/plan/route-handler.js";
import { pagedReturn } from "../../src/ir/stdlib/generics.js";
import {
  type AggregateIR,
  type BoundedContextIR,
  type ExprIR,
  exprUsesCurrentUser,
  type LoomModel,
  type StmtIR,
  type WorkflowStmtIR,
} from "../../src/ir/types/loom-ir.js";
import {
  loweredAggregate,
  loweredFind,
  loweredProjectionQuery,
  loweredWorkflow,
} from "../../src/ir/types/lowered.js";
import { canonicalCreate, canonicalDestroy } from "../../src/ir/util/canonical-lifecycle.js";
import { requestRecordFor } from "../../src/ir/util/handler-contracts.js";
import { tableOwnerName } from "../../src/ir/util/inheritance.js";
import { wireMask } from "../../src/ir/util/mask-of.js";
import { lifecycleGates } from "../../src/ir/util/op-gates.js";
import { principalTerm } from "../../src/ir/util/principal-term.js";
import { projectionSourceContext } from "../../src/ir/util/projection-source.js";
import { queryProjectionArm } from "../../src/ir/util/query-projection-arm.js";
import { byIdRouteFind } from "../../src/ir/util/read-gates.js";
import { responseWireFor } from "../../src/ir/util/response-wire.js";
import { foldConst } from "../../src/ir/util/row-scope.js";
import {
  walkExprChildren,
  walkExprDeep,
  walkStmtsDeep,
  walkWorkflowStmtsDeep,
} from "../../src/ir/util/walk.js";
import {
  queryProjectionPageReaderName,
  queryProjectionReaderName,
} from "../../src/platform/hono/shared/projection-query-routes-builder.js";
import { builtinAggregate, servedPerContext } from "../../src/util/builtin-aggregates.js";
import { lowerFirst, plural, snake, upperFirst } from "../../src/util/naming.js";
import { camelId } from "../../src/util/openapi-ids.js";
import { inlineDapperScope } from "../_helpers/dapper-scope.js";
import { inlineDrizzleScope } from "../_helpers/drizzle-scope.js";
import {
  applies,
  type NodeGateSite,
  type NodeGates,
  nodeAppsOf,
  nodeGates,
  unguardedActs,
} from "../_helpers/node-gate-sites.js";
import { owedRefusals } from "../_helpers/node-refusals.js";
import { droppedScopes, storeScopes } from "../_helpers/node-store-scopes.js";
import type { Backend } from "../fixtures/corpus/backends.js";

// ─────────────────────────────────────────────────────────────────────────────
// Variants — a backend × the persistence adapter that renders its filters.
// ─────────────────────────────────────────────────────────────────────────────

export type VariantId = "node" | "mikroorm" | "dotnet" | "dapper" | "java" | "python" | "elixir";

export interface Variant {
  readonly id: VariantId;
  /** The corpus backend key the variant specialises. */
  readonly backend: Backend;
  /** A non-default persistence adapter, when the variant is one. */
  readonly persistence?: string;
}

export const VARIANTS: readonly Variant[] = [
  { id: "node", backend: "node" },
  { id: "mikroorm", backend: "node", persistence: "mikroorm" },
  { id: "dotnet", backend: "dotnet" },
  { id: "dapper", backend: "dotnet", persistence: "dapper" },
  { id: "java", backend: "java" },
  { id: "python", backend: "python" },
  { id: "elixir", backend: "vanilla" },
];

// ─────────────────────────────────────────────────────────────────────────────
// IR facts — what the census EXPECTS, read off the enriched model.
// ─────────────────────────────────────────────────────────────────────────────

/** One conjunct of an aggregate's read scope the census tracks.  Only the
 *  AUTHORIZATION conjuncts: a principal-referencing capability filter (the
 *  `tenantOwned` floor, a registry self-scope, a `filter` over `currentUser`)
 *  and the `policy { deny }` carve-out.  A
 *  principal-FREE capability filter (`softDeletable`) is not an authorization
 *  surface and is out of this census's scope. */
export interface FilterFact {
  readonly kind: "principal" | "deny";
  /** The `currentUser.<claim>` names the conjunct reads — what its emitted
   *  rendering must reference.  Empty for `deny`. */
  readonly claims: readonly string[];
  /** The claims of a conjunct that reads no column (`claims` is empty then): the
   *  host language decides it, so its rendering names them outside the query. */
  readonly decidedBy?: readonly string[];
  /** The capability that contributed it (`contextFilterOrigins`), if any —
   *  what an `ignoring <Cap>` clause resolves against. */
  readonly origin: string | undefined;
}

export interface BypassFact {
  readonly bypassAll: boolean;
  readonly bypassCaps: readonly string[];
}

export interface ReadFact {
  readonly name: string;
  /** The repository method the shared plan names it (`findByOwner`; .NET adds
   *  `Async`). */
  readonly nodeMethod?: string;
  /** The Elixir query module that runs it (`OrdersByCode`). */
  readonly elixirModule?: string;
  readonly bypass: BypassFact;
  /** The read's OWN principal predicate — a find / retrieval `where` or a
   *  projection `where` that reads `currentUser` (`find mine() where
   *  this.owner == currentUser.id`).  Not a capability filter, so no
   *  `ignoring` clause can lift it. */
  readonly own?: FilterFact;
  /** An abstract base's row read: its concretes' repositories hold the sites,
   *  each covered under its own aggregate. */
  readonly onConcretes?: boolean;
  /** Its gate is constant false in the IR, so node writes the refusal alone. */
  readonly closed?: boolean;
  /** The read behind a widened load (`Item.get(id) ignoring softDeletable`): only the
   *  live targets render one. */
  readonly nodeOnly?: boolean;
}

export interface AggFacts {
  readonly context: string;
  readonly name: string;
  /** The aggregate whose table this one's rows live in — itself, except for a
   *  TPH (`sharedTable`) concrete, whose rows live in the hierarchy root's. */
  readonly table: string;
  /** An `abstract` base owns no repository and no by-id route of its own; its
   *  rows are read through its concretes (and, where one exists, the base's
   *  polymorphic reader, which the sweep still checks). */
  readonly abstract: boolean;
  /** The gate of its by-id read is constant false in the IR (`ReadFact.closed`). */
  readonly closed: boolean;
  readonly filters: readonly FilterFact[];
  /** `writeScopeFilter` — narrows the command load below the read scope. */
  readonly writeScope: FilterFact | undefined;
  readonly shape: string | undefined;
  readonly finds: readonly ReadFact[];
  /** Query-time projections whose `from` is this aggregate. */
  readonly projections: readonly ReadFact[];
}

const NO_BYPASS: BypassFact = { bypassAll: false, bypassCaps: [] };

/** The claims a filter binds into its query.  A principal term
 *  (`currentUser.role == "clerk"`, a policy `when`) reads no column: every
 *  backend decides it in the host language and drops a constant into the
 *  query, so its claims never appear as a query parameter and are not counted. */
function claimsOf(e: ExprIR, terms = false): string[] {
  const out = new Set<string>();
  const visit = (n: ExprIR): void => {
    if (!terms && principalTerm(n)) return;
    if (n.kind === "member" && n.receiver.kind === "ref" && n.receiver.refKind === "current-user") {
      out.add(n.member);
    }
    walkExprChildren(n, { expr: visit });
  };
  visit(e);
  return [...out].sort();
}

function filterFact(e: ExprIR, origin: string | undefined): FilterFact | undefined {
  if (e.kind === "authz-filter") return { kind: "deny", claims: [], origin };
  if (!exprUsesCurrentUser(e)) return undefined;
  const claims = claimsOf(e);
  return {
    kind: "principal",
    claims,
    ...(claims.length === 0 ? { decidedBy: claimsOf(e, true) } : {}),
    origin,
  };
}

/** Every aggregate that carries at least one authorization conjunct, with the
 *  reads the IR says exist over it.  Only contexts a BACKEND deployable serves. */
export function aggregateFacts(model: LoomModel): AggFacts[] {
  const out: AggFacts[] = [];
  for (const sys of model.systems) {
    const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
    for (const sd of sys.subdomains) {
      for (const ctx of sd.contexts) out.push(...contextFacts(ctx, contexts));
    }
  }
  return out;
}

function contextFacts(ctx: BoundedContextIR, contexts: readonly BoundedContextIR[]): AggFacts[] {
  const out: AggFacts[] = [];
  for (const agg of ctx.aggregates) {
    const filters = (loweredAggregate(agg).contextFilters ?? [])
      .map((f, i) => filterFact(f, loweredAggregate(agg).contextFilterOrigins?.[i]))
      .filter((f): f is FilterFact => f !== undefined);
    const storedWrite = loweredAggregate(agg).writeScopeFilter;
    const writeScope = storedWrite ? filterFact(storedWrite, undefined) : undefined;
    const repo = ctx.repositories.find((r) => r.aggregateName === agg.name);
    const shut = refusesAll(loweredFind(byIdRouteFind(repo))?.requires);
    const widened = withWidenedLoads(ctx, true).repositories.find(
      (r) => r.aggregateName === agg.name,
    );
    const ownFinds = new Set(repo?.finds.map((f) => f.name));
    const finds: ReadFact[] = [
      ...(widened?.finds ?? []).map((f) => ({
        ...(ownFinds.has(f.name) ? {} : { nodeOnly: true }),
        closed: loweredFind(f).requires ? refusesAll(loweredFind(f).requires) : shut,
        name: f.name,
        nodeMethod: pageMethodName(ctx, agg.name, f.name),
        bypass: { bypassAll: f.bypassAll === true, bypassCaps: f.bypassCaps ?? [] },
        own: ownPredicate(f.filter),
      })),
      ...(ctx.retrievals ?? [])
        .filter((r) => (r.targetType as { name?: string }).name === agg.name)
        .map((r) => ({
          name: r.name,
          closed: shut,
          nodeMethod: queryMethodName(ctx, r.name),
          elixirModule: queryModuleName(ctx, r),
          // A retrieval carries its read's `ignoring` stance (`Bypassing`).
          bypass: { bypassAll: r.bypassAll === true, bypassCaps: r.bypassCaps ?? [] },
          own: ownPredicate(r.where),
        })),
    ];
    // A projection in any context reads `agg` when its source's HOME is `ctx`.
    // One over an abstract base reads every concrete of the base's polymorphic
    // read through that concrete's own repository.
    const readsThrough = new Set<string | undefined>([
      agg.name,
      ...ctx.aggregates
        .filter((base) =>
          polymorphicReadFor(base, ctx.aggregates)?.variants.some((v) => v.aggregate === agg.name),
        )
        .map((base) => base.name),
    ]);
    const projections: ReadFact[] = contexts
      .flatMap((host) =>
        (host.projections ?? []).filter(
          (p) =>
            readsThrough.has(p.query?.source) && projectionSourceContext(p, host, contexts) === ctx,
        ),
      )
      .map((p) => ({
        name: p.name,
        bypass: {
          bypassAll: p.query?.bypassAll === true,
          bypassCaps: p.query?.bypassCaps ?? [],
        },
        own: ownPredicate(p.query?.filter),
        onConcretes: agg.isAbstract === true && queryProjectionArm(p) === "repository",
      }));
    const ownPrincipal = [...finds, ...projections].some((r) => r.own);
    if (filters.length === 0 && !writeScope && !ownPrincipal) continue;
    out.push({
      context: ctx.name,
      name: agg.name,
      table: tableOwnerName(agg, ctx.aggregates),
      abstract: agg.isAbstract === true,
      closed: shut,
      filters,
      writeScope,
      shape: (agg as AggregateIR & { shape?: string }).shape,
      finds,
      projections,
    });
  }
  return out;
}

function ownPredicate(e: ExprIR | undefined): FilterFact | undefined {
  if (!e || !exprUsesCurrentUser(e)) return undefined;
  return { kind: "principal", claims: claimsOf(e), origin: undefined };
}

/** The documented bypass semantics (`docs/tenancy.md`, F2-ADP-1): `ignoring *`
 *  drops every BYPASSABLE conjunct, `ignoring A, B` drops the ones those
 *  capabilities contributed.  A conjunct no capability contributed is NEVER
 *  bypassable: a bare `filter`, the caller's reach on data with no tenant, and
 *  the `deny` carve-out, which wins over an authored `ignoring *`. */
export function isBypassed(f: FilterFact, b: BypassFact): boolean {
  if (f.kind === "deny" || f.origin === undefined) return false;
  return b.bypassAll || b.bypassCaps.includes(f.origin);
}

// ─────────────────────────────────────────────────────────────────────────────
// Text machinery — scopes, sites, windows.
// ─────────────────────────────────────────────────────────────────────────────

/** Lowercase, alphanumerics only — how every backend's spelling of one IR name
 *  (`anyTenant`, `any_tenant`, `AnyTenant`, `/any_tenant`) compares equal. */
export const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export interface Scope {
  readonly label: string;
  readonly start: number;
  readonly end: number;
}

/** Split `text` into the scopes the `openers` start.  Each opener's capture
 *  group 1 is the scope's label; a scope runs to the next opener.  Text before
 *  the first opener is the file-level scope `""`. */
export function scopesOf(text: string, openers: readonly RegExp[]): Scope[] {
  const starts: { at: number; label: string }[] = [{ at: 0, label: "" }];
  for (const re of openers) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (const m of text.matchAll(g)) starts.push({ at: m.index ?? 0, label: m[1] ?? "" });
  }
  starts.sort((a, b) => a.at - b.at);
  return starts.map((s, i) => ({
    label: s.label,
    start: s.at,
    end: i + 1 < starts.length ? starts[i + 1]!.at : text.length,
  }));
}

export function scopeAt(scopes: readonly Scope[], at: number): Scope {
  let best = scopes[0]!;
  for (const s of scopes) if (s.start <= at) best = s;
  return best;
}

export const lineOf = (text: string, at: number): number => text.slice(0, at).split("\n").length;

/** One located storage read. */
export interface ReadSite {
  readonly file: string;
  readonly line: number;
  /** The storage token as the backend spells it (`schema.orders`, `OrderRow`,
   *  `_db.Orders`, `FROM orders`, `from Order e`, `D.Orders.Order`). */
  readonly storage: string;
  /** The enclosing scope's label (method / route / function name). */
  readonly scope: string;
  /** The file's basename without extension — for per-file scopes (a .NET
   *  `OrderVolumeQpHandler.cs` whose method is just `Handle`). */
  readonly fileLabel: string;
  /** The text the census reads for conjunct markers: from the site to the next
   *  read site in the same scope, or the scope's end, with any referenced
   *  helper's body appended (see `Locator.helpers`). */
  readonly window: string;
  /** Whether the running app gets to it.  Told for node only. */
  readonly unreached?: boolean;
}

/** Does storage token `tok` name aggregate `agg`'s storage? */
export function storageNames(tok: string, agg: string): boolean {
  const held = builtinAggregate(agg)?.perContext;
  // `auditEntriesOfSales`, `DeadLetterOfSalesRow`: a built-in as one context holds it.
  const last = norm(
    (tok.split(/[.\s]/).filter(Boolean).pop() ?? tok).replace(
      held ? /Of[A-Z]\w*?(?=Row$|$)/ : /$^/,
      "",
    ),
  );
  const candidates = [
    plural(agg),
    agg,
    `${agg}Row`,
    `${agg}Document`,
    `${agg}Doc`,
    snake(plural(agg)),
  ];
  return candidates.some((c) => norm(c) === last);
}

// ─────────────────────────────────────────────────────────────────────────────
// Locators — one per variant.  Each is the census's knowledge of HOW that
// backend spells a read, a scope, and each conjunct.  Kept as data so the
// mutation proofs exercise exactly the shipped rules.
// ─────────────────────────────────────────────────────────────────────────────

export type ReadKind =
  | "root"
  | "find"
  | "projection"
  | "commandLoad"
  | "write"
  /** A private loader whose every caller is itself a site (java's document
   *  `rehydrateAll()` — the conjunct is applied by the caller). */
  | "helper";

/** A predicate a read window can delegate to: `ref` finds a reference in the
 *  window (capture 1 = its name), `def` finds that name's definition, looked up
 *  in the same file, then the same directory, then the rest of the emission. */
export interface Helper {
  readonly ref: RegExp;
  readonly def: (name: string) => RegExp;
}

export interface Locator {
  /** The variant names a read by {@link ReadFact.nodeMethod}. */
  readonly nodeMethods?: true;
  /** Emitted source files this variant's census reads. */
  readonly files: (path: string) => boolean;
  /** Scope openers — capture group 1 = label. */
  readonly openers: readonly RegExp[];
  /** Storage-read patterns — capture group 1 = storage token. */
  readonly reads: readonly RegExp[];
  /** Helper definitions to inline into a window that references them: given a
   *  helper name referenced in a window, its body in the same file. */
  readonly helpers?: readonly Helper[];
  /** Resolve a generated scope-helper reference to the predicate it stands for
   *  before the file is windowed, so a site is judged by what it APPLIES rather
   *  than by where the predicate is spelled. */
  readonly prepare?: (files: ReadonlyMap<string, string>, text: string) => string;
  /** The window starts at the enclosing SCOPE, not at the site: a delegating
   *  method's setup before its read (`session.disableFilter("…")` ahead of
   *  `jpa.find…`) is part of that read. */
  readonly preamble?: boolean;
  /** Classify a scope by label (normalized) before the IR-name match. */
  readonly classify: (label: string, fileLabel: string) => ReadKind | undefined;
  /** Does `window` (of a site over `agg`) carry conjunct `f`?  `files` is the
   *  whole emission, for backends whose conjunct is declared once globally
   *  (EF `HasQueryFilter`, a Hibernate `@SQLRestriction`). */
  readonly carries: (
    f: FilterFact,
    site: ReadSite,
    agg: AggFacts,
    files: ReadonlyMap<string, string>,
  ) => boolean;
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pascal = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** A window references every claim of `f` through the backend's principal
 *  accessor.  `spell` gives the backend's spelling of one claim access. */
function carriesClaims(window: string, f: FilterFact, spell: (claim: string) => RegExp): boolean {
  return f.claims.length > 0 && f.claims.every((c) => spell(c).test(window));
}

/** `carriesClaims` for node, whose window also shows a conjunct the host decides. */
const nodeCarries = (window: string, f: FilterFact): boolean =>
  carriesClaims(window, f.decidedBy ? { ...f, claims: f.decidedBy } : f, NODE_PRINCIPAL);

const TS_METHOD =
  /^[ \t]*(?:(?:public|private|protected|static|async|override)\s+)*(?!(?:if|for|while|switch|catch|return|function|await|const|let|new|else)\b)(#stored|[A-Za-z_]\w*)\s*\([^)\n]*\)\s*(?::[^\n]*)?\{[ \t]*$/m;
const TS_FUNCTION = /^[ \t]*(?:export\s+)?(?:async\s+)?function\s+(\w+)/m;
const TS_ROUTE_PATH = /^\s*path:\s*"([^"]+)"/m;
const TS_ROUTE_CALL = /\bapp\.(?:get|post|put|patch|delete)\(\s*"([^"]+)"/m;
const TS_REGISTER = /^[ \t]*(register\w+)\(/m;

/** The in-app spelling of the deny carve-out: an always-false conjunct inside a
 *  document read's predicate (`… && (false)`). */
const INAPP_FALSE = /(?:&&|\band\b)\s*\(\s*false\s*\)|\(\s*false\s*\)\s*(?:&&|\band\b)/i;
/** The same carve-out as a folded stream's whole predicate. */
const FOLDED_FALSE =
  /\.filter\(\(x\) => \(false\)\)|\breturn \(false\) \? \(?(?:inst|asLoaded)\b[^:\n]*: null/;

const TS_FILES = (p: string): boolean =>
  p.endsWith(".ts") &&
  !p.endsWith(".d.ts") &&
  !/\.(test|spec)\.ts$/.test(p) &&
  !/(^|\/)(e2e|tests?|web|migrations?)\//.test(p);

/** An event-sourced aggregate's reads, spelled so a locator finds them.  A stream is
 *  read from its context's event log, whose name no aggregate matches: the read names
 *  the aggregate it is of (`streamType`) in the log's place.  Every other read of the
 *  repository goes through `_loadAll`, so each call becomes a read that shows the
 *  scope the call runs under: the one it passes, else the parameter's default.  The
 *  read of one stream's history is left as it stands once `findById` admits the
 *  aggregate to the caller, and is a read like any other without that line. */
export function nameStreamReads(text: string): string {
  const agg = /\bstreamType(?:, |: )"(\w+)"/.exec(text)?.[1];
  if (agg === undefined) return text;
  const load = /(\basync _loadAll\()(?:scope: .+? \| null = (.+) \?\? null)?(\): Promise<)/.exec(
    text,
  );
  const gated =
    /\n {2}async readEventStream\([^\n]*\n\s*if \(!\(await this\.findById\(id\)\)\) return null;[\s\S]*?\n {2}\}\n/.exec(
      text,
    );
  if (gated) {
    const blank = gated[0].replace(/[^\n]/g, "");
    return nameStreamReads(text.replace(gated[0], () => blank));
  }
  return text
    .replace(
      /\.from\(schema\.\w+\)(?=\s*\.where\((?:and\()?eq\(schema\.\w+\.streamType, "(\w+)")/g,
      ".from(schema.$1)",
    )
    .replace(/\bem\.(find|count)\(\w+(?=, \{ streamType: "(\w+)")/g, "em.$1($2")
    .replace(load?.[0] ?? /$^/, `${load?.[1]}${load?.[3]}`)
    .replace(
      /\bthis\._loadAll\((\w*)\)/g,
      (_call, given: string) => `this.streamOf(${agg}, ${given || (load?.[2] ?? "")})`,
    );
}
const TS_STREAM_READ = /\bthis\.streamOf\((\w+),/;

/** Node's classification is shared by the two node adapters: the repository
 *  class methods, then the route handlers. */
function tsClassify(label: string): ReadKind | undefined {
  // The row an observer sees as it was before a write (`storedRowRead`): read by its
  // id alone, as the write finds it, and handed to no caller.  Only a private
  // method counts; the test file holds who calls it.
  if (label === "#stored") return "write";
  const l = norm(label);
  if (["save", "delete", "insert", "update", "persist", "remove", "saveall"].includes(l))
    return "write";
  // The invite bind (`membershipRoleMiddleware`): it claims the caller's own
  // pending rows in every tenant, and reads theirs across tenants to claim one
  // per tenant.  Crossing the tenant floor is the point of it.
  if (l === "bind") return "write";
  // The loader of an event-sourced repository: each call to it is a read of its own.
  if (l === "loadall") return "helper";
  // `findPage` is the polymorphic base reader's paged list (its count and its
  // window): a root read carrying the same conjuncts as `findAll`.
  if (
    [
      "findbyid",
      "findmanybyids",
      "all",
      "list",
      "findall",
      "findpage",
      "history",
      "auditrows",
      // The tenant gate's admission read of the registry (`platform/orgs.store.ts`
      // `orgReadable`): it must carry the registry's full read scope, exactly
      // like a by-id read.
      "orgreadable",
      // The membership lookup behind `currentUser.role`
      // (`platform/memberships.store.ts` `activeRole`): the membership table
      // read through its own read scope, like a by-id read.
      "activerole",
      // The partner read behind a cross-tenant emit (`platform/partners.store.ts`
      // `isPartner`): the partnership table read through its own read scope,
      // like a by-id read.
      "ispartner",
    ].includes(l)
  )
    return "root";
  // A read port's `admits<Agg>` (`<context>/read-port.store.ts`): the save of another
  // database's context asks whether the caller may read the rows, so it carries
  // the full read scope, like a by-id read.
  if (/^admits\w+$/.test(l)) return "root";
  // Its `exists<Registry>` answers only whether a tenant exists, the save's own
  // probe; `read-port-census.test.ts` keeps it to the tenancy registry.
  if (/^exists\w+$/.test(l)) return "write";
  // The save of a workflow's state or a folded row asks `rival<Agg>` whether a row is
  // another tenant's: a yes or no, which `ref-admission-census.test.ts` keeps to the
  // refusal of the save.
  if (/^rival\w+$/.test(l)) return "write";
  if (["getbyid", "getbyidforwrite", "findbyidforwrite"].includes(l)) return "commandLoad";
  return undefined;
}

const NODE_PRINCIPAL = (claim: string): RegExp =>
  // `userOf(…)`: the user of the caller a repository, or a criterion's function, is given.
  new RegExp(
    `\\b(?:userOf\\((?:(?:this\\.#?)?work\\.)?caller\\)|currentUser|__cu|user)\\??\\.${esc(claim)}\\b`,
  );

const JAVA_METHOD =
  /^[ \t]*(?:(?:public|private|protected|static|final|synchronized|default)\s+)+[\w<>[\]?,. ]+?\s+(\w+)\s*\([^;{]*\)\s*(?:throws [\w., ]+)?\s*\{/m;
/** A Spring Data `@Query` method in a JPA repository interface: the annotation
 *  OPENS the scope and the method name after it labels it, so the JPQL string
 *  sits inside its own method's scope. */
const JAVA_QUERY_METHOD =
  /^[ \t]*@Query\([\s\S]*?\)\s*\n(?:\s*@\w+(?:\([^)]*\))?\s*\n)*\s*[\w<>[\]?,. ]+?\s+(\w+)\s*\(/m;

/** .NET helpers a read window can delegate its predicate to: the document
 *  read's `CapabilityVisible` and a retrieval's Ardalis `…Spec` class. */
const CS_HELPERS: readonly Helper[] = [
  {
    ref: /\b(CapabilityVisible|\w+Spec)\b/,
    def: (n) =>
      n === "CapabilityVisible"
        ? new RegExp(`\\b${esc(n)}\\([^)]*\\)\\s*=>[^;]*;`)
        : new RegExp(`class\\s+${esc(n)}\\b[\\s\\S]*?\\n\\}`),
  },
];

/** A criterion read's predicate is reified ONCE per repository file as a
 *  module-level `const <name>Criterion = (…) => <drizzle expr>;` and the
 *  `find…` method calls it, so its conjuncts live in that definition. */
const TS_CRITERION_HELPERS: readonly Helper[] = [
  {
    ref: /\b(\w+Criterion)\(/,
    def: (n) => new RegExp(`const\\s+${esc(n)}\\s*=[^\\n]*`),
  },
];

/** The EF `Run…` criterion read lifts query filters only when its CALLER
 *  passes a bypass (`if (bypass.All) query = query.IgnoreQueryFilters(…);`, and
 *  the per-capability `ignore` branch).  That guarded lift is a lift for a
 *  bypass-all site and none for any other. */
const EF_GUARDED_LIFT =
  /if \(bypass\.All\) query = query\.IgnoreQueryFilters\([^)]*\);|if \(ignore\.Length > 0\) query = query\.IgnoreQueryFilters\(ignore\);/g;

export const LOCATORS: Record<VariantId, Locator> = {
  // ── Hono + Drizzle ────────────────────────────────────────────────────────
  node: {
    files: TS_FILES,
    nodeMethods: true,
    openers: [TS_METHOD, TS_FUNCTION, TS_ROUTE_PATH, TS_ROUTE_CALL, TS_REGISTER],
    reads: [/\.from\((schema\.\w+)\)/, TS_STREAM_READ],
    prepare: (files, text) => inlineDrizzleScope(files, nameStreamReads(text)),
    helpers: TS_CRITERION_HELPERS,
    classify: tsClassify,
    carries: (f, site) =>
      f.kind === "deny"
        ? /\band\(isNull\([^)]*\),\s*isNotNull\(/.test(site.window) ||
          INAPP_FALSE.test(site.window) ||
          FOLDED_FALSE.test(site.window)
        : nodeCarries(site.window, f),
  },

  // ── Hono + MikroORM ───────────────────────────────────────────────────────
  // The read scope is MODEL-level — a named `default: true` filter on the
  // entity's `EntitySchema` (a TPH concrete's is hosted on its root's) — so a
  // site carries a conjunct iff the schema declares it AND the site does not
  // switch it off (`{ filters: { "<name>": false } }`).  A QueryBuilder read
  // applies filters only through `qb.applyFilters(…)`.  A conjunct rendered at
  // the site itself (a find's own principal `where`, the write-scope
  // pre-guard, a document aggregate's in-app check) is read off the window.
  mikroorm: {
    files: TS_FILES,
    nodeMethods: true,
    openers: [TS_METHOD, TS_FUNCTION, TS_ROUTE_PATH, TS_ROUTE_CALL, TS_REGISTER],
    reads: [
      /\bem\.(?:find|findOne|findOneOrFail|count|findAndCount)\((\w+)/,
      /\.createQueryBuilder\((\w+)/,
      TS_STREAM_READ,
    ],
    prepare: (_files, text) => nameStreamReads(text),
    classify: tsClassify,
    carries: (f, site, _agg, files) => {
      const inline =
        f.kind === "deny"
          ? /\{\s*id:\s*null\s*\},\s*\{\s*id:\s*\{\s*\$ne:\s*null\s*\}\s*\}/.test(site.window) ||
            INAPP_FALSE.test(site.window) ||
            FOLDED_FALSE.test(site.window)
          : nodeCarries(site.window, f);
      if (inline) return true;
      const name = mikroFilterName(f, site.storage, files);
      if (name === undefined) return false;
      if (/\bcreateQueryBuilder\(/.test(site.window) && !/\bapplyFilters\(/.test(site.window))
        return false;
      return !new RegExp(`"${esc(name)}"\\s*:\\s*false`).test(site.window);
    },
  },

  // ── .NET + EF Core ────────────────────────────────────────────────────────
  // Relational conjuncts are MODEL-level (`HasQueryFilter`), so a site carries
  // one iff the model declares it for the entity AND the site does not lift it
  // (`IgnoreQueryFilters()` with no list lifts EVERY filter — F2-ADP-1 — and a
  // named list lifts the ones it names).  A document aggregate filters in-app
  // through `CapabilityVisible`, inlined into the window as a helper.
  dotnet: {
    files: (p) => p.endsWith(".cs") && !/(^|\/)(Tests?|Migrations)\//.test(p),
    openers: [CS_METHOD()],
    // A TPH concrete is read from its root set — `_db.Vehicles.OfType<Car>()`
    // (also off the `tracker` fork) — so the `OfType` argument names the storage.
    reads: [
      /\b(?:_db|tracker)\.\w+\.OfType<(\w+)>\(\)/,
      /\b_db\.(\w+)\b(?!\.(?:Add|Remove|Update|Attach|Entry)\(|\.OfType<)/,
    ],
    helpers: CS_HELPERS,
    nodeMethods: true,
    classify: csClassify,
    carries: (f, site, agg, files) => {
      // In-app (document) rendering.
      if (/CapabilityVisible/.test(site.window)) {
        return f.kind === "deny"
          ? INAPP_FALSE.test(site.window)
          : carriesClaims(site.window, f, CS_PRINCIPAL);
      }
      // An inline conjunct at the site — how the WRITE scope renders
      // (`AnyAsync(x => x.Id == id && (false))`), and how a find's OWN
      // principal `where` renders (`Where(x => x.Owner == currentUser.Id)`).
      if (f.kind === "deny" && INAPP_FALSE.test(site.window)) return true;
      if (f.kind !== "deny" && carriesClaims(site.window, f, CS_PRINCIPAL)) return true;
      const name = efFilterName(f, agg, files);
      if (name === undefined) return false;
      const bypassAll = (site as Partial<ClassifiedSite>).bypass?.bypassAll === true;
      // The deny carve-out is never bypassable, so a guarded lift that reaches
      // it (a parameterless `IgnoreQueryFilters()` under `bypass.All`) is a
      // defect at every site; only the bypassable conjuncts discount it.
      const window =
        bypassAll || f.kind === "deny"
          ? site.window
          : site.window.replace(EF_GUARDED_LIFT, "/*guarded lift*/");
      const lifted = /\.IgnoreQueryFilters\(\s*\)/.test(window)
        ? true
        : new RegExp(`\\.IgnoreQueryFilters\\(\\[[^\\]]*"${esc(name)}"`).test(window);
      return !lifted;
    },
  },

  // ── .NET + Dapper ─────────────────────────────────────────────────────────
  dapper: {
    files: (p) => p.endsWith(".cs") && !/(^|\/)(Tests?|Migrations)\//.test(p),
    openers: [CS_METHOD()],
    // An `EXISTS (SELECT 1 FROM …)` subquery under `AND` / `OR` / `NOT` is part
    // of the enclosing read's predicate (a read scope, or a find's own
    // `exists`), not a read of its own; a leading `SELECT EXISTS (…)` (the
    // write scope's pre-guard) is.
    reads: [/"[^"\n]*?(?<!(?:AND|OR|NOT) \(?EXISTS \(SELECT 1 )\bFROM\s+(?:"?\w+"?\.)?"?(\w+)"?/i],
    prepare: (_files, text) => inlineDapperScope(text, { runtime: true }),
    helpers: CS_HELPERS,
    nodeMethods: true,
    // A criterion read assembles its conjuncts into a local AHEAD of the
    // `FROM` literal (`parts.Add("1 = 0")`), so the window opens at the method.
    preamble: true,
    classify: csClassify,
    carries: (f, site) => {
      if (f.kind === "deny")
        return /\b1\s*=\s*0\b/.test(site.window) || INAPP_FALSE.test(site.window);
      return (
        // The SQL must REFERENCE the principal parameter — binding
        // `new { currentUserTenantId = … }` beside a WHERE that never names it is
        // exactly the aggregation leak's Dapper shape (mutation-proved).
        carriesClaims(
          site.window,
          f,
          (c) => new RegExp(`"[^"\\n]*@currentUser${esc(upperFirst(c))}(?:Guid)?\\d*\\b[^"\\n]*"`),
        ) ||
        (/CapabilityVisible/.test(site.window) && carriesClaims(site.window, f, CS_PRINCIPAL)) ||
        // A criterion read over a document blob filters in-app with the
        // restriction inlined (so a call-site bypass can drop it per
        // capability): the claim must sit inside the `.Where(x => …)` lambda
        // over the materialized rows, never merely in a parameter binding.
        carriesClaims(
          site.window,
          f,
          (c) => new RegExp(`\\.Where\\(\\s*\\w+\\s*=>[^\\n]*${CS_PRINCIPAL(c).source}`),
        )
      );
    },
  },

  // ── Spring Boot + JPA ─────────────────────────────────────────────────────
  // Sites: JPQL `@Query` strings, `entityManager.createQuery` in the
  // projection reads, the document repository's raw jdbc reads.  A principal
  // (tenancy) conjunct is ENTITY-level: an auto-enabled Hibernate `@Filter`
  // whose condition binds the claim as a `:currentUser<Claim>` parameter, on the
  // aggregate's entity or (TPH) its root — carried by every query of that
  // entity except one that `disableFilter`s it.  A document read renders it
  // in-app, and a native read inline.  The deny carve-out is ENTITY-level too
  // (`@SQLRestriction("1 = 0")`, which no `disableFilter` can lift) — or, if
  // it were ever rendered as a named `@Filter`, a site that disables that
  // filter lifts it.
  java: {
    nodeMethods: true,
    files: (p) => p.endsWith(".java") && !/\/src\/test\//.test(p),
    openers: [JAVA_METHOD, JAVA_QUERY_METHOD],
    reads: [
      /@Query\(\s*"[^"]*?\bfrom\s+(\w+)\s+e\b/i,
      /createQuery\(\s*"[^"]*?\bfrom\s+(\w+)\s+e\b/i,
      /jdbc\.query(?:ForObject|ForList)?\(\s*"select [^"]*?from\s+(?:\w+\.)?(\w+)/i,
      /\brehydrateAll\(\)()/,
      // A `…RepositoryImpl` call into its Spring Data repository — the
      // declared `@Query` is inlined as a helper (below).
      /\bjpa\.(?!save\w*\(|delete\w*\(|bumpVersion\(|existsById\(|flush\()\w+\(()/,
      // A document find that DELEGATES to the root read and narrows the
      // result (`findAll().stream().filter(…)`): the storage is the file's
      // own aggregate, and the delegated body is inlined as a helper.
      /\bfindAll\(\)\.stream\(\)()/,
    ],
    helpers: [
      // A same-class root read a document find delegates to.
      {
        ref: /\b(findAll|rehydrateAll)\(\)/,
        def: (n) =>
          new RegExp(`(?:public|private)[^\\n]*\\s${esc(n)}\\(\\)\\s*\\{[\\s\\S]*?\\n    \\}`),
      },
      // A Spring Data repository method: its JPQL `@Query`, or NOTHING when
      // the method is inherited from `JpaRepository` — which is exactly the
      // case that must fail for a principal conjunct (an inherited
      // `findAllById` carries no tenant predicate).
      {
        ref: /\bjpa\.(\w+)\(/,
        def: (n) =>
          new RegExp(`@Query\\("[^"]*"\\)\\s*\\n(?:\\s*@\\w+[^\\n]*\\n)*[^\\n;]*\\b${esc(n)}\\(`),
      },
    ],
    classify: javaClassify,
    preamble: true,
    carries: (f, site, agg, files) => {
      // The write scope is the entity's `<Agg>_writeScope` filter, which is not
      // auto-enabled: only a command load that ENABLES it carries it.
      if (f === agg.writeScope) {
        const name = javaWriteScopeFilter(agg, files);
        if (name) return new RegExp(`enableFilter\\("${esc(name)}"\\)`).test(site.window);
      }
      if (f.kind === "deny") {
        // Inline at the site: a JPQL `and 1 = 0` (the write scope) or an
        // in-app `&& (false)` (a document read).
        if (/\b1\s*=\s*0\b/.test(site.window) || INAPP_FALSE.test(site.window)) return true;
        const entity = javaEntityFile(agg, files);
        if (entity && /@SQLRestriction\("[^"]*\b1\s*=\s*0\b/.test(entity)) return true;
        const named = entity
          ? /@Filter\(name\s*=\s*"(\w+)",\s*condition\s*=\s*"[^"]*\b1\s*=\s*0\b/.exec(entity)
          : null;
        if (named) return !new RegExp(`disableFilter\\("${esc(named[1]!)}"\\)`).test(site.window);
        return false;
      }
      const filters = javaPrincipalFilterNames(f, agg, files);
      if (filters.length > 0) {
        // A Spring Data `@Query` runs under whatever its impl caller disabled.
        const scope = `${site.window}\n${javaCallerWindow(site, files)}`;
        return !filters.some((n) => new RegExp(`disableFilter\\("${esc(n)}"\\)`).test(scope));
      }
      return carriesClaims(
        site.window,
        f,
        (c) =>
          new RegExp(
            // In the JPQL (SpEL or the named parameter), or an in-app
            // comparison — NOT the `.setParameter("__cuTenantId", currentUser.tenantId())`
            // binding, which survives a WHERE that dropped the conjunct (the
            // aggregation leak's JPA shape, mutation-proved).
            `(?:@currentUserAccessor\\.user\\(\\)\\?\\.${esc(c)}(?:AsUuid)?\\(\\)|"[^"]*:__cu${esc(pascal(c))}\\b[^"]*"|Objects\\.equals\\([^;]*?\\bcurrentUser\\.${esc(c)}(?:AsUuid)?\\(\\)|(?<!setParameter\\([^\\n]*)\\bcurrentUser\\.${esc(c)}(?:AsUuid)?\\(\\)\\s*(?:\\+|\\)|\\.|==|!=|&&|\\|\\|))`,
          ),
      );
    },
  },

  // ── FastAPI + SQLAlchemy ──────────────────────────────────────────────────
  // Relational conjuncts are SESSION-level: one `do_orm_execute` hook
  // (`app/host/read_scope.py`) adds them to every ORM SELECT as
  // `with_loader_criteria`, a TPH subtype's own ones hosted on the root and
  // guarded by `kind`.  So a site carries one iff the hook hosts it for the
  // aggregate AND the site does not lift it — a read's `ignoring`
  // execution option drops exactly the criteria the hook gates on a capability
  // it names (`"*"` names every one).  An in-app (document) read, the write
  // scope's pre-guard and a find's own principal `where` carry theirs inline.
  python: {
    files: (p) => p.endsWith(".py") && !/(^|\/)(tests?|migrations|alembic)\//.test(p),
    openers: [/^[ \t]*(?:async\s+)?def\s+(\w+)/m],
    // An `exists` subquery inside a `with_loader_criteria(...)` read scope, or
    // inside a read's own `.where(...)`, is part of that predicate, not a read
    // of its own.
    reads: [
      /(?<!(?:with_loader_criteria|\.where)\([^\n]*)\bselect\((\w+)(?:\.\w+)?[,)]/,
      /\.select_from\((\w+)\)/,
      /\bsession\.get\((\w+)/,
    ],
    classify: pyClassify,
    nodeMethods: true,
    carries: (f, site, agg, files) => {
      const inline =
        f.kind === "deny"
          ? /\.is_\(None\),\s*\w+\.id\.isnot\(None\)/.test(site.window) ||
            INAPP_FALSE.test(site.window)
          : carriesClaims(site.window, f, PY_PRINCIPAL);
      if (inline) return true;
      const lifted = pyIgnoring(site.window);
      return pyHookCriteria(agg, files).some(
        (c) =>
          (c.guard === undefined || c.guard === agg.name) &&
          (f.kind === "deny"
            ? /\band_\(\w+\.id\.is_\(None\), \w+\.id\.isnot\(None\)\)/.test(c.text)
            : carriesClaims(c.text, f, PY_PRINCIPAL)) &&
          !(c.capability !== undefined && (lifted.has("*") || lifted.has(c.capability))),
      );
    },
  },

  // ── Phoenix + Ecto ────────────────────────────────────────────────────────
  //
  // A relational aggregate's restrictions are hosted on its SCHEMA module
  // (`base_query/0` + the `__filter__/3` clauses `Repo.prepare_query/3`
  // applies to every query of the schema), so a read over `<Agg>.base_query()`
  // carries each hosted conjunct unless its `skip_filters:` option lifts that
  // conjunct's capability (`:all` lifts every one).  A TPH root's schema hosts
  // each subtype's own restriction guarded by `kind`.  An in-app (document)
  // read and the write scope's load carry theirs inline.
  elixir: {
    nodeMethods: true,
    files: (p) => p.endsWith(".ex") && !/(^|\/)(test|priv)\//.test(p),
    openers: [/^[ \t]*defp?\s+(\w+[?!]?)/m],
    reads: [
      /\b([A-Z][\w.]*?)\.base_query\(\)/,
      // A module, never a query variable: `from(record in query, limit: 1)`
      // narrows the read above it, so it must not cut that read's window.
      // …and never an `exists(Ecto.Query.from(…))` subquery inside a predicate.
      /(?<!exists\(Ecto\.Query\.)\bfrom\(\s*\w+\s+in\s+([A-Z][\w.]*)(?=[\s,)])/,
      /\b(?:Repo|RepoRecords)\.(?:get|get_by|one|all)\(\s*([A-Z][\w.]+)/,
      /\bEcto\.Query\.(?:order_by|where|select|limit)\(\s*([A-Z][\w.]+)/,
      /^\s*([A-Z][\w.]+)\s*\n\s*\|>[^\n]*\n?(?:\s*\|>[^\n]*\n?)*?\s*\|>\s*(?:Repo|RepoRecords)\.all\(\)/m,
    ],
    // `denied?/1` is the document deny carve-out's in-app predicate
    // (`Enum.member?([], row)` — membership in the empty set, always false).
    helpers: [
      {
        ref: /\b(denied\?)\(/,
        def: (n) => new RegExp(`defp\\s+${esc(n)}\\([^)]*\\),\\s*do:[^\\n]*`),
      },
    ],
    classify: exClassify,
    carries: (f, site, agg, files) => {
      const spell = (c: string): RegExp => new RegExp(`\\bcurrent_user\\.${esc(snake(c))}\\b`);
      const carriesIn = (text: string): boolean =>
        f.kind === "deny"
          ? /fragment\("false"\)|Enum\.member\?\(\[\],/.test(text) || INAPP_FALSE.test(text)
          : carriesClaims(text, f, spell);
      if (carriesIn(site.window)) return true;
      const skip = exSkipFilters(site.window);
      return exHostedScope(site.storage, files).some(
        (c) =>
          (c.guard === undefined || c.guard === agg.name) &&
          carriesIn(c.text) &&
          !(c.key !== undefined && (skip === "all" || skip.has(c.key))),
      );
    },
  },
};

/** One restriction an Ecto schema module hosts. */
interface ExHosted {
  readonly text: string;
  /** The subtype whose rows alone it constrains (`kind != "<guard>"`). */
  readonly guard?: string;
  /** The `skip_filters:` key that lifts it; undefined for `base_query/0`'s,
   *  which nothing lifts. */
  readonly key?: string;
}

/** The restrictions the schema module `storage` (`D.Fleet.Car`) hosts — read
 *  off the emitted module, so a mutation of it is what the census sees. */
function exHostedScope(storage: string, files: ReadonlyMap<string, string>): ExHosted[] {
  const schema = [...files.values()].find((t) =>
    new RegExp(`^defmodule ${esc(storage)} do$`, "m").test(t),
  );
  if (!schema) return [];
  const out: ExHosted[] = [];
  const guardOf = (text: string): string | undefined =>
    /^\(?record\.kind != "(\w+)" or/.exec(text)?.[1];
  const base = /def base_query, do: Ecto\.Query\.from\(record in __MODULE__, where: (.*)\)$/m.exec(
    schema,
  )?.[1];
  for (const part of base ? splitTopLevelAnd(base) : []) {
    const g = guardOf(part);
    out.push({ text: part, ...(g ? { guard: g } : {}) });
  }
  for (const m of schema.matchAll(
    /def __filter__\(query, :(\w+), _?current_user\),\s*do: Ecto\.Query\.where\(query, \[record\], (.*)\)$/gm,
  )) {
    // A clause conjoins every restriction sharing its key.
    for (const part of splitTopLevelAnd(m[2]!)) {
      const g = guardOf(part);
      out.push({
        text: part,
        ...(g ? { guard: g } : {}),
        ...(m[1] === "scope_filter" ? {} : { key: m[1]! }),
      });
    }
  }
  return out;
}

/** A hosted Ecto predicate's top-level conjuncts — `(A) and (B)` split at
 *  parenthesis depth 0 only, so one restriction that nests its own `and`s
 *  (a policy composite) stays whole. */
function splitTopLevelAnd(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0 && text.startsWith(") and (", i)) {
        out.push(text.slice(start, i));
        start = i + ") and (".length;
        i = start - 1;
        depth = 1;
      }
    }
  }
  out.push(text.slice(start));
  return out;
}

/** The `skip_filters:` a read passes: `"all"`, or the keys it names. */
function exSkipFilters(window: string): "all" | Set<string> {
  if (/skip_filters: :all\b/.test(window)) return "all";
  const m = /skip_filters: \[([^\]]*)\]/.exec(window);
  return new Set([...(m?.[1] ?? "").matchAll(/:(\w+)/g)].map((x) => x[1]!));
}

function PY_PRINCIPAL(claim: string): RegExp {
  return new RegExp(
    `\\b(?:require_current_user\\(\\)|current_user|__cu|user)\\.(?:${esc(snake(claim))}\\b|guid_claim\\("${esc(snake(claim))}"\\))`,
  );
}

/** The capabilities a python read's `ignoring` execution option names. */
function pyIgnoring(window: string): Set<string> {
  const m = /ignoring=frozenset\(\{([^}]*)\}\)/.exec(window);
  return new Set([...(m?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((x) => x[1]!));
}

/** One criterion the python read-scope hook adds for an aggregate's table. */
interface PyHookCriterion {
  /** The `with_loader_criteria(...)` line. */
  readonly text: string;
  /** The subtype whose rows alone it constrains (`kind != "<guard>"`). */
  readonly guard?: string;
  /** The capability whose `ignoring` drops it, or undefined when nothing can. */
  readonly capability?: string;
}

/** The criteria the hook's `_<table>_scope` adds — read off the emitted
 *  `app/host/read_scope.py`, so a mutation of the hook is what the census sees. */
function pyHookCriteria(agg: AggFacts, files: ReadonlyMap<string, string>): PyHookCriterion[] {
  const scope = [...files].find(([p]) => p.endsWith("/app/host/read_scope.py"))?.[1];
  if (!scope) return [];
  const lines = scope.split("\n");
  const start = lines.indexOf(
    `def _${snake(agg.table)}_scope(ignoring: Collection[str]) -> list[LoaderCriteriaOption]:`,
  );
  if (start < 0) return [];
  const out: PyHookCriterion[] = [];
  let capability: string | undefined;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    // Each restriction opens with its own comment line.
    if (/^ {4}#/.test(line)) capability = undefined;
    const gate = /^ {4}if not _bypassed\("([^"]+)", ignoring\):/.exec(line);
    if (gate) capability = gate[1];
    if (!line.includes("with_loader_criteria(")) continue;
    const guard = /or_\((?:cls|\w+)\.kind != "(\w+)"/.exec(line)?.[1];
    out.push({
      text: line,
      ...(guard ? { guard } : {}),
      ...(capability ? { capability } : {}),
    });
  }
  return out;
}

function CS_PRINCIPAL(claim: string): RegExp {
  return new RegExp(
    `(?:CurrentUser!?\\??|_currentUser\\.User|currentUser)\\.${esc(pascal(claim))}\\b`,
  );
}

function CS_METHOD(): RegExp {
  return /^[ \t]*(?:(?:public|private|protected|internal|static|async|override|sealed|virtual)\s+)+[\w<>[\]?,. ]+?\s+(\w+)\s*\([^;{]*\)\s*(?:=>|\{|$)/m;
}
function csClassify(label: string): ReadKind | undefined {
  const l = norm(label).replace(/async$/, "");
  if (["save", "delete", "add", "remove", "update", "insert"].includes(l)) return "write";
  if (
    [
      "getbyid",
      "findbyid",
      "findmanybyids",
      "all",
      "list",
      "findall",
      // The polymorphic base reader's paged list.
      "findpage",
      "gethistory",
      "history",
    ].includes(l)
  )
    return "root";
  if (["getbyidforwrite", "findbyidforwrite", "loadforwrite"].includes(l)) return "commandLoad";
  return undefined;
}
function javaClassify(label: string): ReadKind | undefined {
  const l = norm(label);
  if (["save", "delete", "bumpversion", "existsbyid", "insert", "update"].includes(l))
    return "write";
  if (
    ["findbyid", "findall", "findallpaged", "findmanybyids", "history", "findhistory"].includes(l)
  )
    return "root";
  if (l === "rehydrateall") return "helper";
  // The save's reference-admission probe reads the referenced aggregate, and
  // must carry its full read scope, like a by-id read.
  if (l === "admitreferences") return "root";
  // The polymorphic base read (`<Bases>Controller`): `all<Base>`, `get<Base>ById`.
  if (/^all\w+$/.test(l) || /^get\w+byid$/.test(l)) return "root";
  // Java's `getById` is the COMMAND load (a command handler's load-then-
  // mutate path; the GET route reads `findById`), so it answers to the write
  // scope when there is one — `jpa.findByIdForWrite`.
  if (["getbyid", "getbyidforwrite", "findbyidforwrite"].includes(l)) return "commandLoad";
  return undefined;
}
function pyClassify(label: string): ReadKind | undefined {
  const l = norm(label);
  if (["save", "delete", "insert", "update", "hydrate", "towire"].includes(l)) return "write";
  // `_can_read_tenant` is the `x-tenant-context` switch gate's admission read of the
  // registry: it must carry the registry's full read scope, like a by-id read.
  if (
    [
      "findbyid",
      "findmanybyids",
      "all",
      "findpage",
      "list",
      "history",
      "getbyid",
      "canreadtenant",
    ].includes(l)
  )
    return "root";
  if (["getbyidforwrite", "findbyidforwrite"].includes(l)) return "commandLoad";
  return undefined;
}
function exClassify(label: string): ReadKind | undefined {
  const l = norm(label);
  if (["insert", "update", "delete", "persistchange", "save"].includes(l)) return "write";
  if (["list", "findbyid", "findmanybyids", "all", "history", "get"].includes(l)) return "root";
  if (["findbyidforwrite", "getbyidforwrite"].includes(l)) return "commandLoad";
  return undefined;
}

/** The EF model-level filter name that renders conjunct `f` for `agg`, read off
 *  the emitted `AppDbContext` / `<Agg>Configuration`. */
function efFilterName(
  f: FilterFact,
  agg: AggFacts,
  files: ReadonlyMap<string, string>,
): string | undefined {
  // EF hosts a TPH concrete's filters on the hierarchy ROOT (`agg.table`): an
  // inherited one unguarded, the concrete's own type-guarded
  // (`!(x is Car) || (…)`).  A filter guarded to a SIBLING never applies here.
  const hosts = [...new Set([agg.name, agg.table])];
  const all = [...files.entries()].filter(([p]) => /(?:Infrastructure|Persistence)\//.test(p));
  for (const [p, text] of all) {
    const own = hosts.some((h) => p.endsWith(`/${h}Configuration.cs`));
    const entityRe = new RegExp(
      `Entity<(?:${hosts.map(esc).join("|")})>\\(\\)\\.HasQueryFilter\\("(\\w+)",\\s*x\\s*=>([^;]*)\\);`,
      "g",
    );
    const ownRe = /builder\.HasQueryFilter\("(\w+)",\s*x\s*=>([^;]*)\);/g;
    for (const m of text.matchAll(own ? ownRe : entityRe)) {
      let body = m[2] ?? "";
      const guard = /^\s*!\(x is (\w+)\)\s*\|\|\s*\(([\s\S]*)\)\s*$/.exec(body);
      if (guard) {
        if (guard[1] !== agg.name) continue;
        body = guard[2] ?? "";
      }
      if (f.kind === "deny" && /^\s*false\s*$/.test(body)) return m[1];
      if (f.kind !== "deny" && /_currentUser|SelfScope|CurrentUser/.test(body)) return m[1];
    }
  }
  return undefined;
}

/** The write-scope filter `agg`'s entity (or, TPH, its root) declares. */
function javaWriteScopeFilter(
  agg: AggFacts,
  files: ReadonlyMap<string, string>,
): string | undefined {
  const want = `${agg.name}_writeScope`;
  const seen = new Set<string>();
  let name: string | undefined = agg.name;
  while (name && !seen.has(name)) {
    seen.add(name);
    const entity = javaEntityFile({ ...agg, name }, files);
    if (!entity) return undefined;
    if (entity.includes(`@FilterDef(name = "${want}", autoEnabled = false`)) return want;
    name = /\bclass\s+\w+\s+extends\s+(\w+)/.exec(entity)?.[1];
  }
  return undefined;
}

/** The impl method that calls a Spring Data repository method — where the
 *  `disableFilter` of a bypassing read lives.  Empty for any other site. */
function javaCallerWindow(site: ReadSite, files: ReadonlyMap<string, string>): string {
  if (!site.file.endsWith("JpaRepository.java")) return "";
  const call = new RegExp(`\\bjpa\\.${esc(site.scope)}\\(`);
  for (const [p, text] of files) {
    if (!p.endsWith("RepositoryImpl.java")) continue;
    const m = call.exec(text);
    if (!m) continue;
    const start = text.lastIndexOf("\n    public ", m.index);
    const end = text.indexOf("\n    }\n", m.index);
    return text.slice(Math.max(0, start), end < 0 ? undefined : end);
  }
  return "";
}

/** The names of the auto-enabled Hibernate `@Filter`s that carry principal
 *  conjunct `f` for `agg`: a filter on the aggregate's entity, or on an entity
 *  it `extends` (a TPH concrete's are hosted on the root), whose condition
 *  binds every claim of `f` as a `:currentUser<Claim>` parameter. */
function javaPrincipalFilterNames(
  f: FilterFact,
  agg: AggFacts,
  files: ReadonlyMap<string, string>,
): string[] {
  if (f.claims.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  let name: string | undefined = agg.name;
  while (name && !seen.has(name)) {
    seen.add(name);
    const entity = javaEntityFile({ ...agg, name }, files);
    if (!entity) break;
    for (const m of entity.matchAll(
      /@Filter\(name\s*=\s*"(\w+)",\s*condition\s*=\s*"((?:[^"\\]|\\.)*)"\)/g,
    )) {
      const cond = m[2] ?? "";
      if (
        f.claims.every((c) =>
          new RegExp(
            `:currentUser(?:Subtree|IsNull|Name|Csv)?${esc(pascal(c))}(?:AsUuid)?\\b`,
          ).test(cond),
        )
      ) {
        out.push(m[1]!);
      }
    }
    name = /\bclass\s+\w+\s+extends\s+(\w+)/.exec(entity)?.[1];
  }
  return out;
}

/** The MikroORM schema filter that renders conjunct `f` on the entity a read of
 *  `storage` queries, read off the emitted `host/entities.ts`.  A TPH concrete
 *  (`class CarRow extends VehicleRow`) is filtered by its ROOT's schema. */
function mikroFilterName(
  f: FilterFact,
  storage: string,
  files: ReadonlyMap<string, string>,
): string | undefined {
  const entities = [...files.entries()].find(([p]) => p.endsWith("host/entities.ts"))?.[1];
  if (!entities) return undefined;
  const cls = storage.split(/[.\s]/).filter(Boolean).pop() ?? storage;
  const host = entities.match(new RegExp(`export class ${esc(cls)} extends (\\w+)`))?.[1] ?? cls;
  const at = entities.indexOf(`export const ${host}Schema = new EntitySchema`);
  if (at < 0) return undefined;
  const next = entities.indexOf("\nexport const ", at + 1);
  const schema = entities.slice(at, next < 0 ? entities.length : next);
  const fAt = schema.indexOf("  filters: {");
  if (fAt < 0) return undefined;
  const block = schema.slice(fAt, schema.indexOf("\n  },", fAt));
  const starts = [...block.matchAll(/^ {4}"([^"]+)": \{/gm)];
  const entries = starts.map((m, i) => ({
    name: m[1]!,
    body: block.slice(m.index!, starts[i + 1]?.index ?? block.length),
  }));
  if (f.kind === "deny") return entries.find((e) => e.name === "loom.deny")?.name;
  const principal = entries.filter((e) => /\bfilterUser\(/.test(e.body));
  const named = f.origin === undefined ? "loom.filter" : f.origin;
  return (
    principal.find((e) => e.name === named) ?? (f.origin === undefined ? principal[0] : undefined)
  )?.name;
}

function javaEntityFile(agg: AggFacts, files: ReadonlyMap<string, string>): string | undefined {
  for (const [p, text] of files) {
    if (p.endsWith(`/${agg.name}.java`) && /@Entity\b/.test(text)) return text;
  }
  return undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// Site extraction + the scope-filter sweep.
// ─────────────────────────────────────────────────────────────────────────────

/** Net open parentheses in `s` (string contents are not special-cased: the
 *  census only needs "is the second hit still inside the first hit's call"). */
/** Is the second of two hits, `gap` apart, part of the FIRST hit's read
 *  expression?  Either it sits inside the first hit's still-open parentheses,
 *  or it is a method-chain continuation (`select(…)` ⏎ `.select_from(…)`): the
 *  gap closes back to depth 0 and then holds only whitespace. */
function sameExpression(gap: string): boolean {
  let d = 0;
  let opened = false;
  for (let i = 0; i < gap.length; i++) {
    const ch = gap[i];
    if (ch === "(") {
      d++;
      opened = true;
    } else if (ch === ")") {
      // Closing a group the first hit did not open: its expression has ended.
      if (!opened) return false;
      d--;
    }
    if (opened && d === 0) return /^\s*$/.test(gap.slice(i + 1));
  }
  // The first hit's group never closed inside the gap: the second hit is
  // nested in it.
  return opened;
}

/** A helper's definition: same file first (a private predicate), then the same
 *  directory (a Spring Data interface beside its `…RepositoryImpl`), then the
 *  rest of the emission (a .NET `Specification` class in its own file). */
function helperDef(
  helper: Helper,
  name: string,
  file: string,
  text: string,
  files: ReadonlyMap<string, string>,
  loc: Locator,
): string | undefined {
  const re = helper.def(name);
  const own = re.exec(text);
  if (own) return own[0];
  const dir = file.slice(0, file.lastIndexOf("/") + 1);
  const rest = [...files.entries()].filter(([p]) => p !== file && loc.files(p));
  rest.sort(([a], [b]) => Number(!a.startsWith(dir)) - Number(!b.startsWith(dir)));
  for (const [, body] of rest) {
    const m = re.exec(body);
    if (m) return m[0];
  }
  return undefined;
}

export function readSites(variant: VariantId, files: ReadonlyMap<string, string>): ReadSite[] {
  const loc = LOCATORS[variant];
  const out: ReadSite[] = [];
  for (const [file, rawText] of files) {
    if (!loc.files(file)) continue;
    const text = loc.prepare ? loc.prepare(files, rawText) : rawText;
    const hits: { at: number; storage: string }[] = [];
    for (const re of loc.reads) {
      const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
      for (const m of text.matchAll(g)) {
        // A pattern with an EMPTY capture reads the file's own aggregate (a
        // delegating document find): its storage is the repository's name.
        const own = (file.split("/").pop() ?? file)
          .replace(/\.[^.]+$/, "")
          .replace(/(?:RepositoryImpl|Repository|_repository|-repository|\.repository)$/, "");
        hits.push({ at: m.index ?? 0, storage: m[1] ? m[1] : own });
      }
    }
    if (hits.length === 0) continue;
    hits.sort((a, b) => a.at - b.at);
    // One read expression can match twice (python's `select(OrderRow.status,
    // …)` then `.select_from(OrderRow)` on the next line; an Ecto `from` piped
    // into `Repo.all()`): a hit that sits INSIDE the open parentheses of the
    // hit before it is the same read, not a second one, so it is folded into
    // its predecessor's window rather than cutting that window short.
    const merged: typeof hits = [];
    for (const h of hits) {
      const prev = merged[merged.length - 1];
      if (prev && prev.storage === h.storage && sameExpression(text.slice(prev.at, h.at))) continue;
      if (prev && prev.at === h.at) continue;
      merged.push(h);
    }
    hits.length = 0;
    hits.push(...merged);
    const scopes = scopesOf(text, loc.openers);
    const fileLabel = (file.split("/").pop() ?? file).replace(/\.[^.]+$/, "");
    hits.forEach((h, i) => {
      const scope = scopeAt(scopes, h.at);
      const next = hits.slice(i + 1).find((n) => n.at > h.at);
      const end = next && next.at < scope.end ? next.at : scope.end;
      const prevInScope = hits
        .slice(0, i)
        .reverse()
        .find((p) => p.at >= scope.start);
      const begin = loc.preamble && !prevInScope ? scope.start : h.at;
      let window = text.slice(begin, end);
      for (const helper of loc.helpers ?? []) {
        const g = new RegExp(helper.ref.source, "g");
        const seen = new Set<string>();
        for (const m of window.matchAll(g)) {
          const name = m[1]!;
          if (seen.has(name)) continue;
          seen.add(name);
          const def = helperDef(helper, name, file, text, files, loc);
          if (def) window += `\n/*helper*/ ${def}`;
        }
      }
      const line = lineOf(text, h.at);
      out.push({
        file,
        line,
        storage: h.storage,
        scope: scope.label,
        fileLabel,
        window,
        ...(isNodeVariant(variant) && !reachedAt(files, file, line) ? { unreached: true } : {}),
      });
    });
  }
  return out;
}

export interface ClassifiedSite extends ReadSite {
  readonly aggregate: string;
  readonly kind: ReadKind | "unclassified";
  /** The IR read the site was matched to (find / projection name), if any. */
  readonly read?: string;
  readonly bypass: BypassFact;
  /** The matched read's own principal predicate, if it has one. */
  readonly own?: FilterFact;
}

/** Classify one site against the aggregate it reads.  Order matters: an IR
 *  find/projection name is matched BEFORE the variant's generic names, so a
 *  find called `list` is a find, not the root list. */
export function classifySite(variant: VariantId, site: ReadSite, agg: AggFacts): ClassifiedSite {
  const loc = LOCATORS[variant];
  const label = norm(site.scope);
  const fileLabel = norm(site.fileLabel);
  const byName = (r: ReadFact): boolean => {
    const n = norm(r.name);
    if (loc.nodeMethods && r.nodeMethod !== undefined) {
      const method = norm(r.nodeMethod);
      if (label === method || label === `${method}async`) return true;
    }
    if (r.name === "all" && ["findall", "findallpaged", "list", "listall"].includes(label))
      return true;
    return (
      label === n ||
      label === `${n}async` ||
      label === `${n}projection` ||
      label === `${n}qp` ||
      label === `readquery${n}` ||
      // The same read, one page of it.
      label === `readquery${n}page` ||
      label === `${n}page` ||
      label === `${n}projectionpage` ||
      // A read port runs the `from` query of another database's projection.
      label === `${n}source` ||
      label === `run${n}` ||
      label === `run${n}async`
    );
  };
  const find =
    agg.finds.find(byName) ??
    agg.finds.find(
      (r) =>
        label === "run" &&
        (fileLabel === norm(r.name) ||
          (variant === "elixir" &&
            r.elixirModule !== undefined &&
            fileLabel === norm(r.elixirModule))),
    );
  if (find) {
    return {
      ...site,
      aggregate: agg.name,
      kind: "find",
      read: find.name,
      bypass: find.bypass,
      own: find.own,
    };
  }
  const proj =
    agg.projections.find(byName) ??
    agg.projections.find(
      (p) =>
        fileLabel === `${norm(p.name)}qphandler` ||
        fileLabel === norm(p.name) ||
        fileLabel === snake(p.name).replace(/_/g, ""),
    );
  if (proj) {
    return {
      ...site,
      aggregate: agg.name,
      kind: "projection",
      read: proj.name,
      bypass: proj.bypass,
      own: proj.own,
    };
  }
  // The history reader selects one target's `audit_entries` rows by (kind,
  // targetType, targetId), with no predicate of the store's own: it runs only
  // after that target row's filtered load, which the target's sites judge.  The
  // history store's `trail` and `trailPage` are the same read, and take the
  // loaded row itself.
  const trail = /^trail(Page)?$/.test(site.scope) && site.file.endsWith("/history.store.ts");
  if (agg.name === "AuditEntry" && (trail || /^read\w+History$/.test(site.scope)))
    return { ...site, aggregate: agg.name, kind: "helper", bypass: NO_BYPASS };
  // The load every write goes through, past the capabilities its name lists: the write
  // rules are asked in it, and the read it goes through is a find of its own.
  const load = /^getbyid(ignoring\w+)$/.exec(label);
  const through = load && agg.finds.find((r) => norm(r.name) === `findbyid${load[1]}`);
  if (through && loc.nodeMethods)
    return { ...site, aggregate: agg.name, kind: "commandLoad", bypass: through.bypass };
  const k = loc.classify(site.scope, site.fileLabel);
  if (k) return { ...site, aggregate: agg.name, kind: k, bypass: NO_BYPASS };
  return { ...site, aggregate: agg.name, kind: "unclassified", bypass: NO_BYPASS };
}

/** The switch gate's admission read (`orgReadable`) of a tenancy with no claim
 *  names the conjunct it drops: the registry's self-scope keys on the
 *  operating tenant, the value the gate is deciding, so the read passes
 *  `{ ignoring: ["tenancy"] }` and a membership admits the switch.  Read off
 *  the site's raw source line (the window has the scope call expanded). */
function gateBypass(site: ClassifiedSite, files: ReadonlyMap<string, string>): BypassFact {
  if (norm(site.scope) !== "orgreadable") return site.bypass;
  const line = files.get(site.file)?.split("\n")[site.line - 1] ?? "";
  const m = /\{\s*ignoring:\s*\[([^\]]*)\]\s*\}/.exec(line);
  if (!m) return site.bypass;
  return { bypassAll: false, bypassCaps: [...m[1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]!) };
}

export interface Finding {
  readonly variant: VariantId;
  readonly file: string;
  readonly line: number;
  readonly aggregate: string;
  readonly scope: string;
  readonly kind: ClassifiedSite["kind"];
  /** `missing` — a conjunct the IR applies is absent (FAIL-OPEN: a leak);
   *  `retained` — a conjunct an `ignoring` bypasses is still present
   *  (FAIL-CLOSED: the bypass is not honoured); `unclassified` — a read of a
   *  filtered aggregate the census cannot attribute to any IR read. */
  readonly problem: "missing" | "retained" | "unclassified";
  readonly conjunct?: FilterFact["kind"];
}

/** A stable key for a finding — what the pins register lists. */
export const findingKey = (f: Finding): string =>
  `${f.variant} ${f.problem}${f.conjunct ? `:${f.conjunct}` : ""} ${f.aggregate}@${f.scope || "<file>"} (${f.file.split("/").slice(-2).join("/")})`;

export interface SweepResult {
  readonly sites: ClassifiedSite[];
  readonly findings: Finding[];
}

/** The VACUITY guard: every read the IR says exists over a censused aggregate
 *  — each find and retrieval, each query-time projection, and the by-id load —
 *  must have been LOCATED at one or more classified sites.  A read the census
 *  cannot find is a read it cannot check: without this, a new emission shape
 *  (a helper call, a pipe, a delegating find) would drop out of the sweep and
 *  the sweep would stay green over nothing. */
export function uncoveredReads(
  sites: readonly ClassifiedSite[],
  facts: readonly AggFacts[],
  variant: VariantId,
): string[] {
  const out: string[] = [];
  // Node writes nothing behind a gate that refuses everyone.  A read it does write is
  // swept like any other, and its refusal is sweep G's and B's.
  const refused = (r: { readonly closed?: boolean }): boolean =>
    isNodeVariant(variant) && r.closed === true;
  for (const agg of facts) {
    // A read nothing calls serves no request, so it proves nothing about one.
    const mine = sites.filter((s) => s.aggregate === agg.name && !s.unreached);
    for (const r of [...agg.finds, ...agg.projections]) {
      if (r.nodeOnly && !isNodeVariant(variant)) continue;
      if (r.onConcretes) {
        const concretes = facts.filter(
          (f) => !f.abstract && f.projections.some((x) => x.name === r.name),
        );
        if (concretes.length === 0) out.push(`${agg.name}.${r.name}`);
        continue;
      }
      // A shared table answers a base's projection in one read of the base's own,
      // so the concrete's copy of it stands uncalled beside that one.
      const byBase = sites.some(
        (s) =>
          s.aggregate === agg.table && agg.table !== agg.name && s.read === r.name && !s.unreached,
      );
      const uncalled = sites.some(
        (s) => s.aggregate === agg.name && s.read === r.name && s.unreached,
      );
      if (!mine.some((s) => s.read === r.name) && !(uncalled && byBase) && !refused(r))
        out.push(`${agg.name}.${r.name}`);
    }
    if (
      !agg.abstract &&
      !refused(agg) &&
      !mine.some(
        (s) => (s.kind === "root" || s.kind === "commandLoad") && /byid/.test(norm(s.scope)),
      )
    ) {
      out.push(`${agg.name}.<byId>`);
    }
  }
  return out;
}

/** THE scope-filter sweep: every read of every filtered aggregate's storage,
 *  checked against the conjuncts the IR applies to that read. */
export function scopeFilterSweep(
  variant: VariantId,
  files: ReadonlyMap<string, string>,
  facts: readonly AggFacts[],
): SweepResult {
  const loc = LOCATORS[variant];
  const sites: ClassifiedSite[] = [];
  const findings: Finding[] = [];
  const raw = readSites(variant, files);
  for (const site of raw) {
    // Every TPH concrete reads the hierarchy root's ONE table, so a storage
    // token naming the table names a family, not an aggregate: the concrete is
    // the one whose repository file the read sits in, and the root keeps its
    // own reader's.  (An ORM with native inheritance — JPA — names the
    // concrete's entity instead, which the aggregate's own name matches.)
    const owners = facts.filter(
      (a) => storageNames(site.storage, a.name) || storageNames(site.storage, a.table),
    );
    const fileOwner = norm(site.fileLabel);
    const agg =
      owners.find((a) => a.name !== a.table && fileOwner.startsWith(norm(a.name))) ??
      owners.find((a) => a.name === a.table) ??
      owners[0];
    if (!agg) continue; // an unfiltered aggregate's read — not this census's subject
    const classified = classifySite(variant, site, agg);
    const c = { ...classified, bypass: gateBypass(classified, files) };
    sites.push(c);
    const base = {
      variant,
      file: c.file,
      line: c.line,
      aggregate: agg.name,
      scope: c.scope,
      kind: c.kind,
    };
    if (c.kind === "write" || c.kind === "helper") continue;
    if (c.kind === "unclassified") {
      findings.push({ ...base, problem: "unclassified" });
      continue;
    }
    const required: FilterFact[] = [];
    const bypassed: FilterFact[] = [];
    const conjuncts = c.kind === "commandLoad" && agg.writeScope ? [agg.writeScope] : agg.filters;
    for (const f of conjuncts) (isBypassed(f, c.bypass) ? bypassed : required).push(f);
    if (c.own) required.push(c.own);
    for (const f of required) {
      if (!loc.carries(f, c, agg, files))
        findings.push({ ...base, problem: "missing", conjunct: f.kind });
    }
    for (const f of bypassed) {
      if (loc.carries(f, c, agg, files))
        findings.push({ ...base, problem: "retained", conjunct: f.kind });
    }
  }
  return { sites, findings };
}

// ─────────────────────────────────────────────────────────────────────────────
// Sweep G — `requires` gates, located in emitted source.
//
// Every `requires` the IR carries renders, on every backend, as a guard whose
// 403 detail is a literal derivable from the IR (`Forbidden: <predicate
// source>` for an operation / lifecycle / workflow / handler gate, `Forbidden:
// find <name>`, `Forbidden: projection <name>`, `Forbidden: workflow <name>
// instances`) — the goldens pin that the detail is byte-identical five ways
// (#2541).  So the census locates each gate by its detail literal and requires
// the literal to sit in a scope the gate's surface NAMES (the operation, the
// lifecycle verb, the find, the projection, the workflow) of a file of the
// gate's aggregate.  A gate emitted as NOTHING — the #2446 shape — loses its
// literal from exactly the scope that should hold it, even when an identical
// predicate guards a sibling operation elsewhere.
//
// On node the sites come from `test/_helpers/node-gate-sites.ts` instead, and
// `nodeCallFindings` adds what only a followed call can tell.
// ─────────────────────────────────────────────────────────────────────────────

export interface GateFact {
  /** Stable key: `<surface> <owner>.<name>`. */
  readonly key: string;
  /** The 403 detail(s) the gate may render with. */
  readonly details: readonly string[];
  /** Tokens, ANY of which the emission's scope/file context must contain
   *  (normalized): the operation name, the lifecycle verb, the find name … */
  readonly anchors: readonly string[];
  /** A token the context must ALSO contain when set — the owning aggregate,
   *  so `destroy` on `Crate` cannot be satisfied by `destroy` on `Shipment`. */
  readonly owner?: string;
  /** Constant true in the IR: it refuses nobody.  Node writes nothing for it; another
   *  backend may write a guard that always passes.  `OPEN_GATES` lists every one. */
  readonly open?: boolean;
  /** Constant false in the IR: it refuses everyone.  Node writes its bare `throw`. */
  readonly closed?: boolean;
  /** An open read: whether a backend writes the guard is spelling. */
  readonly unwritten?: boolean;
  /** The routed handlers that reach the surface, when each holds a closed gate: one
   *  that is refused ahead of everything else reaches no other gate.  Node only. */
  readonly doors?: readonly Door[];
  /** The folder of the context whose rows the gate guards, for a built-in
   *  aggregate several contexts hold. */
  readonly holder?: string;
}

/** A routed handler with a gate that refuses everyone. */
interface Door {
  /** The names it may be emitted under. */
  readonly names: readonly string[];
  /** The 403 details of its closed gates. */
  readonly closed: readonly string[];
}

type Requires = Extract<StmtIR | WorkflowStmtIR, { kind: "requires" }>;

function requiresIn(stmts: readonly StmtIR[]): Requires[] {
  const out: Requires[] = [];
  for (const s of stmts)
    walkStmtsDeep(s, (n) => {
      if (n.kind === "requires") out.push(n);
    });
  return out;
}

function workflowRequiresIn(stmts: readonly WorkflowStmtIR[]): Requires[] {
  const out: Requires[] = [];
  for (const s of stmts)
    walkWorkflowStmtsDeep(s, (n) => {
      if (n.kind === "requires") out.push(n);
    });
  return out;
}

const gateDetail = (g: Pick<Requires, "source" | "expr">) => ({
  details: [`Forbidden: ${g.source}`],
  ...constancy(g.expr),
});

// A gate is constant by its IR expression, folded.  What the emitted text looks like
// never makes it one.
const admitsAll = (e: ExprIR | undefined): boolean => e !== undefined && foldConst(e) === true;
const refusesAll = (e: ExprIR | undefined): boolean => e !== undefined && foldConst(e) === false;
const constancy = (e: ExprIR) => ({ open: admitsAll(e), closed: refusesAll(e) });

const routedOf = (ctx: BoundedContextIR): RoutedHandler[] => [
  ...(ctx.commandHandlers ?? []).map((handler) => ({ kind: "command" as const, handler })),
  ...(ctx.queryHandlers ?? []).map((handler) => ({ kind: "query" as const, handler })),
];

/** What a routed handler's code may be called: the function answering its record
 *  (whole, or a page of it), or the route it is bound to. */
function emittedNames(h: RoutedHandler["handler"], ctx: BoundedContextIR): string[] {
  const record = h.params.map((p) => requestRecordFor(p.type, ctx)?.name).find((n) => n);
  return [`dispatch${record}`, `page${record}`, lowerFirst(h.name)];
}

/** The acts the statements of a body name, as the gates call them. */
function actsOf(stmts: readonly WorkflowStmtIR[]): Set<string> {
  const owes = new Set<string>();
  for (const s of stmts)
    walkWorkflowStmtsDeep(s, (n) => {
      if (n.kind === "op-call") owes.add(`operation ${n.aggName}.${n.op}`);
      else if (n.kind === "factory-let") owes.add(`create ${n.aggName}`);
      else if (n.kind === "repo-delete") owes.add(`destroy ${n.aggName}`);
    });
  return owes;
}

const closedDetails = (r: RoutedHandler, ctx: BoundedContextIR): string[] => [
  ...new Set(
    routedGates(r, ctx)
      .filter((g) => refusesAll(g.expr))
      .map((g) => gateDetail(g).details[0]!),
  ),
];

/** The `doors` of `surface` (`handler X`, `create T`, …): none when a handler that
 *  reaches it holds no closed gate, or a workflow reaches it too. */
function doorsOf(surface: string, ctx: BoundedContextIR): { doors?: readonly Door[] } {
  const inWorkflow = ctx.workflows.some((wf) =>
    [...wf.creates, ...(wf.subscriptions ?? [])].some((b) => actsOf(b.statements).has(surface)),
  );
  if (inWorkflow) return {};
  const doors = routedOf(ctx)
    .filter(
      (r) => `handler ${r.handler.name}` === surface || actsOf(r.handler.statements).has(surface),
    )
    .map((r) => ({ names: emittedNames(r.handler, ctx), closed: closedDetails(r, ctx) }));
  return doors.length > 0 && doors.every((d) => d.closed.length > 0) ? { doors } : {};
}

/** Every gate of a model that is constant true, as `<surface>: <detail>`. */
export function openGates(model: LoomModel): string[] {
  const out = gateFacts(model).flatMap((g) =>
    g.open ? g.details.map((d) => `${g.key}: ${d}`) : [],
  );
  for (const ctx of model.systems.flatMap((s) => s.subdomains.flatMap((d) => d.contexts)))
    for (const r of routedOf(ctx))
      for (const g of routedGates(r, ctx))
        if (admitsAll(g.expr)) out.push(`handler ${r.handler.name}: ${gateDetail(g).details[0]}`);
  return [...new Set(out)].sort();
}

/** Every `requires` gate a BACKEND-served context carries. */
export function gateFacts(model: LoomModel): GateFact[] {
  const out: GateFact[] = [];
  for (const sys of model.systems) {
    const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
    const routedHandlers = new Set<string>();
    for (const api of sys.apis ?? []) {
      for (const route of api.routes) {
        const r = resolveRoute(route, contexts);
        if (r) routedHandlers.add(`${r.context.name}.${r.routed.handler.name}`);
      }
    }
    for (const sd of sys.subdomains) {
      for (const ctx of sd.contexts) {
        for (const agg of ctx.aggregates) {
          for (const op of agg.operations ?? []) {
            if (op.visibility !== undefined && op.visibility !== "public") continue;
            for (const g of requiresIn(op.statements)) {
              out.push({
                key: `operation ${agg.name}.${op.name}`,
                ...gateDetail(g),
                ...doorsOf(`operation ${agg.name}.${op.name}`, ctx),
                anchors: [op.name],
                // A handler named by the operation alone (`ChangeRole`) says
                // which aggregate by being unambiguous, not by spelling it.
                ...(routedHandlers.has(`${ctx.name}.${upperFirst(op.name)}`)
                  ? {}
                  : { owner: agg.name }),
                ...(servedPerContext(agg) ? { holder: contextFiles(ctx.name).dir } : {}),
              });
            }
          }
          for (const g of lifecycleGates(canonicalCreate(agg))) {
            out.push({
              key: `create ${agg.name}`,
              ...gateDetail(g),
              ...doorsOf(`create ${agg.name}`, ctx),
              anchors: ["create"],
              owner: agg.name,
            });
          }
          for (const g of lifecycleGates(canonicalDestroy(agg))) {
            out.push({
              key: `destroy ${agg.name}`,
              ...gateDetail(g),
              ...doorsOf(`destroy ${agg.name}`, ctx),
              anchors: ["destroy", "delete"],
              owner: agg.name,
            });
          }
        }
        for (const repo of ctx.repositories) {
          for (const f of repo.finds) {
            const gate = loweredFind(f).requires;
            if (!gate) continue;
            out.push({
              ...constancy(gate),
              unwritten: admitsAll(gate),
              key: `find ${repo.aggregateName}.${f.name}`,
              details: [`Forbidden: find ${f.name}`],
              anchors: f.name === "all" ? ["all", "list", "index"] : [f.name],
              owner: repo.aggregateName,
            });
          }
          const historyGate = loweredFind(repo.historyFind)?.requires;
          if (repo.historyFind && historyGate) {
            out.push({
              ...constancy(historyGate),
              unwritten: admitsAll(historyGate),
              key: `history ${repo.aggregateName}`,
              details: [`Forbidden: find ${repo.historyFind.name}`],
              anchors: ["history"],
              owner: repo.aggregateName,
            });
          }
        }
        for (const p of ctx.projections ?? []) {
          const gate = p.query && loweredProjectionQuery(p.query).requires;
          if (!gate) continue;
          out.push({
            ...constancy(gate),
            key: `projection ${p.name}`,
            details: [`Forbidden: projection ${p.name}`],
            anchors: [p.name, "projection"],
          });
        }
        for (const wf of ctx.workflows) {
          const instanceGate = loweredWorkflow(wf).instanceReadGate;
          if (instanceGate) {
            out.push({
              ...constancy(instanceGate),
              key: `workflowInstances ${wf.name}`,
              details: [`Forbidden: workflow ${wf.name} instances`],
              anchors: [wf.name, "instance"],
            });
          }
          const entries = [
            ...wf.creates
              .filter((c) => c.triggerKind === "command")
              .map((c) => ({ name: c.name ?? "create", stmts: c.statements })),
          ];
          for (const e of entries) {
            for (const g of workflowRequiresIn(e.stmts)) {
              out.push({
                key: `workflow ${wf.name}.${e.name}`,
                ...gateDetail(g),
                anchors: [e.name, wf.name, camelId(workflowStartOperation(wf))],
              });
            }
          }
        }
        for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]) {
          // A paged handler is reached only through a route; one no route
          // reaches is emitted nowhere, so its gate has nothing to guard.
          if (
            h.returnType &&
            pagedReturn(h.returnType) &&
            !routedHandlers.has(`${ctx.name}.${h.name}`)
          )
            continue;
          for (const g of workflowRequiresIn(h.statements)) {
            out.push({
              key: `handler ${h.name}`,
              ...gateDetail(g),
              ...doorsOf(`handler ${h.name}`, ctx),
              // A handler a `send` reaches is emitted under its record's name.
              anchors: [
                h.name,
                ...h.params.map((p) => requestRecordFor(p.type, ctx)?.name ?? h.name),
              ],
            });
          }
        }
      }
    }
  }
  return out;
}

export interface GateSite {
  readonly file: string;
  readonly line: number;
  readonly detail: string;
  /** Its condition is constant: it refuses nobody.  Told for node only. */
  readonly vacuous?: boolean;
  /** A bare refusal (`Refusal.closed`).  Told for node only. */
  readonly closed?: NonNullable<NodeGateSite["closed"]>;
  /** The gated function it is applied through.  Told for node only. */
  readonly through?: string;
  /** The name of the body that applies it.  Told for node only. */
  readonly label?: string;
  /** Normalized `<file label>|<enclosing scope label>` — what anchors match. */
  readonly context: string;
}

/** A `"Forbidden: …"` string literal, in any backend's quoting — or the BARE
 *  `"Forbidden"` detail, but only as the argument of a denial (a bare
 *  `"Forbidden"` is also every backend's 403 TITLE, which is not a gate). */
const FORBIDDEN_LITERAL =
  /"(Forbidden: (?:[^"\\]|\\.)*)"|(?:Forbidden(?:Error|Exception)\(\s*|\{:forbidden,\s*)"(Forbidden)"/g;

const unescapeLiteral = (s: string): string => s.replace(/\\(.)/g, "$1");

/** The variants whose output is TypeScript: what they apply is read from what
 *  their code calls (`test/_helpers/node-calls.ts`), not from its text. */
export const isNodeVariant = (variant: VariantId): boolean =>
  variant === "node" || variant === "mikroorm";

/** The readers of the projections that read past a row filter (`ignoring …`): the read sweep
 *  holds each to exactly the filters it keeps. */
const unscopedReaders = (model: LoomModel): ReadonlySet<string> =>
  new Set(
    model.systems
      .flatMap((s) => s.subdomains.flatMap((d) => d.contexts))
      .flatMap((c) => c.projections ?? [])
      .filter((p) => p.query !== undefined && (p.query.bypassAll || p.query.bypassCaps?.length))
      .flatMap((p) => [queryProjectionReaderName(p), queryProjectionPageReaderName(p)]),
  );

/** The rules only a followed call can tell, over a node emission.  Empty when the
 *  app is sound: every act behind its gate (A), every handler running what it owes
 *  (B), every other refusal the plan decides (R), every scoped store narrowed (O),
 *  no scope built and dropped (D). */
export function nodeCallFindings(
  files: ReadonlyMap<string, string>,
  gates: readonly GateFact[],
  model: LoomModel,
): string[] {
  return [
    ...ungatedActs(files, gates).map((f) => `A ${f}`),
    ...handlerGaps(files, model).map((f) => `B ${f}`),
    ...owedRefusals(nodeAppsOf(files), model).findings.map((f) => `R ${f}`),
    ...nodeAppsOf(files).flatMap((app) => [
      ...storeScopes(app, unscopedReaders(model)).findings.map((f) => `O ${f}`),
      ...droppedScopes(app).map((f) => `D ${f}`),
    ]),
  ];
}

/** Whether the running app reaches the code at `line` of `file`. */
function reachedAt(files: ReadonlyMap<string, string>, file: string, line: number): boolean {
  return nodeAppsOf(files).some((app) => {
    if (!file.startsWith(app.root)) return false;
    const body = app.bodyAt(file.slice(app.root.length), line);
    return body !== undefined && app.reached(body);
  });
}

const NODE_GATES = new WeakMap<ReadonlyMap<string, string>, NodeGates[]>();
function nodeGatesOf(files: ReadonlyMap<string, string>): NodeGates[] {
  const hit = NODE_GATES.get(files);
  if (hit) return hit;
  const made = nodeAppsOf(files).map(nodeGates);
  NODE_GATES.set(files, made);
  return made;
}

function nodeGateSites(files: ReadonlyMap<string, string>): GateSite[] {
  return nodeGatesOf(files).flatMap((app) =>
    app.sites.map(({ file, line, detail, vacuous, closed, through, body }) => {
      const label = (file.split("/").pop() ?? file).replace(/\.[^.]+$/, "");
      const folder = file.split("/").slice(-3, -1).join("");
      return {
        file,
        line,
        detail,
        vacuous,
        ...(closed ? { closed } : {}),
        ...(through ? { through } : {}),
        label: body.label,
        context: `${norm(folder)}|${norm(label)}|${norm(body.label)}`,
      };
    }),
  );
}

/** Sweep A (node): the acts a request reaches that run without a gate the IR
 *  gives them, wherever in the app they run. */
export function ungatedActs(
  files: ReadonlyMap<string, string>,
  gates: readonly GateFact[],
): string[] {
  const acts = gates.flatMap((g) =>
    g.details.map((detail) => ({
      act: g.key,
      detail,
      open: g.open === true,
      closed: g.closed === true,
      ...(g.holder ? { holder: g.holder } : {}),
    })),
  );
  return nodeGatesOf(files).flatMap((app) => unguardedActs(app, acts));
}

/** Sweep B (node): what a handler's body owes that its emitted body does not run:
 *  the acts its statements name, and every gate the plan puts on it, the read gate
 *  ahead of a write's load included.  `context.handler: <act or refusal>`.  And the
 *  gate of an act the body spells itself. */
export function handlerGaps(files: ReadonlyMap<string, string>, model: LoomModel): string[] {
  const out: string[] = [];
  const apps = nodeGatesOf(files);
  for (const sys of model.systems) {
    for (const ctx of sys.subdomains.flatMap((sd) => sd.contexts)) {
      for (const r of routedOf(ctx)) {
        const h = r.handler;
        const names = emittedNames(h, ctx);
        const emitted = apps.flatMap((app) =>
          [...app.runs]
            .filter(([b]) => names.includes(b.label))
            .map(([body, ran]) => ({
              ran: [...ran].map(norm),
              sites: app.sites.filter((s) => s.body === body),
            })),
        );
        // One of its gates refuses everyone ahead of everything: it owes nothing else,
        // since nothing else is reached.
        const shut = closedDetails(r, ctx);
        if (emitted.some((e) => e.sites.some((s) => s.closed?.leads && shut.includes(s.detail))))
          continue;
        for (const act of actsOf(h.statements)) {
          if (!emitted.some((e) => e.ran.includes(norm(act))))
            out.push(`${ctx.name}.${h.name}: ${act}`);
        }
        // A handler nothing emits serves no request: its acts, if any, say so above.
        if (emitted.length === 0) continue;
        // Two gates may refuse with one detail (a row's read gate and its trail's),
        // so a detail is owed once per predicate the plan gives it.
        // One that refuses nobody is not written (`OPEN_GATES` lists it).
        const byDetail = new Map<string, Set<string>>();
        for (const g of routedGates(r, ctx)) {
          const { details, open } = gateDetail(g);
          if (open) continue;
          const predicates = byDetail.get(details[0]!) ?? new Set();
          predicates.add(JSON.stringify(g.expr, (k, x) => (k === "origin" ? undefined : x)));
          byDetail.set(details[0]!, predicates);
        }
        for (const [detail, predicates] of byDetail) {
          const passes = (e: (typeof emitted)[number]): boolean => {
            const guards = e.sites.filter(
              (s) => s.detail === detail && applies(s, shut.includes(detail)),
            );
            return new Set(guards.map((s) => s.when)).size >= predicates.size;
          };
          if (!emitted.some(passes)) out.push(`${ctx.name}.${h.name}: ${detail}`);
        }
        // An act's gate is a function of the gates module: a copy of it in the body could
        // drift from the one that protects the row.  A detail the handler states itself
        // is its own statement.
        const own = new Set<string>();
        const acts = new Set<string>();
        for (const s of h.statements)
          walkWorkflowStmtsDeep(s, (n) => {
            if (n.kind === "requires") own.add(gateDetail(n).details[0]!);
            for (const g of callGates(n, ctx, "request")) acts.add(gateDetail(g).details[0]!);
          });
        for (const e of emitted)
          for (const s of e.sites)
            if (s.through === undefined && acts.has(s.detail) && !own.has(s.detail))
              out.push(`${ctx.name}.${h.name}: spells ${s.detail} itself`);
      }
    }
  }
  return [...new Set(out)];
}

export function gateSites(variant: VariantId, files: ReadonlyMap<string, string>): GateSite[] {
  if (isNodeVariant(variant)) return nodeGateSites(files);
  const loc = LOCATORS[variant];
  const out: GateSite[] = [];
  for (const [file, text] of files) {
    if (!loc.files(file)) continue;
    if (!text.includes("Forbidden: ")) continue;
    const scopes = scopesOf(text, loc.openers);
    const fileLabel = (file.split("/").pop() ?? file).replace(/\.[^.]+$/, "");
    for (const m of text.matchAll(FORBIDDEN_LITERAL)) {
      const at = m.index ?? 0;
      out.push({
        file,
        line: lineOf(text, at),
        detail: unescapeLiteral((m[1] ?? m[2])!),
        context: `${norm(file.split("/").slice(-3, -1).join(""))}|${norm(fileLabel)}|${norm(scopeAt(scopes, at).label)}`,
      });
    }
  }
  return out;
}

/** Does emission `s` apply gate `g`: its detail, in a context naming the
 *  surface (and the owner, when the gate has one)? */
export function siteAppliesGate(s: GateSite, g: GateFact): boolean {
  if (!g.details.includes(s.detail)) return false;
  if (s.closed && !applies({ ...s, vacuous: false, when: "" }, g.closed === true)) return false;
  if (s.vacuous && !g.open) return false;
  // The owner may be spelled singular or plural in the path (`Categories/`).
  if (g.owner && !s.context.includes(norm(g.owner)) && !s.context.includes(norm(plural(g.owner))))
    return false;
  return g.anchors.some((a) => s.context.includes(norm(a)));
}

/** Sweep G: the gates the IR carries that NO emission applies. */
export function unappliedGates(
  gates: readonly GateFact[],
  sites: readonly GateSite[],
  variant: VariantId,
): string[] {
  const node = isNodeVariant(variant);
  const shut = (d: Door): boolean =>
    sites.some(
      (s) => s.closed?.leads && d.names.includes(s.label ?? "") && d.closed.includes(s.detail),
    );
  const owes = (g: GateFact): boolean =>
    !g.unwritten && !(node && (g.open || g.doors?.every(shut)));
  return gates
    .filter((g) => owes(g) && !sites.some((s) => siteAppliesGate(s, g)))
    .map((g) => g.key);
}

// ─────────────────────────────────────────────────────────────────────────────
// Sweep M — `mask unless` closure, located in emitted source.
//
// Every backend splits the aggregate's wire projection in two: a RAW
// serializer (the whole row — what the audit log snapshots, stored and never
// published) and a MASKED one (the raw projection with each `mask unless`
// field nulled unless the principal satisfies its predicate — what every READ
// answers).  The leak class is therefore two-sided, and the census asserts both
// sides over every emission:
//
//   M1  every MASKED serializer carries each masked field's predicate;
//   M2  every use of the RAW serializer is an audit-snapshot use (`before` /
//       `after`), never an egress — a read that answers with the raw projection
//       publishes the masked field whatever the masked serializer says;
//   M3  every audit-HISTORY change entry for a masked key sits under that key's
//       predicate (a masked field's change entry is DROPPED for a caller who
//       cannot unmask it, not redacted — `docs/auth.md`).
//
// The predicate is located by its rendered constants (a `permissions.<name>`
// reference renders as its runtime string, `"people.unmask"`, on every
// backend), which is what makes one marker work five ways.
// ─────────────────────────────────────────────────────────────────────────────

export interface MaskFact {
  readonly aggregate: string;
  /** The masked fields, by declared (camelCase) name. */
  readonly fields: readonly string[];
  /** The string constants each masked field's own predicate renders, by field. */
  readonly markers: ReadonlyMap<string, readonly string[]>;
  /** Each contained part carrying masked wire fields of its own.  Every
   *  backend but java inlines the part's redaction into the root serializer;
   *  java gives the part record its own `fromMasked`. */
  readonly parts: readonly {
    readonly name: string;
    readonly fields: readonly string[];
    readonly markers: ReadonlyMap<string, readonly string[]>;
  }[];
}

/** The string constants a mask predicate renders. */
function markersOf(pred: ExprIR): string[] {
  const markers = new Set<string>();
  walkExprDeep(pred, (n) => {
    if (n.kind === "literal" && n.lit === "string") markers.add(n.value.replace(/^"|"$/g, ""));
  });
  return [...markers];
}

/** How many masked fields' predicates render each string: a redacting serializer
 *  carries it that often. */
function markerCounts(rules: readonly ReadonlyMap<string, readonly string[]>[]) {
  const out = new Map<string, number>();
  for (const marker of rules.flatMap((r) => [...r.values()].flat()))
    out.set(marker, (out.get(marker) ?? 0) + 1);
  return out;
}

export function maskFacts(model: LoomModel): MaskFact[] {
  const out: MaskFact[] = [];
  for (const sys of model.systems) {
    for (const sd of sys.subdomains) {
      for (const ctx of sd.contexts) {
        for (const agg of ctx.aggregates) {
          // The visibility taint's fact: each masked field plus every wire
          // `derived` computed from one — both must redact.
          const masks = maskedReadPredicates(agg);
          const wire = new Set(responseWireFor(ctx.payloads, agg).map((w) => w.name));
          const masked = [...masks].filter(([name]) => wire.has(name));
          const parts = agg.parts
            .map((p) => ({
              name: p.name,
              wire: responseWireFor(ctx.payloads, p).filter((w) => wireMask(w) !== undefined),
            }))
            .filter((p) => p.wire.length > 0);
          if (masked.length === 0 && parts.length === 0) continue;
          out.push({
            aggregate: agg.name,
            fields: masked.map(([name]) => name),
            markers: new Map(masked.map(([name, pred]) => [name, markersOf(pred)])),
            parts: parts.map((p) => ({
              name: p.name,
              fields: p.wire.map((w) => w.name),
              markers: new Map(p.wire.map((w) => [w.name, markersOf(wireMask(w)!)])),
            })),
          });
        }
      }
    }
  }
  return out;
}

interface MaskLocator {
  /** Where a MASKED serializer for `agg` starts; its window is the scope (or,
   *  for an inline construction, the statement). */
  readonly masked: (agg: string) => RegExp;
  /** Inline constructions end at the statement, not the scope. */
  readonly maskedIsStatement?: boolean;
  /** A backend whose contained part has its OWN redacting mapper: the call the
   *  root's masked serializer must make into it… */
  readonly partRecord?: (part: string) => RegExp;
  /** …and where that mapper starts. */
  readonly partMapper?: (part: string) => RegExp;
  /** A USE of the raw serializer for `agg`. */
  readonly rawUse: (agg: string) => RegExp;
  /** The line of a raw use that makes it an audit SNAPSHOT (allowed). */
  readonly snapshot: RegExp;
  /** The snapshot local is only ever an argument on a line of its own (the
   *  audit row's constructor).  Its name is an ordinary word, so the name alone
   *  does not prove that the value stays out of a response. */
  readonly snapshotIsArgument?: true;
  /** A masked key spelled as an audit-history literal. */
  readonly historyKey: (field: string) => RegExp;
}

const MASK_LOCATORS: Record<VariantId, MaskLocator> = {
  node: tsMask(),
  mikroorm: tsMask(),
  dotnet: csMask(),
  dapper: csMask(),
  java: {
    masked: (agg) => new RegExp(`\\bstatic\\s+${esc(agg)}Response\\s+fromMasked\\(`),
    partRecord: (part) => new RegExp(`\\b${esc(part)}Response(?:::|\\.)fromMasked\\b`),
    partMapper: (part) => new RegExp(`\\bstatic\\s+${esc(part)}Response\\s+fromMasked\\(`),
    rawUse: (agg) => new RegExp(`\\b${esc(agg)}Response(?:\\.from|::from)\\b(?!Masked)`),
    snapshot: /\bvar\s+(?:before|after|auditBefore)\d*\s*=/,
    snapshotIsArgument: true,
    historyKey: (f) => new RegExp(`snapshotValue\\([^,]+,\\s*"${esc(f)}"\\)`),
  },
  python: {
    masked: () => /\bdef\s+to_wire_masked\(/,
    rawUse: () => /\bto_wire\(/,
    snapshot: /\b(?:__before|__after|before|after)\s*=/,
    historyKey: (f) => new RegExp(`audit_snapshot_value\\([^,]+,\\s*"${esc(f)}"\\)`),
  },
  elixir: {
    masked: (agg) => new RegExp(`^[ \\t]*defp\\s+serialize\\(${esc(snake(agg))}\\)\\s+do`, "m"),
    rawUse: (agg) => new RegExp(`\\bserialize_unmasked\\(${esc(snake(agg))}\\)`),
    // The masked serializer's own first line is the one allowed raw use; the
    // audit writer's `before:`/`after:` snapshots are the others.
    snapshot: /\bwire\s*=\s*serialize_unmasked\(\w+\)|\b(?:before|after):\s*serialize_unmasked\(/,
    // A history entry is a change row naming its field (`%{"field" =>
    // "salary", …}`) or the key list the unmasked entries fold over
    // (`Enum.flat_map(["name", "grade"], …)`); a handler's request key list
    // (`Map.take(params, ["label", "secret"])`) is neither.
    historyKey: (f) =>
      new RegExp(
        `snapshot_value\\([^,]+,\\s*"${esc(f)}"\\)|\\[[^\\]]*"field"\\s*=>\\s*"${esc(f)}"[^\\]]*\\]|Enum\\.flat_map\\(\\[[^\\]]*"${esc(f)}"[^\\]]*\\]`,
      ),
  },
};

function tsMask(): MaskLocator {
  return {
    // The aggregate's serializer module (`employee.wire.ts`).
    masked: (agg) => new RegExp(`^export function ${esc(lowerFirst(agg))}Wire\\(`, "m"),
    // The unmasked serializer, which only the audit trail takes.
    rawUse: (agg) => new RegExp(`\\b${esc(lowerFirst(agg))}Snapshot\\(`),
    // The audit writer's named `before:`/`after:` snapshots, the handler's
    // `auditBefore` capture of them, or the positional
    // `auditSnapshots(type, before, after)` that builds them.
    snapshot:
      /\b(?:before|after)\b\s*[:=]|\b(?:__)?audit(?:Before|After)\d*\s*=|\bauditSnapshots\(/,
    historyKey: (f) => new RegExp(`auditSnapshotValue\\([^,]+,\\s*"${esc(f)}"\\)`),
  };
}

function csMask(): MaskLocator {
  return {
    // Every inline `new <Agg>Response(` that is NOT an audit snapshot
    // (`SerializeToNode(new …)`) is a read's wire construction.
    masked: (agg) => new RegExp(`(?<!SerializeToNode\\()\\bnew\\s+${esc(agg)}Response\\(`),
    maskedIsStatement: true,
    rawUse: (agg) => new RegExp(`SerializeToNode\\(\\s*new\\s+${esc(agg)}Response\\(`),
    snapshot: /\b(?:__before|__after|Before|After)\s*=/,
    historyKey: (f) => new RegExp(`AuditSnapshot\\.Value\\([^,]+,\\s*"${esc(pascal(f))}"\\)`),
  };
}

export interface MaskSweep {
  /** Masked-serializer sites found (M1's population). */
  readonly masked: number;
  /** Raw-serializer uses found (M2's population). */
  readonly rawUses: number;
  /** Audit-history masked-key sites found (M3's population). */
  readonly historyKeys: number;
  readonly findings: string[];
}

const count = (text: string, needle: string): number => text.split(needle).length - 1;

export function maskSweep(
  variant: VariantId,
  files: ReadonlyMap<string, string>,
  facts: readonly MaskFact[],
  /** Every aggregate of the model: a file named for a LONGER aggregate name
   *  (`categoryShare.schemas.ts` beside `Category`) belongs to that one. */
  aggregates: readonly string[] = [],
): MaskSweep {
  const loc = LOCATORS[variant];
  const m = MASK_LOCATORS[variant];
  let masked = 0;
  let rawUses = 0;
  let historyKeys = 0;
  const findings: string[] = [];
  for (const [file, text] of files) {
    if (!loc.files(file)) continue;
    const short = file.split("/").slice(-2).join("/");
    const scopes = scopesOf(text, loc.openers);
    for (const fact of facts) {
      // Only files that are about this aggregate (its repository / routes /
      // handlers / controller / response record).
      // The file NAME, not its folder: a unit folder (`notes-api/`) names an
      // api or a context, not the aggregate its files are about.
      const base = norm(file.split("/").pop() ?? file);
      const names = (a: string) => [norm(a), norm(plural(a))];
      // A scaffolded unit file (`<api>/routes.ts`, `<context>/dispatch.ts`)
      // serves several aggregates: it is about the one whose repository it
      // reads through (`employees.getById(…)`).
      const viaRepository =
        /^(?:routes|dispatch)ts$/.test(base) &&
        new RegExp(`\\b${esc(lowerFirst(plural(fact.aggregate)))}\\.`).test(text);
      const owns = names(fact.aggregate).some((n) => base.includes(n)) || viaRepository;
      const longer = aggregates.some(
        (a) =>
          a !== fact.aggregate &&
          norm(a).startsWith(norm(fact.aggregate)) &&
          names(a).some((n) => base.includes(n)),
      );
      if (!owns || longer) continue;
      // M1 — every masked serializer carries every masked field's predicate.
      const maskedSpans: [number, number][] = [];
      for (const hit of text.matchAll(new RegExp(m.masked(fact.aggregate).source, "gm"))) {
        const at = hit.index ?? 0;
        const end = m.maskedIsStatement
          ? text.indexOf(";", at) + 1 || text.length
          : scopeAt(scopes, at + 1).end;
        const window = text.slice(at, end);
        maskedSpans.push([at, end]);
        // A serializer nothing calls masks no answer.
        if (!isNodeVariant(variant) || reachedAt(files, file, lineOf(text, at))) masked++;
        // Every masked field the window must redact: the root's, plus each
        // contained part's where the backend inlines the part's redaction.
        const rules = [fact.markers, ...(m.partRecord ? [] : fact.parts.map((p) => p.markers))];
        for (const [marker, expected] of markerCounts(rules)) {
          if (count(window, `"${marker}"`) < expected) {
            findings.push(
              `M1 ${variant} ${fact.aggregate}: masked serializer at ${short}:${lineOf(text, at)} carries "${marker}" ${count(window, `"${marker}"`)}× for ${expected} masked field(s)`,
            );
          }
        }
        // Node writes a masked field as `name: <its rule> ? … : null`, so each is
        // read under its own rule: the counts alone let two rules change places.
        // An audited read takes the fields from `<agg>Shown`, in the same file.
        const shownAt = text.indexOf(`export function ${lowerFirst(fact.aggregate)}Shown(`);
        const written =
          shownAt >= 0 && window.includes(`${lowerFirst(fact.aggregate)}Shown(`)
            ? text.slice(shownAt, scopeAt(scopes, shownAt + 1).end)
            : window;
        for (const [field, markers] of isNodeVariant(variant) ? rules.flatMap((r) => [...r]) : []) {
          const values = [
            ...written.matchAll(new RegExp(`\\b${esc(field)}: (.*?) : null\\b`, "gs")),
          ].map((v) => v[1]!);
          if (!values.some((v) => markers.every((mk) => v.includes(`"${mk}"`)))) {
            findings.push(
              `M1 ${variant} ${fact.aggregate}.${field}: masked serializer at ${short}:${lineOf(text, at)} does not write it under its own rule`,
            );
          }
        }
        // A part with its own redacting mapper must be the one the root's
        // redacting mapper projects through.
        for (const p of m.partRecord ? fact.parts : []) {
          if (!m.partRecord!(p.name).test(window)) {
            findings.push(
              `M1 ${variant} ${fact.aggregate}: masked serializer at ${short}:${lineOf(text, at)} projects part ${p.name} unmasked`,
            );
          }
        }
      }
      // M1 (part records) — each part's own redacting mapper carries every
      // masked field's predicate.
      for (const p of m.partMapper ? fact.parts : []) {
        for (const hit of text.matchAll(new RegExp(m.partMapper!(p.name).source, "gm"))) {
          const at = hit.index ?? 0;
          const window = text.slice(at, scopeAt(scopes, at + 1).end);
          masked++;
          for (const [marker, expected] of markerCounts([p.markers])) {
            if (count(window, `"${marker}"`) < expected) {
              findings.push(
                `M1 ${variant} ${fact.aggregate}.${p.name}: masked part mapper at ${short}:${lineOf(text, at)} carries "${marker}" ${count(window, `"${marker}"`)}× for ${expected} masked field(s)`,
              );
            }
          }
        }
      }
      // M2 — every raw-serializer use is an audit snapshot.
      for (const hit of text.matchAll(new RegExp(m.rawUse(fact.aggregate).source, "g"))) {
        const at = hit.index ?? 0;
        const lineStart = text.lastIndexOf("\n", at) + 1;
        const lineEnd = text.indexOf("\n", at);
        const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
        // The raw serializer's own definition is not a use.
        if (
          /\b(?:def|defp|public|private|static)\b[^=]*\b(?:to_wire|serialize_unmasked|from)\s*\(/.test(
            line,
          ) &&
          !/=/.test(line.split("(")[0] ?? "")
        )
          continue;
        // node: the snapshot function's declaration.
        if (/^export function \w+Snapshot\(/.test(line)) continue;
        rawUses++;
        // The masked serializer's own base projection (`d =
        // self.to_wire(root)`) is the one use that is
        // neither a snapshot nor an egress.
        if (maskedSpans.some(([a, b]) => at >= a && at < b)) continue;
        // java: the audit row's constructor takes the `after` snapshot as the
        // argument following the captured `before` one.
        const before = text.slice(text.lastIndexOf("\n", lineStart - 2) + 1, lineStart);
        if (/^\s*auditBefore\d*,\s*$/.test(before)) continue;
        const local = m.snapshotIsArgument && /\bvar\s+(\w+)\s*=/.exec(line)?.[1];
        const rest = text.slice(lineEnd, scopeAt(scopes, at).end).split("\n");
        const escapes =
          !!local &&
          rest.some(
            (l) => new RegExp(`\\b${local}\\b`).test(l) && !new RegExp(`^\\s*${local},$`).test(l),
          );
        if (!m.snapshot.test(line) || escapes) {
          findings.push(
            `M2 ${variant} ${fact.aggregate}: raw serializer used outside an audit snapshot at ${short}:${lineOf(text, at)}: ${line.trim().slice(0, 120)}`,
          );
        }
      }
      // M3 — every audit-history entry for a masked key is under the predicate.
      for (const field of fact.fields) {
        for (const hit of text.matchAll(new RegExp(m.historyKey(field).source, "g"))) {
          const at = hit.index ?? 0;
          historyKeys++;
          // The guard is the enclosing `if`: the few lines above the entry
          // (tight on purpose — a wider window reaches a SIBLING field's guard,
          // which on every backend sits ≥ 10 lines away).
          let from = at;
          for (let k = 0; k < 6 && from > 0; k++) from = text.lastIndexOf("\n", from - 1);
          const guard = text.slice(Math.max(0, from), at + hit[0].length);
          if (!fact.markers.get(field)!.every((mk) => guard.includes(`"${mk}"`))) {
            findings.push(
              `M3 ${variant} ${fact.aggregate}.${field}: audit-history entry at ${short}:${lineOf(text, at)} is not under the mask predicate`,
            );
          }
        }
      }
    }
  }
  return { masked, rawUses, historyKeys, findings };
}
