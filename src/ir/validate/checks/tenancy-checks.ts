import { diagMessage } from "../../../diagnostics/messages.js";
import { platformFamily } from "../../../language/validators/data/platform-rules.js";
import { backendPlatformNames } from "../../../platform/metadata.js";
import { foldEventOrgs, foldTenancyVerdict } from "../../enrich/fold-tenancy.js";
import { orglessTenantRefs } from "../../plan/event-org.js";
import type { AggregateIR, ExprIR, SystemIR, TypeIR } from "../../types/loom-ir.js";
import { canonicalCreate } from "../../util/canonical-lifecycle.js";
import { lifecycleGates } from "../../util/op-gates.js";
import { contextReadsOrgContext, registryContextName } from "../../util/org-context.js";
import {
  classifyTenantStance,
  hasTenantOwned,
  hasTenantRegistry,
  TENANT_OWNED_CAPABILITY,
  type TenantStance,
  tenancyClaimBinding,
} from "../../util/tenant-stance.js";
import { constructibleAggregates } from "./aggregate-constructible-checks.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { validatePolicyScopes } from "./policy-scope-checks.js";
import { validateRefScopes } from "./ref-scope-checks.js";

// ---------------------------------------------------------------------------
// Tenancy checks (tenancy.md).
//
// The AST-level tenancy rule (duplicate `tenancy by`) lives in
// `src/language/validators/tenancy.ts`; claim / registry existence is the
// LINKER's job (both bindings are real cross-references — an
// unknown name is a parse-level "Could not resolve reference …", not the
// former `loom.tenancy-registry-unknown` / `loom.tenancy-unknown-claim`).
// This leaf owns everything that needs the merged, fully-lowered model:
//
//   - the explicit-stance lint: under a `tenancy by` system every
//     row-persisting aggregate must pick a side — `is tenantOwned`
//     (tenant data) or `crossTenant` (shared data)
//     (`loom.tenancy-stance-unmarked`).  The registry is exempt (self-keyed;
//     neither marker fits — a *marked* registry is
//     `loom.tenancy-registry-marked`), and so are `abstract` bases (they
//     persist no rows of their own — no repository, no table; the
//     requirement falls on the TPC/TPH concretes, which inherit the base's
//     stance and capabilities — D-INHERITED-CAPABILITIES).
//   - stance markers without a `tenancy by` declaration:
//     `loom.tenant-owned-without-tenancy` (error — the capability stamps and
//     filters by a claim no declaration names) and
//     `loom.cross-tenant-without-tenancy` (warning — intent declared,
//     nothing to opt out of)
//   - `loom.tenancy-conflicting-stance` — both markers on one aggregate.
//   - `loom.tenancy-inherited-stance-conflict` — a subtype taking the OPPOSITE
//     stance from the abstract base it `extends`.  The base's stance reaches
//     the subtype, so the subtype would hold both; this names the base.
//
// Stance is DERIVED per aggregate via `classifyTenantStance`
// (`src/ir/util/tenant-stance.ts`) — never stamped on the IR.
// ---------------------------------------------------------------------------

/** Display name for the claim's declared type in the mismatch message. */
function typeName(t: TypeIR): string {
  return t.kind === "primitive" ? t.name : t.kind;
}

/** Structural checks for the `tenantRegistry` marker capability (tenancy.md):
 *  it is opted into only under a `tenancy by` system, exactly one aggregate
 *  carries it, and that aggregate is the `of <Registry>` target. */
function validateTenantRegistry(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const registries: { ctx: string; agg: string }[] = [];
  for (const mod of sys.subdomains) {
    for (const ctx of mod.contexts) {
      for (const agg of ctx.aggregates) {
        if (hasTenantRegistry(agg)) registries.push({ ctx: ctx.name, agg: agg.name });
      }
    }
  }
  if (registries.length === 0) return;

  // The tree has no meaning without the `tenancy by` declaration that names
  // the registry — fail-closed.
  if (!sys.tenancy) {
    for (const r of registries) {
      diags.push({
        severity: "error",
        code: "loom.tenant-registry-without-tenancy",
        message: diagMessage("loom.tenant-registry-without-tenancy", {
          agg: r.agg,
          name: sys.name,
        }),
        source: `${r.ctx}/${r.agg}`,
      });
    }
    return;
  }

  // Exactly one registry aggregate — 'tenantRegistry' is the singular registry marker.
  if (registries.length > 1) {
    for (const r of registries) {
      diags.push({
        severity: "error",
        code: "loom.tenancy-registry-duplicate",
        message: diagMessage("loom.tenancy-registry-duplicate", {
          name: sys.name,
          length: registries.length,
          registries: registries.map((x) => `'${x.agg}'`).join(", "),
          registryName: sys.tenancy.registryName,
        }),
        source: `${r.ctx}/${r.agg}`,
      });
    }
    return;
  }

  // The one registry must BE the `of <Registry>` target — the marker sits on
  // the aggregate the tenancy claim keys into, nowhere else.
  const only = registries[0];
  if (only && only.agg !== sys.tenancy.registryName) {
    diags.push({
      severity: "error",
      code: "loom.tenancy-registry-not-target",
      message: diagMessage("loom.tenancy-registry-not-target", {
        agg: only.agg,
        registryName: sys.tenancy.registryName,
      }),
      source: `${only.ctx}/${only.agg}`,
    });
  }
}

