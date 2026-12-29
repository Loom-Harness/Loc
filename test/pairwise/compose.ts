// ---------------------------------------------------------------------------
// M-T9.29 — the pairwise-combination corpus: the COMPOSER.
//
// Turns an axis tuple into a complete, self-consistent `.ddd` source.  The
// output is real Loom source (it round-trips through `ddd parse`), just
// generated rather than hand-written — ~100 crossings is not a set of files
// anyone maintains, and the whole point of the matrix is that no human chose
// which crossings to write down.
//
// The composer's ONE job is to be honest: every system it emits must be a
// system a user could plausibly write.  When two axis values genuinely cannot
// coexist, the composer does NOT quietly drop one — it emits the combination
// and lets the pipeline answer, because "which impossible pairs does a
// `loom.*` validator reject, and which ones crash codegen instead" is exactly
// the question this corpus exists to ask.  The only adjustments it makes are
// the ones a user would also have to make for the source to mean anything:
//
//   - `policy { allow … }` is restricted to tenant-owned aggregates, so the
//     `policyAllow` axis value ALSO mixes in `tenantOwned` (and the tenancy
//     scaffolding it needs).  Without that the fixture would test the
//     validator's stance rule, not the authz×capability crossing.
//   - Under a `tenancy by` system a subject without `tenantOwned` is shared
//     data: it carries no marker.
//   - `softDelete` owns the destroy command, so `crud` drops to
//     `updateOnly: true` beside it (exactly as `corpus/scaffold-macros.ddd`
//     spells it).
//
// W3 adds two more, both of the same "a user would have to write this too"
// kind, and both MEASURED rather than guessed — the first run of the widened
// matrix spent a third of its crossings bouncing off two diagnostics instead
// of reaching an emitter:
//
//   - a `shape: document` / `shape: embedded` concrete of a `sharedTable` base
//     is FORCED to `ownTable`, and `loom.es-tph-forced-own-table` says so in as
//     many words (add `Thing: ownTable` to the binding's `inheritanceUsing:`).
//     So the binding declares it; an event-sourced concrete is `ownTable` by
//     derivation and needs no entry.  700 of 4200 crossings — one sixth of the whole
//     matrix — were re-proving that one validator, which is the same waste the
//     `auth: required` note below already calls out.  The BASE keeps saying
//     `sharedTable`, so `tph` and `tpc` stay genuinely different systems.
//   - an abstract base is `persistedAs: state` whatever the concrete is, so an
//     event-sourced subject under inheritance needs a `state` dataSource
//     ALONGSIDE its `eventLog` one, exactly as `loom.persistence-mode-
//     unsupported` demands.  Another 280 crossings.
//
// Neither adjustment hides a finding: both diagnostics are honest, named, and
// already covered by the crossing that reaches them from the OTHER side (the
// forced-layout rule still fires for anyone who writes it the naive way — it
// is a language rule, not an emitter gap).  What the adjustments buy is that
// those 980 crossings now reach codegen, which is where the axis was added to
// look.
//
// `__PLATFORM__` is substituted by the harness, matching the corpus
// convention in `test/fixtures/corpus/harness.ts`.
// ---------------------------------------------------------------------------

import { upperFirst } from "../../src/util/naming.js";
import { platformSource } from "../fixtures/corpus/backends.js";
import type {
  Authz,
  Capability,
  Inheritance,
  PairwiseCase,
  Persistence,
  Read,
  Shape,
  SourceCase,
} from "./axes.js";

const PLATFORM_TOKEN = "__PLATFORM__";

/** Does this crossing declare a `tenancy by … of Org` system? */
function needsTenancy(cap: Capability, authz: Authz): boolean {
  return cap === "tenantOwned" || authz === "policyAllow" || authz === "deny";
}

/** Does the subject aggregate carry `tenantOwned`?  `policyAllow` forces it —
 *  the `allow` read ladder is only defined over tenant-owned aggregates. */
function subjectIsTenantOwned(cap: Capability, authz: Authz): boolean {
  return cap === "tenantOwned" || authz === "policyAllow";
}

function needsUser(cap: Capability, authz: Authz): boolean {
  return authz !== "none" || needsTenancy(cap, authz);
}

