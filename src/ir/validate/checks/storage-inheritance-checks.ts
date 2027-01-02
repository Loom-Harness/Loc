// -------------------------------------------------------------------------
// Inheritance storage (TPC/TPH), event-sourced storage, provenanced
// storage, `mask unless` read-redaction support + laundering-through-`emit`
// detection, and audited-operation support.  Split out of system-checks.ts
// by packet 2.6 (wave-2) — mechanical move, no logic change.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { descriptorFor } from "../../../platform/metadata.js";
import { conjunctsOf, exprKey } from "../../enrich/mask-flow.js";
import { carriesFieldMask, partDerivedNestedMaskReads } from "../../enrich/mask-members.js";
import type {
  BoundedContextIR,
  EnrichedLoomModel,
  FieldIR,
  SystemIR,
} from "../../types/loom-ir.js";
import { ancestorsOf } from "../../util/inheritance.js";
import { fieldMask } from "../../util/mask-of.js";
import { layoutOrigin } from "../../util/resolve-resource.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { firstNonGateRef, GATE_ALLOWED_REFS } from "./query-checks.js";

// Aggregate-inheritance storage gate (aggregate-inheritance.md, I2/I3).
//
// `ownTable` (TPC) emission is wired on every backend: the abstract base is
// dropped from the generation view (system/index.ts `collectContextsFor`) and
// each concrete emits as a standalone table carrying the merged base + own
// fields (the `wireShape` merge in enrichContext).
//
// `sharedTable` (TPH) is implemented on every backend: Hono/Drizzle
// (hand-rolled shared table + `kind` discriminator, per-concrete columns
// nullable, repos filter/stamp `kind`), .NET/EF Core (native
// `HasDiscriminator`), Phoenix (plain Ecto shared table + a `kind`
// discriminator column), Python (SQLAlchemy) and Java (Hibernate). So a TPH
// hierarchy is allowed iff some backend deployable hosts its context;
// otherwise it's an error (not a warning) — there is no emission target.
// `sharedTable` is the omitted-modifier
// default, so an inheritance hierarchy whose binding has no `inheritanceUsing:` entry is TPH
// too. Polymorphic `Party id` refs and `find all Party` remain deferred (the
// language validator rejects the former); document / TPT shapes are later.

const DEFAULT_INHERITANCE_LAYOUT = "sharedTable" as const;

/** Map each context name to the set of backend (needsDb) platforms that host
 *  it.  An empty / absent set means no backend emits the context at all. */

export function backendPlatformsHostingEachContext(
  loom: EnrichedLoomModel,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const sys of loom.systems) {
    for (const d of sys.deployables) {
      if (!descriptorFor(d.platform).needsDb) continue;
      for (const cn of d.contextNames) {
        const set = out.get(cn) ?? new Set<string>();
        set.add(d.platform);
        out.set(cn, set);
      }
    }
  }
  return out;
}

/** What a base's field declares to protect it that `own`, the field of a subtype
 *  that stands in its place, leaves out, as the author writes it. */
function droppedProtection(base: FieldIR, own: FieldIR): string | undefined {
  // `secret` is served to nobody and written by no update.
  if (own.access === "secret") return undefined;
  // `internal` keeps a client from writing the field, as `protected` and `stamped` do,
  // and from reading it.
  const stricter =
    own.access === "internal" && (base.access === "protected" || base.access === "stamped");
  if (
    base.access !== undefined &&
    base.access !== "editable" &&
    own.access !== base.access &&
    !stricter
  )
    return base.access;
  const asked = (f: FieldIR): string[] => {
    const mask = fieldMask(f);
    return mask ? conjunctsOf(mask).map(exprKey) : [];
  };
  const held = asked(own);
  if (own.access !== "internal" && asked(base).some((c) => !held.includes(c))) return "mask unless";
  const tag = base.sensitivity?.find((t) => !own.sensitivity?.includes(t));
  return tag && `sensitive(${tag})`;
}

/** `loom.inherited-field-unprotected`: a field a subtype declares again stands in
 *  the place of its base's, so what the base says about who may see or write it
 *  has to be said again.  A subtype may ask for more, never for less. */
