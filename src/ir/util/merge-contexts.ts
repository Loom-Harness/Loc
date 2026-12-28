// ---------------------------------------------------------------------------
// mergeContexts — union several enriched bounded contexts into one synthetic
// context.  A multi-context backend deployable (hono / dotnet / python) emits
// its shared domain + schema/DbContext once from this merged view rather than
// per hosted context.
//
// Ambient root-level enums / value objects are folded into EVERY context by
// enrichment, so a plain union would emit them once per hosted context
// (duplicate `export const currencyEnum = …` / duplicate C# enum decls, which
// the bundlers reject).  They are deduped by name; every other member is a
// plain union.
//
// The three orchestrators built this inline, verbatim apart from two fields:
//   - `name`   — dotnet uses the project namespace; hono / python use the
//                first context's name.  Callers that need a different name
//                spread over the result (`{ ...mergeContexts(cs), name: ns }`).
//   - `eventSubscriptions` — hono RE-DERIVES these over the merged channel /
//                workflow / projection union (so a reactor in one hosted
//                context can route off a channel declared in another); dotnet
//                / python take the plain union.  Hono spreads its derived set
//                over the result.  The default here is the plain union.
// Keeping both divergences at the call site keeps this helper a pure union and
// the per-backend intent visible where it matters.
// ---------------------------------------------------------------------------

import { dedupeByName } from "../../util/dedupe.js";
import type {
  EnrichedBoundedContextIR,
  EnrichedValueObjectIR,
  EnumIR,
  EventIR,
} from "../types/loom-ir.js";

/** A synthetic context standing for several.  The mark lets a fact that holds
 *  of a declaring context alone refuse the merge. */
export type MergedContextIR = EnrichedBoundedContextIR & {
  /** The contexts it stands for. */
  readonly mergedFrom: readonly EnrichedBoundedContextIR[];
};

/** The contexts `ctx` stands for: itself, unless it is a merge. */
export const mergedFrom = (ctx: EnrichedBoundedContextIR): readonly EnrichedBoundedContextIR[] =>
  (ctx as Partial<MergedContextIR>).mergedFrom ?? [ctx];

/** The one of them that declares `item`. */
export function declarerIn(
  ctx: EnrichedBoundedContextIR,
  kind: "aggregates" | "projections" | "workflows",
  item: { readonly name: string },
): EnrichedBoundedContextIR {
  return mergedFrom(ctx).find((c) => c[kind].some((x) => x.name === item.name)) ?? ctx;
}

/** Union enriched bounded contexts into one synthetic merged context (ambient
 *  enums / VOs and built-in services deduped by name, every other member a
 *  plain union). */