/** A `when` condition's identity for the duplicate check: two level rules for
 *  one aggregate are ambiguous only when they admit the same callers. */
function whenKey(when: ExprIR | undefined): string {
  return when ? JSON.stringify(when, (k, v) => (k === "origin" ? undefined : v)) : "";
}

/** Validate `policy { allow <level> on <Aggregate> [when …] }` read rules
 *  (tenancy.md, D-SHARING).  Fail-closed:
 *
 *   - `loom.policy-unknown-aggregate` — the target names no aggregate in the
 *     policy's own context (the read ladder scopes a concrete tenant-owned
 *     aggregate; a bare name must resolve locally).
 *   - `loom.policy-target-not-tenant-owned` — the target exists but isn't
 *     `is tenantOwned`.  A read level only refines the tenant floor, which
 *     only tenant-owned aggregates carry (`crossTenant` / unscoped / the
 *     self-keyed registry have no `tenantId` to scope by).
 *   - `loom.policy-duplicate-target` — two rules select the same aggregate, so
 *     the effective level is ambiguous.
 */
function validatePolicyReadLevels(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const mod of sys.subdomains) {
    for (const ctx of mod.contexts) {
      const rules = ctx.policyReadLevels ?? [];
      if (rules.length === 0) continue;
      const seen = new Set<string>();
      for (const rule of rules) {
        const src = `${ctx.name}/policy`;
        const key = `${rule.aggregate}\u0000${whenKey(rule.when)}`;
        if (seen.has(key)) {
          diags.push({
            severity: "error",
            code: "loom.policy-duplicate-target",
            message: diagMessage("loom.policy-duplicate-target#read", {
              name: ctx.name,
              aggregate: rule.aggregate,
              source: rule.source,
            }),
            source: src,
            origin: ctx.origin,
          });
          continue;
        }
        seen.add(key);

        const agg = ctx.aggregates.find((a) => a.name === rule.aggregate);
        // A rung may open a folded projection's rows (its fold keeps a tenant
        // floor); any other projection has no floor to open.
        const fold = (ctx.projections ?? []).find((p) => p.name === rule.aggregate);
        if (!agg && fold && rule.level === "crossTenant") {
          if (fold.foldTenantClaim === undefined)
            diags.push({
              severity: "error",
              code: "loom.policy-target-not-tenant-owned",
              message: diagMessage("loom.policy-target-not-tenant-owned#read", {
                name: ctx.name,
                source: rule.source,
                aggregate: rule.aggregate,
              }),
              source: src,
              origin: ctx.origin,
            });
          continue;
        }
        if (!agg) {
          diags.push({
            severity: "error",
            code: "loom.policy-unknown-aggregate",
            message: diagMessage("loom.policy-unknown-aggregate#read", {
              name: ctx.name,
              source: rule.source,
              aggregate: rule.aggregate,
            }),
            source: src,
            origin: ctx.origin,
          });
          continue;
        }
        if (!hasTenantOwned(agg) && !(rule.level === "crossTenant" && hasTenantRegistry(agg))) {
          diags.push({
            severity: "error",
            code: "loom.policy-target-not-tenant-owned",
            message: diagMessage("loom.policy-target-not-tenant-owned#read", {
              name: ctx.name,
              source: rule.source,
              aggregate: rule.aggregate,
            }),
            source: src,
            origin: ctx.origin,
          });
        }
      }
    }
  }
}

/** Validate `policy { allow write local on <Aggregate> }` rules.  Fail-closed
 *  with the shared target checks (`loom.policy-unknown-aggregate`,
 *  `loom.policy-target-not-tenant-owned`, `loom.policy-duplicate-target`): a
 *  write rule scopes a concrete tenant-owned aggregate, and a context may hold
 *  at most one write rule per aggregate. */