/** The abstract base the subject `extends`, or `[]` when inheritance is off.
 *
 *  Deliberately MINIMAL and deliberately non-empty: one plain string property.
 *  Under `sharedTable` that property is a column on the table the subject also
 *  writes, so it is the thing a per-concrete stamp or a subtype-shaped UPDATE
 *  can clobber; under `ownTable` it is copied into the concrete's own table.
 *  A base with no members would make the two layouts emit the same DDL and the
 *  axis would be unable to fail.
 *
 *  The base carries NO capability, NO stance and NO repository — an abstract
 *  base cannot be instantiated and has none.  Everything the axes vary stays on
 *  the subject, so a failure is attributable to the crossing rather than to a
 *  second aggregate the composer invented. */
function baseAggregate(inh: Inheritance): string[] {
  if (inh === "none") return [];
  return ["      abstract aggregate ThingBase {", "        note: string", "      }"];
}

/** ` extends ThingBase`, in the grammar's slot between the name and the header
 *  modifier group. */
function extendsClause(inh: Inheritance): string {
  return inh === "none" ? "" : " extends ThingBase";
}

/** Aggregate header modifiers (order-independent per the grammar, but emitted
 *  in a fixed order so the generated source is stable across runs).  The storage
 *  layout is not here: it is the binding's (`layoutClauses`). */
function header(shape: Shape): string {
  const parts: string[] = [];
  if (shape === "eventLog") parts.push("persistedAs: eventLog,");
  return parts.length > 0 ? ` ${parts.join(" ").replace(/,$/, "")}` : "";
}

/** Shapes whose concrete cannot share a TPH base's table
 *  (`loom.es-tph-forced-own-table`).
 *
 *  `embedded` joined `document` in wave C2 (D-EMBEDDED-TPH): it was the crossing
 *  behind compile waiver F11 (node) and F13 (python), and the rule that already
 *  forced `document` out of a shared table is what the language says about it
 *  now.  So the composer writes the override for it too, exactly as a user must
 *  — and the crossing this matrix reaches is `embedded × ownTable`, which every
 *  backend emits.  An event-sourced concrete needs none: its `ownTable` is
 *  derived. */
function forcedOwnTable(shape: Shape): boolean {
  return shape === "document" || shape === "embedded";
}

/** The storage-layout clauses of the context's `kind: state` binding: the
 *  subject's `shape:` entry and the `inheritanceUsing:` entries of its hierarchy.
 *  An event-sourced subject has no `shape:` entry (the language refuses one), and
 *  its layout under a TPH base is derived. */
function layoutClauses(shape: Shape, inh: Inheritance): string {
  const clauses: string[] = [];
  if (shape === "document" || shape === "embedded") clauses.push(`shape: { Thing: ${shape} }`);
  const layouts: string[] = [];
  if (inh !== "none") layouts.push(`ThingBase: ${inh === "tph" ? "sharedTable" : "ownTable"}`);
  if (inh === "tph" && forcedOwnTable(shape)) layouts.push("Thing: ownTable");
  if (layouts.length > 0) clauses.push(`inheritanceUsing: { ${layouts.join(", ")} }`);
  return clauses.length > 0 ? `, ${clauses.join(", ")}` : "";
}

/** An abstract base is `persistedAs: state` regardless of what its concrete is,
 *  so an event-sourced subject under inheritance needs a `state` dataSource
 *  beside its `eventLog` one. */
function needsBaseStateResource(shape: Shape, inh: Inheritance): boolean {
  return inh !== "none" && shape === "eventLog";
}

/** The `is` / `has` header on the subject aggregate. */
function withClause(cap: Capability, shape: Shape, authz: Authz): string {
  const caps: string[] = [];
  const macros: string[] = [];
  // An event-sourced aggregate writes its truth by emitting events, so the
  // crud field-writing update/destroy pair does not belong on it — the
  // fixture spells its own create/operation/apply trio instead.
  if (shape !== "eventLog") {
    macros.push(cap === "softDeletable" ? "crud(updateOnly: true)" : "crud");
  }
  if (subjectIsTenantOwned(cap, authz)) caps.push("tenantOwned");
  if (cap === "optimisticallyConcurrent") caps.push("optimisticallyConcurrent");
  if (cap === "changeAudited") caps.push("changeAudited");
  if (cap === "softDeletable") {
    caps.push("softDeletable");
    macros.push("softDelete");
  }
  return [
    caps.length > 0 ? ` is ${caps.join(", ")}` : "",
    macros.length > 0 ? ` has ${macros.join(", ")}` : "",
  ].join("");
}