export function mergeContexts(contexts: EnrichedBoundedContextIR[]): MergedContextIR {
  return {
    mergedFrom: contexts,
    name: contexts[0]?.name ?? "merged",
    enums: dedupeByName(contexts.flatMap((c) => c.enums)),
    valueObjects: dedupeByName(contexts.flatMap((c) => c.valueObjects)),
    events: contexts.flatMap((c) => c.events),
    payloads: contexts.flatMap((c) => c.payloads),
    aggregates: contexts.flatMap((c) => c.aggregates),
    repositories: contexts.flatMap((c) => c.repositories),
    workflows: contexts.flatMap((c) => c.workflows),
    ports: contexts.flatMap((c) => c.ports),
    criteria: contexts.flatMap((c) => c.criteria),
    // The built-in parse service is every parsing context's own copy.
    domainServices: dedupeByName(contexts.flatMap((c) => c.domainServices ?? [])),
    channels: contexts.flatMap((c) => c.channels),
    projections: contexts.flatMap((c) => c.projections ?? []),
    retrievals: contexts.flatMap((c) => c.retrievals),
    seeds: contexts.flatMap((c) => c.seeds),
    tests: contexts.flatMap((c) => c.tests ?? []),
    eventSubscriptions: contexts.flatMap((c) => c.eventSubscriptions),
    // Application-layer explicit handlers (unfoldable-api-derivation.md) — a
    // plain union, so a merged-context consumer (e.g. the .NET Program.cs extern
    // Scrutor scan) sees every hosted context's commandHandler / queryHandler.
    commandHandlers: contexts.flatMap((c) => c.commandHandlers),
    queryHandlers: contexts.flatMap((c) => c.queryHandlers),
    // The `policy { … }` rules — enrichment has already folded them into each
    // aggregate's filters and gates; carried as a plain union so a reader of
    // the merged view sees the same rules as the per-context IR.
    policyReadLevels: contexts.flatMap((c) => c.policyReadLevels),
    policyWriteLevels: contexts.flatMap((c) => c.policyWriteLevels),
    policyRowRules: contexts.flatMap((c) => c.policyRowRules),
    policyDenies: contexts.flatMap((c) => c.policyDenies),
    policyReadGates: contexts.flatMap((c) => c.policyReadGates),
    policyShareGates: contexts.flatMap((c) => c.policyShareGates),
    policyWriteGates: contexts.flatMap((c) => c.policyWriteGates),
    // The two error-status maps enrichment attaches.  They were MISSING from
    // this merge, and the consequence was silent: an emitter handed the merged
    // context read `undefined` for both, so `resolveErrorStatus(name, undefined)`
    // fell to the stdlib default and every `httpStatus <Error> -> <Code>`
    // override no-opped on that path — while the SAME override moved the
    // per-context emitters in the same generated app.  One backend disagreeing
    // with itself, which is worse than a cross-backend split and which no
    // cross-backend gate can see.
    //
    // `structuralErrorStatuses` is app-wide (folded once across every api), so
    // any context's copy is the same object — first defined wins.
    // `errorStatusOverrides` is per-SUBDOMAIN, and `mergeContexts` is only ever
    // called on contexts of one deployable; where a deployable spans subdomains
    // the maps are merged in declaration order, first-declared winning on a
    // conflicting name, mirroring how the app-wide fold resolves the same clash.
    // Guarded by test/ir/ir-merge-completeness.test.ts: every field of
    // BoundedContextIR must be carried here or named in that gate's
    // DELIBERATELY_DROPPED list with a reason.  A field added upstream and not
    // handled here reads `undefined` in every emitter fed a merged context,
    // with no type error, which is exactly how the two maps below went missing.
    structuralErrorStatuses: contexts.find((c) => c.structuralErrorStatuses !== undefined)
      ?.structuralErrorStatuses,
    errorStatusOverrides: mergeErrorStatusOverrides(contexts),
    // Explicit-route slots are a set: a deployable spanning subdomains serves
    // every member's apis, so it yields the union.  Undefined when no member has
    // any, like `errorStatusOverrides`.
    explicitRouteSlots: mergeExplicitRouteSlots(contexts),
    // A merged context mounts the derived surface when any member does (the
    // per-context emitters gate each route on its own context); unmounted only
    // when every member is.
    derivedSurface: mergeDerivedSurface(contexts),
    // The order is the deployable's: every member of one deployable's view carries it.
    readsBeforeWrites: contexts.some((c) => c.readsBeforeWrites) ? true : undefined,
    // Sibling-context value objects (the cross-context lookup pool).  The merge
    // already unions every member's OWN `valueObjects` above, so a VO that was a
    // "sibling" to one member but is declared by another member is now local and
    // must not appear twice — the pool carries only the ones still declared
    // OUTSIDE this deployable.  Undefined when nothing is left, so a
    // single-deployable-spans-everything model's merged context is unchanged.
    siblingValueObjects: mergeSiblingValueObjects(contexts),
    // The enum twin, with the same rule: an enum that was a "sibling" to one
    // member but is declared by another member is now local, so it must not
    // appear twice.
    siblingEnums: mergeSiblingEnums(contexts),
    siblingEvents: mergeSiblingEvents(contexts),
  };
}

/** The still-external half of the merged contexts' sibling pools: every
 *  `siblingValueObjects` entry whose name is not declared by one of the merged
 *  contexts, de-duplicated first-wins. */