function validatePolicyWriteLevels(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const mod of sys.subdomains) {
    for (const ctx of mod.contexts) {
      const rules = ctx.policyWriteLevels ?? [];
      if (rules.length === 0) continue;
      const seen = new Set<string>();
      for (const rule of rules) {
        const src = `${ctx.name}/policy`;
        const key = `${rule.aggregate}\u0000${whenKey(rule.when)}`;
        if (seen.has(key)) {
          diags.push({
            severity: "error",
            code: "loom.policy-duplicate-target",
            message: diagMessage("loom.policy-duplicate-target#write", {
              name: ctx.name,
              aggregate: rule.aggregate,
              source: rule.source,
            }),
            source: src,
            origin: ctx.origin,
          });
          continue;
        }
        seen.add(key);

        const agg = ctx.aggregates.find((a) => a.name === rule.aggregate);
        if (!agg) {
          diags.push({
            severity: "error",
            code: "loom.policy-unknown-aggregate",
            message: diagMessage("loom.policy-unknown-aggregate#write", {
              name: ctx.name,
              source: rule.source,
              aggregate: rule.aggregate,
            }),
            source: src,
            origin: ctx.origin,
          });
          continue;
        }
        if (!hasTenantOwned(agg) && !(rule.level === "crossTenant" && hasTenantRegistry(agg))) {
          diags.push({
            severity: "error",
            code: "loom.policy-target-not-tenant-owned",
            message: diagMessage("loom.policy-target-not-tenant-owned#write", {
              name: ctx.name,
              source: rule.source,
              aggregate: rule.aggregate,
            }),
            source: src,
            origin: ctx.origin,
          });
        }
      }
    }
  }
}

/** Validate `policy { deny [write] on <Aggregate> }` carve-outs (deny-wins —
 *  https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/authorization-phase4-deny.md):
 *
 *   - `loom.policy-deny-unknown-aggregate` — the target names no aggregate in the
 *     policy's own context (a carve-out scopes a concrete local aggregate).
 *   - `loom.policy-deny-duplicate` — the same `(aggregate, access)` is denied by
 *     two rules in one context (copy-paste; the carve-out is already total).
 *   - `loom.policy-deny-shadows-allow` — an `allow` rule targets the same
 *     `(aggregate, access)` a `deny` covers in this context; the allow is DEAD
 *     because deny wins.  Emitted as a WARNING (not an error): the proposal's
 *     motivating "role A allows, role B denies" scenario is legitimate deny-wins
 *     and must not be a hard error, but a shadowed allow should never be silent.
 *
 *  Unlike the allow ladder, deny is NOT gated on `tenantOwned` — it composes
 *  through `contextFilters` / `writeScopeFilter`, which every aggregate carries.
 */
function validatePolicyDenies(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const mod of sys.subdomains) {
    for (const ctx of mod.contexts) {
      const rules = ctx.policyDenies ?? [];
      if (rules.length === 0) continue;
      const rows = ctx.policyRowRules ?? [];
      const readAllowed = new Set([
        ...(ctx.policyReadLevels ?? []).map((r) => r.aggregate),
        ...rows.filter((r) => r.access === "read").map((r) => r.aggregate),
      ]);
      const writeAllowed = new Set([
        ...(ctx.policyWriteLevels ?? []).map((r) => r.aggregate),
        ...rows.filter((r) => r.access === "write").map((r) => r.aggregate),
      ]);
      const seen = new Set<string>();
      for (const rule of rules) {
        const src = `${ctx.name}/policy`;
        const key = `${rule.access}:${rule.aggregate}`;
        if (seen.has(key)) {
          diags.push({
            severity: "error",
            code: "loom.policy-deny-duplicate",
            message: diagMessage("loom.policy-deny-duplicate", {
              name: ctx.name,
              access: rule.access,
              aggregate: rule.aggregate,
              source: rule.source,
              access2: rule.access === "write" ? "write " : "",
            }),
            source: src,
            origin: ctx.origin,
          });
          continue;
        }
        seen.add(key);

        const agg = ctx.aggregates.find((a) => a.name === rule.aggregate);
        if (!agg) {
          diags.push({
            severity: "error",
            code: "loom.policy-deny-unknown-aggregate",
            message: diagMessage("loom.policy-deny-unknown-aggregate", {
              name: ctx.name,
              source: rule.source,
              aggregate: rule.aggregate,
            }),
            source: src,
            origin: ctx.origin,
          });
          continue;
        }

        // A shadowed allow is dead (deny wins) — flag it, but only as a warning.
        const shadowed = rule.access === "write" ? writeAllowed : readAllowed;
        if (shadowed.has(rule.aggregate)) {
          diags.push({
            severity: "warning",
            code: "loom.policy-deny-shadows-allow",
            message: diagMessage("loom.policy-deny-shadows-allow", {
              name: ctx.name,
              source: rule.source,
              access: rule.access,
              aggregate: rule.aggregate,
            }),
            source: src,
            origin: ctx.origin,
          });
        }
      }
    }
  }
}