/** Subject-aggregate members. */
function members(shape: Shape, authz: Authz): string[] {
  const out: string[] = ["    label: string", "    amount: int = 0"];
  if (authz === "mask") {
    out.push("    ssn: string mask unless currentUser.permissions.contains(permissions.unmask)");
  }
  if (shape === "eventLog") {
    out.push(
      "    create open(label: string) { emit Opened { thing: id, label: label } }",
      authz === "requires"
        ? "    operation bump(by: int) requires currentUser.role == agent {"
        : "    operation bump(by: int) {",
      "      precondition by > 0",
      "      emit Bumped { thing: id, by: by }",
      "    }",
      "    apply(e: Opened) { label := e.label  amount := 0 }",
      "    apply(e: Bumped) { amount := amount + e.by }",
    );
    return out;
  }
  // A containment on every stored shape: on `shape: embedded` it is the thing
  // that folds into jsonb, on `document` it rides inside the single column,
  // and on `relational` it is an ordinary child table — one axis value, three
  // completely different emissions.
  out.push(
    "    contains lines: Line[]",
    "    entity Line {",
    "      sku: string",
    "      qty: int",
    "    }",
    authz === "requires"
      ? "    operation bump(by: int) requires currentUser.role == agent {"
      : "    operation bump(by: int) {",
    "      precondition by > 0",
    "      amount := amount + by",
    "    }",
  );
  return out;
}

/** The one criterion-driven list read, in its bare-list or `paged`-carrier form.
 *
 *  A `criterion` over the label plus a `queryHandler` that runs it through the
 *  repository's read port.  Same predicate either way — the ONLY difference is
 *  the handler's return carrier, so a failure belongs to the carrier and not to
 *  a differently-shaped query.  (The auto `findAll` enrichment adds a second,
 *  always-paged read regardless; the point of this axis is an AUTHORED read whose
 *  filter the scope/mask layers must reach through the envelope.) */
function repositoryBlock(read: Read): string[] {
  const ret = read === "paged" ? "Thing paged" : "Thing[]";
  return [
    "     ",
    "      criterion ThingsByLabel(l: string) of Thing = this.label == l",
    `      query ListThingsByLabel { l: string }  queryHandler ListThingsByLabel(q: ListThingsByLabel): ${ret} {`,
    "        let r = Thing.all(ThingsByLabel(q.l))",
    "        return r",
    "      }",
  ];
}

function policyBlock(authz: Authz): string[] {
  if (authz === "policyAllow") return ["      policy {", "        allow local on Thing", "      }"];
  // WRITE-deny rather than read-deny: it keeps both seams emitted (reads stay
  // open, the write-scope filter becomes the always-false sentinel), so the
  // fixture exercises the command-load site #2492 crashed on.
  if (authz === "deny") return ["      policy {", "        deny write on Thing", "      }"];
  return [];
}

/** The `platform:` clause, with an optional persistence-adapter override. */
export function platformClause(platform: string, persistence: Persistence): string {
  return persistence === "default" ? platform : `${platform} { persistence: ${persistence} }`;
}

/** Compose one system's `.ddd` source (with the `__PLATFORM__` token left in,
 *  exactly like a curated corpus fixture). */
