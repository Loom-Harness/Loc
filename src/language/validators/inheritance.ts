// Aggregate-inheritance checks (aggregate-inheritance.md, phase I1).
//
// Model-level because every rule here crosses an aggregate boundary:
// resolving an `extends` target, spotting a repository pointed at an
// abstract base, and the D-ES-TPH base/concrete interaction all need to
// see more than the aggregate under inspection.  I1 is declaration +
// validation only — backends emit nothing for abstract aggregates and the
// storage strategies (`sharedTable` TPH / `ownTable` TPC) carry no emission
// semantics yet (that is I2/I3).  These rules keep the surface honest in
// the meantime.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { CAPABILITIES_TAG } from "../../util/capability-tag.js";
import { TENANT_FIELD } from "../../util/tenant-names.js";
import { declaredLayoutOf, declaredShapeOf } from "../binding-layout.js";
import { isInferredContainment } from "../containment.js";
import type { Aggregate, IdType, Model } from "../generated/ast.js";
import {
  isAggregate,
  isContainment,
  isCreate,
  isDestroy,
  isIdType,
  isOperation,
  isPayloadDecl,
  isProperty,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

/** Default inheritance layout for a participant its binding gives no
 *  `inheritanceUsing:` entry: TPH (`sharedTable`) — the simplest DSL surface
 *  and most performant default (aggregate-inheritance.md §"Decision
 *  guidance"). */
const DEFAULT_LAYOUT = "sharedTable" as const;

/** Where a layout diagnostic about `agg` lands: the binding's
 *  `inheritanceUsing:` entry for it when that is written in this document, else
 *  the aggregate's name (the entry is missing, or sits in another file). */
function layoutSite(agg: Aggregate): { node: AstNode; property: "aggregate" | "name" } {
  const entry = declaredLayoutOf(agg).layoutEntry;
  if (entry && AstUtils.getDocument(entry) === AstUtils.getDocument(agg)) {
    return { node: entry, property: "aggregate" };
  }
  return { node: agg, property: "name" };
}

const appliesTenantOwned = (agg: Aggregate): boolean =>
  ((agg as { [CAPABILITIES_TAG]?: string[] })[CAPABILITIES_TAG] ?? []).includes("tenantOwned");

/** The aggregates `agg` extends, nearest first; a cycle (`loom.extends-cycle`) ends it. */
function basesOf(agg: Aggregate): Aggregate[] {
  const bases: Aggregate[] = [];
  for (let b = agg.superType?.ref; b && b !== agg && !bases.includes(b); b = b.superType?.ref)
    bases.push(b);
  return bases;
}

function inRequestRecord(node: IdType): boolean {
  const record = AstUtils.getContainerOfType(node, isPayloadDecl);
  return record?.kind === "query" || record?.kind === "command";
}

/** The layout `agg` is stored by: its own, else its root's, else the default.  A layout
 *  written on the root reaches every base and concrete below it (`effectiveLayout`,
 *  `src/ir/util/inheritance.ts`). */
function storedLayoutOf(agg: Aggregate): string {
  const root = basesOf(agg).at(-1) ?? agg;
  return (
    declaredLayoutOf(agg).inheritanceUsing ??
    declaredLayoutOf(root).inheritanceUsing ??
    DEFAULT_LAYOUT
  );
}

/** The concrete aggregates below `base`, at any depth.  A subtype is declared in its
 *  base's context (`loom.extends-cross-context`), which may be in another file than a
 *  reference to it. */
function concretesBelow(base: Aggregate): Aggregate[] {
  return base.$container.members.filter(
    (a): a is Aggregate => isAggregate(a) && !a.isAbstract && basesOf(a).includes(base),
  );
}

export function checkInheritance(model: Model, accept: ValidationAcceptor): void {
  const aggregates: Aggregate[] = [];
  const idTypes: IdType[] = [];
  for (const node of modelContents(model)) {
    if (isAggregate(node)) aggregates.push(node);
    // A request names the row it means and stores nothing: `query GetCrewById { id: Crew id }`
    // reads through the base.
    else if (isIdType(node) && !inRequestRecord(node)) idTypes.push(node);
  }

  for (const agg of aggregates) {
    const base = agg.superType?.ref;

    // Rule 1 — `extends` may only target an `abstract` aggregate, and never
    // the aggregate itself.  (An unresolved `superType` is the linker's
    // error, not ours — `base` is undefined and we stay quiet.)
    if (agg.superType && base) {
      if (base === agg) {
        accept("error", diagMessage("loom.extends-self", { name: agg.name }), {
          node: agg,
          property: "superType",
          code: "loom.extends-self",
        });
      } else if (!base.isAbstract) {
        accept(
          "error",
          diagMessage("loom.extends-non-abstract", { name: agg.name, baseName: base.name }),
          { node: agg, property: "superType", code: "loom.extends-non-abstract" },
        );
      } else if (base.$container !== agg.$container) {
        accept(
          "error",
          diagMessage("loom.extends-cross-context", { name: agg.name, base: base.name }),
          { node: agg, property: "superType", code: "loom.extends-cross-context" },
        );
      }
    }

    // A subtype of tenant data inherits its base's `tenant`; one of its own would
    // stand in for it.  A subtype that applies `tenantOwned` itself is the
    // expander's (`loom.tenant-field-collision` there).
    const own = agg.members.find((m) => "name" in m && m.name === TENANT_FIELD);
    if (own && !appliesTenantOwned(agg) && basesOf(agg).some(appliesTenantOwned)) {
      accept("error", diagMessage("loom.tenant-field-collision", { name: agg.name }), {
        node: own,
        code: "loom.tenant-field-collision",
      });
    }

    // Rule 3 — abstract aggregates declare no lifecycle actions in v1.
    // Bases are never instantiated (no `create`), never terminated
    // (no `destroy`), and polymorphic dispatch is explicitly deferred
    // (no `operation` on the base — declare it per concrete instead).
    if (agg.isAbstract) {
      for (const m of agg.members) {
        if (isCreate(m) || isDestroy(m) || isOperation(m)) {
          const kw = isCreate(m) ? "create" : isDestroy(m) ? "destroy" : "operation";
          accept("error", diagMessage("loom.abstract-aggregate-behavior", { name: agg.name, kw }), {
            node: m,
            code: "loom.abstract-aggregate-behavior",
          });
        }
      }
    }

    // Rule 3b — an abstract base holds no parts either, with or without the
    // word `contains`.  Same v1
    // reasoning as Rule 3, one step further: a containment needs an owner that
    // can be READ and WRITTEN, and an abstract base has neither.  It owns no
    // repository and concretes do not
    // inherit its parts, so the part's child table would have no reader and no
    // writer — the tree is unreachable in both directions.
    //
    // This was a `persistence: mikroorm`-only reject
    // (`loom.mikroorm-unsupported`) until the shape was generated on every
    // other target and the output READ.  The premise held everywhere; only the
    // failure mode differed, and every one of them is worse than a diagnostic:
    //
    //   drizzle / efcore / python — silently DROPPED.  No column, no table, no
    //     domain field; only a dead `<Part>Id` type survives.  The shared
    //     `wireShape` still declares `addresses` REQUIRED on the base, so
    //     the reference OpenAPI document promises a field nothing can serve.
    //   java — same drop, plus a `toString()` that prints the literal
    //     `"addresses: [Address[]]"` for a field the class does not have.
    //   dapper — creates a real `addresses` child table with a FK to the base
    //     row, and emits NO reader and NO writer for it: a dead table.
    //   elixir — the worst.  It emits the full `Address` Ecto schema, a
    //     `has_many :addresses` on the base, an `AddressResponse` OpenAPI
    //     schema, and a polymorphic `PartyController` whose `serialize/1` calls
    //     `Enum.map(record.addresses || [], …)` — while the migration never
    //     creates the `addresses` table and the repository never preloads.
    //     `%Ecto.Association.NotLoaded{}` is truthy, so `||` does not save it:
    //     `GET /api/partys` raises `Protocol.UndefinedError` → 500.
    //
    // So the reject is target-NEUTRAL and belongs here, at the AST layer, where
    // it is one rule instead of six divergent silences.  Put the `contains` on
    // the CONCRETE subtype instead — that shape is supported everywhere (its
    // child tables FK the shared TPH row or the concrete's own TPC table), and
    // is what `dapper-tph-parts.ddd` / `mikroorm-inheritance-parts.ddd` cover.
    if (agg.isAbstract) {
      for (const m of agg.members) {
        if (isContainment(m) || (isProperty(m) && isInferredContainment(m))) {
          accept(
            "error",
            diagMessage("loom.abstract-aggregate-contains", { name: agg.name, member: m.name }),
            { node: m, property: "name", code: "loom.abstract-aggregate-contains" },
          );
        }
      }
    }

    // Rule 4 — D-ES-TPH / D-EMBEDDED-TPH: a concrete whose truth is stored
    // NON-relationally cannot share its base's table, so it cannot live under a
    // `sharedTable` (TPH) base.  The validator raises an error rather than
    // silently coercing, so the author writes the forced
    // `inheritanceUsing: { <Agg>: ownTable }` entry on the binding explicitly.
    //
    // Two shapes force it, for the same reason in two strengths (a third, an
    // event-sourced concrete, is stored as a stream with no row to share, so
    // its `ownTable` is derived and never written — `layoutOfAggregate`):
    //   `shape: document`       — the whole aggregate is one opaque jsonb blob
    //                             `(id, data, version)`; a shared table's
    //                             per-concrete columns have nowhere to live.
    //   `shape: embedded`       — the root columns COULD share, but the jsonb
    //                             containment columns are per-concrete, and no
    //                             backend that implements `embedded` puts them
    //                             on the TPH owner's table (D-EMBEDDED-TPH).
    if (base?.isAbstract) {
      const baseLayout = storedLayoutOf(base);
      const shape = declaredShapeOf(agg);
      const forcesOwn = shape === "document" || shape === "embedded";
      if (
        baseLayout === "sharedTable" &&
        forcesOwn &&
        declaredLayoutOf(agg).inheritanceUsing !== "ownTable"
      ) {
        const why = `shape: ${shape}`;
        const site = layoutSite(agg);
        accept(
          "error",
          diagMessage("loom.es-tph-forced-own-table", { name: agg.name, why, baseName: base.name }),
          { node: site.node, property: site.property, code: "loom.es-tph-forced-own-table" },
        );
      }
    }

    // Rule 4b — a *voluntary* `ownTable` override of a `sharedTable` (TPH)
    // base (the per-concrete-override "mixed strategy", aggregate-inheritance.md
    // Pattern 3) is not supported in v1.  Such a concrete generates a working
    // standalone table today, but it sits OUTSIDE the shared table the base
    // reader scans, so `find all <Base>` and polymorphic `<Base> id` can't see
    // it (a UNION-ALL read over mixed strategies is deferred — the proposal
    // marks per-concrete override as an open question).  Rather than ship a
    // half-supported hierarchy that silently drops the override concrete from
    // every polymorphic query, reject the override until full mixed-strategy
    // emission lands.  The event-sourced / document case (Rule 4 `forcesOwn`)
    // is the one sanctioned `ownTable`-under-`sharedTable`: it's a forced
    // opt-out, not a free choice, and an ES/document/embedded concrete is never
    // a polymorphic read target — so it stays allowed.
    if (base?.isAbstract) {
      const baseLayout = storedLayoutOf(base);
      const shape = declaredShapeOf(agg);
      const forcesOwn =
        agg.persistedAs === "eventLog" || shape === "document" || shape === "embedded";
      if (
        baseLayout === "sharedTable" &&
        declaredLayoutOf(agg).inheritanceUsing === "ownTable" &&
        !forcesOwn
      ) {
        const site = layoutSite(agg);
        accept(
          "error",
          diagMessage("loom.tph-own-override-unsupported", { name: agg.name, baseName: base.name }),
          { node: site.node, property: site.property, code: "loom.tph-own-override-unsupported" },
        );
      }
    }
    // Rule 4c — the reverse: the one shared table is the ROOT's, and a root stored
    // `ownTable` has none, so a participant below it has no table to share.
    const root = basesOf(agg).at(-1);
    if (
      root &&
      declaredLayoutOf(agg).inheritanceUsing === "sharedTable" &&
      storedLayoutOf(root) === "ownTable"
    ) {
      const site = layoutSite(agg);
      accept(
        "error",
        diagMessage("loom.inheritance-shared-below-own", { name: agg.name, rootName: root.name }),
        { node: site.node, property: site.property, code: "loom.inheritance-shared-below-own" },
      );
    }
    // (A `contains` part on a TPH concrete is NOT gated: the part emits its
    // own table FK'd to the shared base table (Pattern 4, TPT-via-`contains`),
    // since a TPH concrete's id is the shared-table row id.  See
    // emit/schema.ts + migrations-builder.ts `tableForPart`.)
  }

  // Rule 1b — `extends` CYCLES (full-review remediation §B7).  Rule 1 catches
  // only direct self-extension (`A extends A`).  A mutual or longer cycle
  // (`A extends B extends A`) validates clean today and silently truncates
  // inheritance — the enrichment merge (`enrichments.ts`) walks the chain with
  // a visited-set and simply stops when it loops back, so the fields beyond the
  // cycle are never merged and no diagnostic is raised.  Detect the cycle here
  // and report it once, naming every aggregate in the loop.
  const reportedCycles = new Set<string>();
  for (const start of aggregates) {
    const path: Aggregate[] = [];
    const onPath = new Set<Aggregate>();
    let cur: Aggregate | undefined = start;
    while (cur) {
      if (onPath.has(cur)) {
        // Re-entered a node already on the path → the tail from `cur` onward
        // is the cycle.  A length-1 cycle is self-extension (Rule 1's
        // `loom.extends-self`); leave that to Rule 1 and only report cycles of
        // two or more distinct aggregates here.
        const cycle = path.slice(path.indexOf(cur));
        if (cycle.length >= 2) {
          const key = cycle
            .map((a) => a.name)
            .sort()
            .join(" ");
          if (!reportedCycles.has(key)) {
            reportedCycles.add(key);
            const names = cycle.map((a) => a.name);
            accept(
              "error",
              diagMessage("loom.extends-cycle", {
                names: names[0],
                names2: [...names, names[0]].join(" → "),
              }),
              { node: cycle[0], property: "superType", code: "loom.extends-cycle" },
            );
          }
        }
        break;
      }
      onPath.add(cur);
      path.push(cur);
      cur = cur.superType?.ref;
    }
  }

  // Rule 6 — a polymorphic `Base id` reference to an abstract base.  Whether
  // the FK target is unambiguous depends on the *effective* layout of every
  // concrete in the hierarchy (a concrete's own `inheritanceUsing` entry overrides
  // the base's — the per-concrete-override pattern, aggregate-inheritance.md):
  //
  //   - `ownTable` (TPC) base → no single table to key against; the FK target
  //     is ambiguous across the per-concrete tables.  Rejected outright
  //     (`loom.polymorphic-id-ref-unsupported`).
  //   - a base with no concrete below it → no row it could name.  Rejected
  //     (`loom.polymorphic-id-ref-no-subtype`).
  //   - `sharedTable` (TPH) base whose concretes are *all* shared → one table,
  //     unambiguous FK; allowed (resolved by the Hono base reader).
  //   - `sharedTable` base with an `ownTable`-override concrete (mixed
  //     strategy) → the overridden concrete lives in its own table, outside
  //     the shared one the base reader scans, so a `Base id` would silently
  //     miss it.  Rejected (`loom.polymorphic-id-ref-mixed-strategy`), naming
  //     the offending sibling so the fix is obvious.
  //
  // (A bare `Base` type ref is already steered to `Base id` by
  // `loom.bare-aggregate-in-type`; this catches the `id` form.)
  for (const idType of idTypes) {
    const base = idType.target?.ref;
    if (!isAggregate(base) || !base.isAbstract) continue;
    const baseLayout = storedLayoutOf(base);
    if (baseLayout === "ownTable") {
      accept("error", diagMessage("loom.polymorphic-id-ref-unsupported", { name: base.name }), {
        node: idType,
        property: "target",
        code: "loom.polymorphic-id-ref-unsupported",
      });
      continue;
    }
    const concretes = concretesBelow(base);
    // No row is of this type: a base in the middle shares its root's table, so the
    // foreign key alone would admit a row of any other branch.
    if (concretes.length === 0) {
      accept("error", diagMessage("loom.polymorphic-id-ref-no-subtype", { name: base.name }), {
        node: idType,
        property: "target",
        code: "loom.polymorphic-id-ref-no-subtype",
      });
      continue;
    }
    // sharedTable base: reject if any concrete below it is stored elsewhere.
    const ownSiblings = concretes.filter((a) => storedLayoutOf(a) === "ownTable");
    if (ownSiblings.length > 0) {
      const names = ownSiblings.map((a) => `'${a.name}'`).join(", ");
      accept(
        "error",
        diagMessage("loom.polymorphic-id-ref-mixed-strategy", { name: base.name, names }),
        { node: idType, property: "target", code: "loom.polymorphic-id-ref-mixed-strategy" },
      );
    }
  }
}