/** Backend families that host the operating-scope switch gate — every
 *  domain-logic backend.  A frontend family never reaches here with a read:
 *  `organizationContext` on a `ui` is refused at the AST
 *  (`loom.org-context-surface#frontend`). */
const ORG_CONTEXT_GATE_FAMILIES: ReadonlySet<string> = new Set([
  "node",
  "dotnet",
  "java",
  "python",
  "elixir",
]);

/** `loom.org-context-gate-unmet` — the operating-scope accessor
 *  (`organizationContext.org`) lands ONLY together with its fail-closed switch
 *  gate, so a model that reads it where the gate's preconditions are not
 *  derivable is refused by name:
 *
 *   #no-auth — every BACKEND deployable hosting a reading context must carry
 *     `auth: required` (with a `user { … }` block): the gate lives in the auth
 *     middleware, so a deployable without one would serve a read of a value
 *     nothing validated.
 *
 *  "Reads" is derived from the lowered expressions (`contextReadsOrgContext`),
 *  the same walk every backend's auth emitter asks before emitting the gate. */
function validateOrgContextGate(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const readers = sys.subdomains
    .flatMap((mod) => mod.contexts)
    .filter((ctx) => contextReadsOrgContext(ctx));
  if (readers.length === 0) return;
  for (const ctx of readers) {
    for (const dep of sys.deployables) {
      if (!dep.contextNames.includes(ctx.name)) continue;
      const family = platformFamily(dep.platform);
      if (family === undefined || !ORG_CONTEXT_GATE_FAMILIES.has(family)) continue;
      if (dep.auth?.required && sys.user) continue;
      diags.push({
        severity: "error",
        code: "loom.org-context-gate-unmet",
        message: diagMessage("loom.org-context-gate-unmet#no-auth", {
          ctx: ctx.name,
          dep: dep.name,
        }),
        source: `${sys.name}/${dep.name}`,
        origin: dep.origin,
      });
    }
  }
}

/** A folded (`on(e: …)`) projection under `tenancy by` whose folded events
 *  come from BOTH `crossTenant` aggregates and tenant-scoped producers is
 *  refused: a scoped fold row is keyed and read by the event's tenant, and a
 *  `crossTenant` event carries none, so its fold would land under whichever
 *  tenant raised it (or none) — neither the shared row the `crossTenant`
 *  producer means nor a row the tenant owns.  A fold over only `crossTenant`
 *  producers is exempt (no tenant to leak); every other fold is tenant-scoped
 *  (`fold-tenancy.ts`). */
function validateFoldedProjectionTenancy(sys: SystemIR, diags: LoomDiagnostic[]): void {
  if (!sys.tenancy) return;
  for (const sd of sys.subdomains) {
    for (const ctx of sd.contexts) {
      for (const p of ctx.projections ?? []) {
        const source = p.query?.sourceKind === "projection" ? p.query.source : undefined;
        if (source !== undefined) {
          // A query-time projection over a tenant-scoped fold would read the
          // fold's rows through the raw-table query path, which applies no
          // read scope — every tenant's rows.
          const home = sd.contexts.find((c) => c.name === (p.query?.sourceContext ?? ctx.name));
          const folded = home?.projections.find((x) => x.name === source);
          if (folded && foldTenancyVerdict(folded, sys) === "scoped") {
            diags.push({
              severity: "error",
              code: "loom.tenancy-projection-over-scoped-fold",
              message: diagMessage("loom.tenancy-projection-over-scoped-fold", {
                name: p.name,
                ctxName: ctx.name,
                source,
              }),
              source: `${ctx.name}/${p.name}`,
              origin: p.origin,
            });
          }
          continue;
        }
        if (foldTenancyVerdict(p, sys) !== "mixed") continue;
        const events = foldEventOrgs(p, sys);
        const quote = (xs: string[]): string => xs.map((x) => `'${x}'`).join(", ");
        diags.push({
          severity: "error",
          code: "loom.tenancy-folded-projection-mixed",
          message: diagMessage("loom.tenancy-folded-projection-mixed", {
            name: p.name,
            ctxName: ctx.name,
            crossTenant: quote(events.none),
            scoped: quote(events.org),
          }),
          source: `${ctx.name}/${p.name}`,
          origin: p.origin,
        });
      }
    }
  }
}