export function validateRedeclaredFields(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const agg of ctx.aggregates)
    for (const own of agg.fields) {
      for (const base of ancestorsOf(agg, ctx.aggregates).reverse()) {
        const field = base.fields.find((f) => f.name === own.name);
        const dropped = field && droppedProtection(field, own);
        if (!dropped) continue;
        diags.push({
          severity: "error",
          code: "loom.inherited-field-unprotected",
          message: diagMessage("loom.inherited-field-unprotected", {
            name: agg.name,
            field: own.name,
            base: base.name,
            dropped,
          }),
          source: `${ctx.name}/${agg.name}.${own.name}`,
          origin: own.origin ?? agg.origin,
        });
        break;
      }
    }
}

export function validateInheritanceStorage(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  backendPlatforms: Set<string>,
  sys?: SystemIR,
): void {
  // TPH storage emission ships on every backend, so the hierarchy is
  // emittable as soon as any backend deployable hosts the context.
  if (backendPlatforms.size > 0) return;
  const byName = new Map(ctx.aggregates.map((a) => [a.name, a] as const));
  for (const agg of ctx.aggregates) {
    if (!agg.isAbstract && !agg.extendsAggregate) continue;
    // A concrete's layout defaults to its base's (resolved within the
    // context); a per-concrete `inheritanceUsing:` entry on the binding wins.
    // The abstract base uses its own declared layout. Either way an omitted
    // entry means `sharedTable` (TPH), the documented default.
    const base = agg.extendsAggregate ? byName.get(agg.extendsAggregate) : undefined;
    const effective = agg.inheritanceUsing ?? base?.inheritanceUsing ?? DEFAULT_INHERITANCE_LAYOUT;
    if (effective !== "sharedTable") continue;
    const role = agg.isAbstract ? "abstract base" : `extends ${agg.extendsAggregate}`;
    const how = agg.inheritanceUsing
      ? "its binding's inheritanceUsing: sharedTable"
      : "the default (sharedTable)";
    diags.push({
      severity: "error",
      code: "loom.tph-backend-unsupported",
      message: diagMessage("loom.tph-backend-unsupported", {
        name: agg.name,
        role,
        how,
      }),
      source: `${ctx.name}/${agg.name}`,
      origin: sys ? layoutOrigin(agg, ctx, sys, "inheritanceUsing", agg.origin) : agg.origin,
    });
  }
}

// Event-sourced storage emission (`persistedAs: eventLog`, appliers A2) is
// implemented on every backend: the `<agg>_events` stream table + fold-on-load
// repository (Phoenix via the per-aggregate stream data layer,
// D-VANILLA-ES-HOME). So an event-sourced aggregate is an error only when no
// backend deployable hosts its context — there is no emission target for the
// event log.  Mirrors the TPH storage gate.

export function validateEventSourcedStorage(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  backendPlatforms: Set<string>,
): void {
  if (backendPlatforms.size > 0) return;
  for (const agg of ctx.aggregates) {
    if (agg.persistedAs !== "eventLog") continue;
    diags.push({
      severity: "error",
      code: "loom.event-sourcing-backend-unsupported",
      message: diagMessage("loom.event-sourcing-backend-unsupported", { name: agg.name }),
      source: `${ctx.name}/${agg.name}`,
      origin: agg.origin,
    });
  }
}

// Provenanced storage (`provenanced` fields) is emitted by every backend — the
// lineage SDK + co-located `<field>_provenance` column + the
// `provenance_records` flush.  A context no backend deployable hosts has no
// such runtime, so a `provenanced` field there would silently behave like a
// plain field, dropping the audit trail it promises — an error, not a silent
// no-op.  Mirrors the event-sourcing storage gate.