function mergeSiblingValueObjects(
  contexts: EnrichedBoundedContextIR[],
): EnrichedValueObjectIR[] | undefined {
  const local = new Set(contexts.flatMap((c) => c.valueObjects).map((v) => v.name));
  const out: EnrichedValueObjectIR[] = [];
  const seen = new Set<string>();
  for (const c of contexts) {
    for (const v of c.siblingValueObjects ?? []) {
      if (local.has(v.name) || seen.has(v.name)) continue;
      seen.add(v.name);
      out.push(v);
    }
  }
  return out.length > 0 ? out : undefined;
}

/** The still-external half of the merged contexts' sibling ENUM pools — the
 *  twin of `mergeSiblingValueObjects`, same first-wins de-dup. */
function mergeSiblingEnums(contexts: EnrichedBoundedContextIR[]): EnumIR[] | undefined {
  const local = new Set(contexts.flatMap((c) => c.enums).map((e) => e.name));
  const out: EnumIR[] = [];
  const seen = new Set<string>();
  for (const c of contexts) {
    for (const e of c.siblingEnums ?? []) {
      if (local.has(e.name) || seen.has(e.name)) continue;
      seen.add(e.name);
      out.push(e);
    }
  }
  return out.length > 0 ? out : undefined;
}

/** Per-subdomain `httpStatus` overrides folded across the contexts of one
 *  deployable, FIRST-DECLARED winning on a conflicting name — the same tie-break
 *  the app-wide `structuralErrorStatuses` fold in `enrichments.ts` applies, so
 *  the two mechanisms can't disagree about which api won.
 *
 *  Written as a reverse loop rather than a `reduce` with a spread accumulator:
 *  the spread form is O(n²) and Biome rejects it (`noAccumulatingSpread`).
 *  Walking backwards and letting each earlier context overwrite gives
 *  first-declared-wins in one pass.
 *
 *  Returns `undefined` when no context declares any, so the field stays absent
 *  rather than becoming an empty object — `resolveErrorStatus` treats the two
 *  identically, but an absent field keeps the merged context byte-comparable
 *  with an unmerged one. */
function mergeExplicitRouteSlots(contexts: EnrichedBoundedContextIR[]): string[] | undefined {
  const slots = [...new Set(contexts.flatMap((c) => c.explicitRouteSlots ?? []))];
  return slots.length > 0 ? slots : undefined;
}

function mergeErrorStatusOverrides(
  contexts: EnrichedBoundedContextIR[],
): Record<string, number> | undefined {
  if (!contexts.some((c) => c.errorStatusOverrides !== undefined)) return undefined;
  const out: Record<string, number> = {};
  for (let i = contexts.length - 1; i >= 0; i--) {
    Object.assign(out, contexts[i]?.errorStatusOverrides ?? {});
  }
  return out;
}

function mergeDerivedSurface(
  contexts: readonly EnrichedBoundedContextIR[],
): EnrichedBoundedContextIR["derivedSurface"] {
  const mounted = contexts.flatMap((c) =>
    typeof c.derivedSurface === "object" ? [c.derivedSurface] : [],
  );
  if (mounted.length > 0) {
    // Every member's written starts stay mounted, not the first member's alone.
    const starts = mounted.flatMap((s) => s.writtenRoutes ?? []);
    return mounted.some((s) => s.writtenRoutes !== undefined)
      ? { ...mounted[0]!, writtenRoutes: [...new Set(starts)] }
      : mounted[0];
  }
  return contexts.length > 0 && contexts.every((c) => c.derivedSurface === "unmounted")
    ? "unmounted"
    : undefined;
}

/** The sibling events no merged context declares.  Same names stay apart
 *  (`eventsNamed`); one declaration pooled by several contexts is kept once. */
function mergeSiblingEvents(contexts: EnrichedBoundedContextIR[]): EventIR[] | undefined {
  const own = new Set(contexts.flatMap((c) => c.events.map((e) => e.name)));
  const pooled = new Set(contexts.flatMap((c) => c.siblingEvents ?? []));
  const out = [...pooled].filter((e) => !own.has(e.name));
  return out.length > 0 ? out : undefined;
}