/** Org-less (`crossTenant`) aggregates and events hold no reference into
 *  tenant data: every org reads them (`orglessTenantRefs`). */
function validateOrglessTenantRefs(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const sd of sys.subdomains) {
    for (const ctx of sd.contexts) {
      for (const r of orglessTenantRefs(sys, ctx)) {
        const decl =
          r.ownerKind === "aggregate"
            ? ctx.aggregates.find((a) => a.name === r.owner)
            : ctx.events.find((e) => e.name === r.owner);
        diags.push({
          severity: "error",
          code: "loom.tenancy-orgless-ref",
          message: diagMessage("loom.tenancy-orgless-ref", {
            kind: r.ownerKind,
            owner: r.owner,
            field: r.field,
            target: r.target,
          }),
          source: `${ctx.name}/${r.owner}`,
          origin: decl?.origin,
        });
      }
    }
  }
}

/** Whether a `policy { write <Registry> requires … }` gate counts as the gate
 *  a root-org create needs (A2; owner question Q3, recommended (b)): it runs
 *  before every create of the registry, so it gates the root create too.
 *  `false` admits only a `requires` on the create itself. */
const ROOT_CREATE_GATED_BY_WRITE_RULE = true;

/** A2: a create of the tenant registry founds a new tenant, so it is gated —
 *  it carries its own `requires`, or a `write <Registry> requires …` policy
 *  gate covers it.  Ungated, any signed-in caller (even one with no tenancy
 *  claim) founds a new tenant. */
function validateRootCreateGated(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const tenancy = sys.tenancy;
  if (!tenancy) return;
  for (const mod of sys.subdomains) {
    for (const ctx of mod.contexts) {
      const registry = ctx.aggregates.find((a) => a.name === tenancy.registryName);
      if (!registry || registry.isAbstract) continue;
      const writeGated =
        ROOT_CREATE_GATED_BY_WRITE_RULE &&
        (ctx.policyWriteGates ?? []).some((g) => g.aggregate === registry.name);
      if (writeGated) continue;
      const creates = [
        ...new Set(
          [canonicalCreate(registry), ...(registry.creates ?? [])].filter((c) => c != null),
        ),
      ];
      for (const create of creates) {
        if (lifecycleGates(create).length > 0) continue;
        diags.push({
          severity: "error",
          code: "loom.tenancy-root-create-ungated",
          message: diagMessage("loom.tenancy-root-create-ungated", {
            registry: registry.name,
            create: create.name,
          }),
          source: `${ctx.name}/${registry.name}.${create.name}`,
          origin: create.origin ?? registry.origin,
        });
      }
    }
  }
}

/** The per-deployable `tenant:` source: a header or path source needs
 *  `auth: required`, a claim source names the system's tenancy claim, the
 *  clause needs a tenancy to name an org of, and an org named by header or
 *  path resolves against the registry, so the deployable hosts it. */
/** A backend deployable that hosts a tenant-stamped aggregate or the registry
 *  serves tenant data, so it must say how a request names its org. */
function hostsTenantData(sys: SystemIR, d: SystemIR["deployables"][number]): boolean {
  if (!backendPlatformNames().includes(d.platform)) return false;
  const hosted = new Set(d.contextNames);
  for (const sd of sys.subdomains)
    for (const ctx of sd.contexts) {
      if (!hosted.has(ctx.name)) continue;
      for (const agg of ctx.aggregates) {
        const stance = classifyTenantStance(agg, sys);
        if (stance === "tenantOwned" || stance === "registry") return true;
      }
    }
  return false;
}