export function validateProvenancedStorage(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  backendPlatforms: Set<string>,
): void {
  if (backendPlatforms.size > 0) return;
  for (const agg of ctx.aggregates) {
    const provFields = agg.fields.filter((f) => f.provenanced);
    if (provFields.length === 0) continue;
    const names = provFields.map((f) => f.name).join(", ");
    diags.push({
      severity: "error",
      code: "loom.provenanced-backend-unsupported",
      message: diagMessage("loom.provenanced-backend-unsupported", {
        name: agg.name,
        names,
      }),
      source: `${ctx.name}/${agg.name}`,
      origin: agg.origin,
    });
  }
}

// `mask unless <expr>` read mask (authorization.md §5) — the aggregate-field
// baseline that redacts a field on the wire unless a `currentUser`-only
// predicate holds.  Two gates:
//   - loom.field-mask-not-current-user — the predicate references something
//     other than `currentUser` (+ constants): the mask is evaluated at DTO
//     projection as a param-free CALLER predicate, so a row/param reference is
//     illegal (mirrors the find gate's currentUser-only rule).
//   - loom.field-mask-unsupported — no backend deployable hosts the context, so
//     no DTO projection emits the redaction.  A parsed-but-unredacted mask is a
//     SECURITY footgun (the sensitive value ships in the clear), so it fails
//     fast rather than silently no-op'ing.  Every backend emits the redaction:
//     `node` redacts in the aggregate's serializer, which every answer goes
//     through; `dotnet` redacts
//     each masked field's DTO-projection arg via the ambient principal; `python`
//     routes response boundaries through `to_wire_masked` (reads the ambient
//     `current_user()` and redacts fail-closed); `java` adds a `<Agg>Response
//     .fromMasked` mapper (static `CurrentUserAccessor.currentOrNull()` guard) the
//     read services + explicit handlers project through (audit keeps `from`);
//     `elixir` (vanilla Phoenix) makes `serialize/1` redact (reading the principal
//     from the process dictionary the Auth plug stashes), moving the raw map to
//     `serialize_unmasked/1` for audit snapshots.

export function validateFieldMask(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  backendPlatforms: Set<string>,
): void {
  const anyBackend = backendPlatforms.size > 0;
  for (const agg of ctx.aggregates) {
    if (!carriesFieldMask(agg)) continue;
    // A contained part's mask is the same caller predicate, evaluated by the
    // same projection, so it obeys the same rule.
    const owners = [
      { name: agg.name, fields: agg.fields },
      ...agg.parts.map((p) => ({ name: p.name, fields: p.fields })),
    ];
    const masked = owners.flatMap((o) =>
      o.fields.flatMap((f) => {
        const mask = fieldMask(f);
        return mask ? [{ owner: o.name, f, mask }] : [];
      }),
    );
    for (const { owner, f, mask } of masked) {
      const offending = firstNonGateRef(mask, GATE_ALLOWED_REFS);
      if (offending !== null) {
        diags.push({
          severity: "error",
          code: "loom.field-mask-not-current-user",
          message: diagMessage("loom.field-mask-not-current-user", {
            name: owner,
            fName: f.name,
            offending,
          }),
          source: `${ctx.name}/${owner}.${f.name}`,
          origin: f.origin,
        });
      }
    }
    // A part `derived` reading ANOTHER part's masked member: the part's own
    // projection knows only its own masks, so the value would ship in the
    // clear.  Refused until the part projection can carry a nested predicate.
    for (const hit of partDerivedNestedMaskReads(agg)) {
      diags.push({
        severity: "error",
        code: "loom.field-mask-on-part",
        message: diagMessage("loom.field-mask-on-part", {
          part: hit.part,
          derived: hit.derived,
          field: hit.via,
        }),
        source: `${ctx.name}/${agg.name}.${hit.part}.${hit.derived}`,
        origin: agg.origin,
      });
    }
    if (anyBackend) continue;
    const names = masked
      .map(({ owner, f }) => (owner === agg.name ? f.name : `${owner}.${f.name}`))
      .join(", ");
    diags.push({
      severity: "error",
      code: "loom.field-mask-unsupported",
      message: diagMessage("loom.field-mask-unsupported", { name: agg.name, names }),
      source: `${ctx.name}/${agg.name}`,
      origin: agg.origin,
    });
  }
}