export function composeSource(c: SourceCase): string {
  const { capability: cap, shape, authz, inheritance: inh, read } = c;
  const tenancy = needsTenancy(cap, authz);
  const truthKind = shape === "eventLog" ? "eventLog" : "state";
  const name = `Pw${upperFirst(cap)}${upperFirst(shape)}${upperFirst(authz)}${upperFirst(inh)}${upperFirst(read)}`;

  const L: string[] = [];
  L.push(
    "// GENERATED by test/pairwise/compose.ts (M-T9.29) — do not edit by hand.",
    `// axes: capability=${cap} shape=${shape} authz=${authz} inheritance=${inh} read=${read}`,
    `system ${name} {`,
  );
  if (needsUser(cap, authz)) {
    L.push(
      `  user { id: guid  role: string  tenantId: ${tenancy ? "Org id" : "string"}  permissions: string[] }`,
    );
    L.push("  auth { provider: keycloak  enforcement: opt }");
    const roles = [...(authz === "requires" ? ["agent"] : []), ...(tenancy ? ["admin"] : [])];
    if (roles.length > 0) L.push(`  roles { ${roles.join(" ")} }`);
  }
  L.push("  subdomain Core {");
  if (tenancy) L.push("    tenancy using Org");
  if (authz === "mask") L.push("    permissions { unmask }");
  L.push("    context Main has handlers {");
  if (shape === "eventLog") {
    L.push(
      "      event Opened is tenantOwned { thing: Thing id, label: string }",
      "      event Bumped is tenantOwned { thing: Thing id, by: int }",
    );
  }
  L.push(...baseAggregate(inh));
  L.push(
    `      aggregate Thing${extendsClause(inh)}${header(shape)}${withClause(cap, shape, authz)} {`,
  );
  L.push(...members(shape, authz).map((m) => `  ${m}`));
  L.push("      }");
  L.push(...repositoryBlock(read));
  L.push(...policyBlock(authz));
  L.push("    }");
  if (tenancy) {
    // The registry lives in its OWN context so its state resource is separate
    // from the subject's — an event-sourced subject's context owns an
    // `eventLog` resource, and a registry is never event-sourced.
    L.push(
      "    context Registry has handlers {",
      `      aggregate Org has crud {`,
      "        name: string",
      "      }",
      "     ",
      // Founding a tenant is a gated act: a registry create nothing gates is refused.
      "      policy { write Org requires currentUser.role == admin }",
      "    }",
    );
  }
  L.push("  }");
  L.push("  api MainApi has routes(of: Core)");
  L.push("  storage primary { type: postgres }");
  // The layout rides the `state` binding: `mainState`, or — for an event-sourced
  // subject, whose `mainState` is its `eventLog` — the base's `mainBase`.
  const layout = layoutClauses(shape, inh);
  L.push(
    `  resource mainState { for: Main, kind: ${truthKind}, use: primary${truthKind === "state" ? layout : ""} }`,
  );
  const baseState = needsBaseStateResource(shape, inh);
  if (baseState) L.push(`  resource mainBase { for: Main, kind: state, use: primary${layout} }`);
  if (tenancy) L.push("  resource registryState { for: Registry, kind: state, use: primary }");
  L.push(
    "  deployable d {",
    `    platform: ${platformSource(PLATFORM_TOKEN)}`,
    `    contexts: [Main${tenancy ? ", Registry" : ""}]`,
    `    dataSources: [mainState${baseState ? ", mainBase" : ""}${tenancy ? ", registryState" : ""}]`,
    "    serves: MainApi",
    "    port: 4000",
    // `auth: required` whenever ANY principal-referencing machinery is on —
    // an authz surface, or a tenancy filter/stamp.  Not a convenience: a
    // tenant deployable without auth is refused by name
    // (`loom.context-filter-no-principal`, `loom.<backend>-stamp-unsupported`),
    // so omitting it would spend 40 crossings re-proving one validator instead
    // of reaching the capability×shape interactions the matrix exists for.
    ...(authz === "none" && !tenancy ? [] : ["    auth: required"]),
    ...(tenancy ? ["    tenant: user.tenantId"] : []),
    "  }",
  );
  L.push("}", "");
  return L.join("\n");
}

/** Compose one case's source specialised for a backend, with the persistence
 *  override applied — the pairwise twin of `corpusSourceFor`. */
export function composeSourceFor(c: PairwiseCase, platform: string): string {
  return composeSource(c).replaceAll(
    PLATFORM_TOKEN,
    platformSource(platformClause(platform, c.persistence)),
  );
}