function validateTenantSources(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const claimSources = sys.deployables.flatMap((d) =>
    d.tenant?.kind === "claim" ? [{ name: d.name, claim: d.tenant.claim }] : [],
  );
  for (const d of sys.deployables) {
    const t = d.tenant;
    const source = `${sys.name}/${d.name}`;
    if (!t) {
      if (sys.tenancy && hostsTenantData(sys, d)) {
        diags.push({
          severity: "error",
          code: "loom.tenancy-tenant-missing",
          message: diagMessage("loom.tenancy-tenant-missing", {
            deployable: d.name,
            claim: sys.tenancy.claimField || "tenantId",
          }),
          source,
        });
      }
      continue;
    }
    if (!sys.tenancy) {
      diags.push({
        severity: "error",
        code: "loom.tenancy-source-no-tenancy",
        message: diagMessage("loom.tenancy-source-no-tenancy", { deployable: d.name }),
        source,
      });
      continue;
    }
    if (!backendPlatformNames().includes(d.platform)) {
      diags.push({
        severity: "error",
        code: "loom.tenancy-source-frontend",
        message: diagMessage("loom.tenancy-source-frontend", { deployable: d.name }),
        source,
      });
      continue;
    }
    if (t.kind === "claim") {
      // The tenancy reads one claim: the first claim-source deployable's.
      const first = claimSources[0];
      if (first && first.name !== d.name && first.claim !== t.claim)
        diags.push({
          severity: "error",
          code: "loom.tenancy-claim-disagreement",
          message: diagMessage("loom.tenancy-claim-disagreement", {
            deployable: d.name,
            claim: t.claim,
            first: first.name,
            firstClaim: first.claim,
          }),
          source,
        });
      continue;
    }
    if (!d.auth?.required)
      diags.push({
        severity: "error",
        code: "loom.tenancy-source-needs-auth",
        message: diagMessage("loom.tenancy-source-needs-auth", {
          deployable: d.name,
          source: `${t.kind} \`${t.name}\``,
        }),
        source,
      });
    const regCtx = registryContextName(sys);
    if (regCtx && !d.contextNames.includes(regCtx))
      diags.push({
        severity: "error",
        code: "loom.tenancy-registry-remote-unsupported",
        message: diagMessage("loom.tenancy-registry-remote-unsupported", {
          deployable: d.name,
          registry: sys.tenancy.registryName,
        }),
        source,
      });
  }
}

export function validateTenancy(sys: SystemIR, diags: LoomDiagnostic[]): void {
  validateTenantSources(sys, diags);
  validateRootCreateGated(sys, diags);
  validateOrgContextGate(sys, diags);
  validateTenantRegistry(sys, diags);
  validateRegistryConstructible(sys, diags);
  validatePolicyReadLevels(sys, diags);
  validatePolicyWriteLevels(sys, diags);
  validatePolicyDenies(sys, diags);
  validatePolicyScopes(sys, diags);
  validateFoldedProjectionTenancy(sys, diags);
  validateRefScopes(sys, diags);
  validateOrglessTenantRefs(sys, diags);
  validateUniqueIgnoring(sys, diags);
  const tenancy = sys.tenancy;

  // Registry existence is a LINKING concern since 1b.1 — `of <Registry>` is a
  // real cross-reference (`registry=[Aggregate:ID]`), so an unknown name
  // surfaces as a Langium "could not resolve" diagnostic at parse time; no IR
  // re-check needed (an unresolved ref lowers with its `$refText`, and the
  // lookups below simply find no aggregate and skip).
  if (tenancy) {
    // The derived registry self-scope filter compares
    // `<Registry>.id == currentUser.<claim>` — the `tenantId ≡
    // <Registry>.id` identity — so the claim's declared type must bind
    // against the registry's guid id: a `guid` claim always works, and a
    // `string` claim binds as a guid at each backend's accessor site
    // (`tenancyClaimBinding`).  Anything else can't compare on any backend —
    // reject with the fix spelled out rather than emitting a filter that
    // never matches (or doesn't compile).
    const registry = sys.subdomains
      .flatMap((mod) => mod.contexts)
      .flatMap((ctx) => ctx.aggregates)
      .find((a) => a.name === tenancy.registryName);
    const claimType = sys.user?.fields.find((f) => f.name === tenancy.claimField)?.type;
    if (registry && claimType && tenancyClaimBinding(claimType) === "mismatch") {
      diags.push({
        severity: "error",
        code: "loom.tenancy-claim-type-mismatch",
        message: diagMessage("loom.tenancy-claim-type-mismatch", {
          name: sys.name,
          claimField: tenancy.claimField,
          claimType: typeName(claimType),
          registryName: registry.name,
        }),
        source: `${sys.name}/tenancy`,
      });
    }

    // tenantOwned claim-type gate (1b-tail): the capability's provided field
    // is `tenantId: string`, and its stamp/filter compare that field to the
    // claim — a non-string claim (`tenantId: guid`) makes `string == Guid`
    // comparisons that mis-compile the typed backends (.NET/Java).  The
    // registry's own comparison handles guid claims (same-typed against
    // the registry's guid id), so this only fires when a `tenantOwned` aggregate exists.
    // The proper fix — claim-typed capability fields — is future work; until
    // then, string claims carry guid VALUES fine (the org id round-trips as
    // text), so the suggested fix costs nothing.
    const claimIsString = claimType?.kind === "primitive" && claimType.name === "string";
    if (claimType && !claimIsString) {
      const anyOwned = sys.subdomains.some((mod) =>
        mod.contexts.some((ctx) => ctx.aggregates.some((a) => hasTenantOwned(a))),
      );
      if (anyOwned) {
        diags.push({
          severity: "error",
          code: "loom.tenant-owned-claim-type",
          message: diagMessage("loom.tenant-owned-claim-type", {
            name: sys.name,
            claimField: tenancy.claimField,
            claimType: typeName(claimType),
          }),
          source: `${sys.name}/tenancy`,
        });
      }
    }
  }

  for (const mod of sys.subdomains) {
    for (const ctx of mod.contexts) {
      for (const agg of ctx.aggregates) {
        const owned = hasTenantOwned(agg);
        const cross = agg.crossTenant === true;

        // A base's stance reaches every subtype (`inheritBaseCapabilities`), so
        // a subtype that declares the opposite one ends up holding both.  Name
        // the base it contradicts rather than reporting two markers the author
        // never wrote on one aggregate.
        const baseStance = inheritedStance(agg, ctx.aggregates, sys);
        if (owned && cross && baseStance) {
          diags.push({
            severity: "error",
            code: "loom.tenancy-inherited-stance-conflict",
            message: diagMessage("loom.tenancy-inherited-stance-conflict", {
              name: agg.name,
              base: baseStance.base,
              own: baseStance.stance === "tenantOwned" ? "crossTenant" : "is tenantOwned",
              baseMarker: baseStance.stance === "tenantOwned" ? "is tenantOwned" : "crossTenant",
            }),
            source: `${ctx.name}/${agg.name}`,
            origin: agg.origin,
          });
          continue;
        }

        // Both markers on one aggregate are contradictory regardless of
        // whether the system declares tenancy at all.
        if (owned && cross) {
          diags.push({
            severity: "error",
            code: "loom.tenancy-conflicting-stance",
            message: diagMessage("loom.tenancy-conflicting-stance", { name: agg.name }),
            source: `${ctx.name}/${agg.name}`,
            origin: agg.origin,
          });
          continue;
        }

        if (!tenancy) {
          // Stance markers only mean something under a `tenancy by` system.
          if (owned) {
            diags.push({
              severity: "error",
              code: "loom.tenant-owned-without-tenancy",
              message: diagMessage("loom.tenant-owned-without-tenancy", {
                name: agg.name,
                sysName: sys.name,
              }),
              source: `${ctx.name}/${agg.name}`,
              origin: agg.origin,
            });
          }
          if (cross) {
            diags.push({
              severity: "warning",
              code: "loom.cross-tenant-without-tenancy",
              message: diagMessage("loom.cross-tenant-without-tenancy", {
                name: agg.name,
                sysName: sys.name,
              }),
              source: `${ctx.name}/${agg.name}`,
              origin: agg.origin,
            });
          }
          continue;
        }

        const stance = classifyTenantStance(agg, sys);

        // The registry is self-keyed — neither stance marker fits it.
        if (stance === "registry") {
          if (owned || cross) {
            diags.push({
              severity: "error",
              code: "loom.tenancy-registry-marked",
              message: diagMessage("loom.tenancy-registry-marked", {
                name: agg.name,
                owned: owned ? "'is tenantOwned'" : "'crossTenant'",
              }),
              source: `${ctx.name}/${agg.name}`,
              origin: agg.origin,
            });
          }
          continue;
        }

        // Explicit-stance lint: every row-persisting aggregate under a
        // tenancy system must pick a side.  Abstract bases are exempt (no
        // repository, no table — aggregate-inheritance.md I1).
        if (stance === "unscoped" && !agg.isAbstract) {
          diags.push({
            severity: "error",
            code: "loom.tenancy-stance-unmarked",
            message: diagMessage("loom.tenancy-stance-unmarked", { name: agg.name }),
            source: `${ctx.name}/${agg.name}`,
            origin: agg.origin,
          });
        }
      }
    }
  }
}

/** `unique (…) ignoring tenantOwned` keeps a key global across orgs
 *  (`uniqueKeyFields`); it means something only on a tenant-owned aggregate,
 *  and no other capability scopes a key. */
function validateUniqueIgnoring(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const sd of sys.subdomains) {
    for (const ctx of sd.contexts) {
      for (const agg of ctx.aggregates) {
        for (const uk of agg.uniqueKeys ?? []) {
          if (uk.ignoring === undefined) continue;
          const at = { source: `${ctx.name}/${agg.name}`, origin: agg.origin };
          if (uk.ignoring !== TENANT_OWNED_CAPABILITY) {
            diags.push({
              severity: "error",
              code: "loom.unique-ignoring-invalid",
              message: diagMessage("loom.unique-ignoring-invalid#capability", {
                source: uk.source,
                name: agg.name,
                capability: uk.ignoring,
              }),
              ...at,
            });
          } else if (!hasTenantOwned(agg)) {
            diags.push({
              severity: "error",
              code: "loom.unique-ignoring-invalid",
              message: diagMessage("loom.unique-ignoring-invalid", {
                source: uk.source,
                name: agg.name,
              }),
              ...at,
            });
          }
        }
      }
    }
  }
}

/** The tenancy stance an aggregate inherits from its `extends` chain — the
 *  nearest ancestor that declares one — or `undefined` when no ancestor picks a
 *  side (or the aggregate is a root).  The enrich pass has already merged that
 *  stance onto the subtype; this recovers WHICH base it came from, so a
 *  contradicting subtype is told the base it contradicts. */
function inheritedStance(
  agg: AggregateIR,
  pool: readonly AggregateIR[],
  sys: Pick<SystemIR, "tenancy">,
): { base: string; stance: TenantStance } | undefined {
  const seen = new Set<string>([agg.name]);
  let cur = agg;
  while (cur.extendsAggregate && !seen.has(cur.extendsAggregate)) {
    seen.add(cur.extendsAggregate);
    const base = pool.find((a) => a.name === cur.extendsAggregate);
    if (!base) return undefined;
    const stance = classifyTenantStance(base, sys);
    if (stance === "tenantOwned" || stance === "crossTenant") return { base: base.name, stance };
    cur = base;
  }
  return undefined;
}

/** The tenant registry must be constructible, or the system can never onboard
 *  its first tenant.
 *
 *  `tenancy by user.<claim> of <Registry>` makes the registry's id the tenant
 *  identity — a principal's claim IS a registry row's id.  So the signup loop
 *  is: create a registry row, issue a token whose claim is that row's id, read
 *  it back.  An aggregate with no `create` emits a read-only API, which breaks
 *  the loop at step one: there is no way to bring the first tenant into
 *  existence through the generated surface, and nothing said so.
 *
 *  `docs/tenancy.md` promises exactly this bootstrap — *"`POST /organizations`
 *  works for any authenticated principal … closing the signup loop"* — and its
 *  own inline example omitted the `has crudish` that makes the route exist,
 *  while the fixture the same doc cites as the end-to-end pin declares it
 *  (F-005).
 *
 *  A WARNING, not an error: a registry seeded by migration or provisioned out
 *  of band is a coherent (if unusual) choice, and the shapes that count as a
 *  create path are deliberately generous — a declared `create`, a workflow or
 *  commandHandler that builds or saves one, or a seed row.  Measured across
 *  all 496 tracked `.ddd`: 7 hits, every one a genuine dead-end.
 *
 *  The same question asked of EVERY aggregate is now
 *  `loom.aggregate-not-constructible` (F-114,
 *  `aggregate-constructible-checks.ts`), and the split between them is the
 *  severity, not the rule: an aggregate with no create is ordinary — a
 *  read-only table fed out of band — so it is ADVISORY, while a tenant
 *  registry with no create is a signup loop that cannot start, so it stays a
 *  warning.  Both read the same `constructibleAggregates` predicate, because
 *  two answers to one question is how they would drift. */
export function validateRegistryConstructible(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const tenancy = sys.tenancy;
  if (!tenancy) return;
  for (const mod of sys.subdomains) {
    for (const ctx of mod.contexts) {
      const registry = ctx.aggregates.find((a) => a.name === tenancy.registryName);
      if (!registry || registry.isAbstract) continue;
      if (canonicalCreate(registry) || (registry.creates ?? []).length > 0) return;
      // The construction-path question is the same one
      // `loom.aggregate-not-constructible` asks of every aggregate, so it is
      // answered in one place (`aggregate-constructible-checks.ts`): a
      // workflow or commandHandler that BUILDS or SAVES the registry
      // constructs it just as well as a route does, and so does a seed row.
      // `savesAtExit` covers created and mutated alike, which
      // over-approximates in the safe direction for a warning.
      if (constructibleAggregates(ctx).has(registry.name)) return;
      diags.push({
        severity: "warning",
        code: "loom.tenant-registry-not-constructible",
        message: diagMessage("loom.tenant-registry-not-constructible", { name: registry.name }),
        source: `${ctx.name}/${registry.name}`,
        origin: registry.origin,
      });
      return;
    }
  }
}
