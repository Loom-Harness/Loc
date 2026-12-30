// Phase ⑥ — the demo tenant's first-boot registry row (eval-closure item #26).
// The why, and the other half (the realm attribute), is in
// `src/ir/util/demo-tenant.ts`.
//
// Appended as an ordinary `raw` SeedIR on the context that declares the
// tenancy registry, so every backend's existing seed-datasets path
// (`src/generator/_persistence/seed-datasets.ts` → the per-backend seeder) and
// every "does this context seed?" gate sees it with no backend-specific code.
// `raw`, because only the raw path writes an explicit `id` (D-SEED-XREF) —
// the domain `create` would mint a fresh one that the claim never names.
//
// Conservative: the row is added only when every column it must fill has a
// value this pass can spell as a raw literal; anything else (a value-object
// column, an `X id` reference, an array, an inherited / document /
// event-sourced / non-Postgres registry) leaves the model untouched, and the
// demo user simply has no registry row — the pre-#26 behaviour, minus the
// non-uuid claim.

import type {
  EnrichedAggregateIR,
  EnrichedSubdomainIR,
  ExprIR,
  FieldIR,
  SeedIR,
  SystemIR,
} from "../types/loom-ir.js";
import {
  DEMO_OTHER_TENANT_ID,
  DEMO_OTHER_USER,
  DEMO_TENANT_DATASET,
  DEMO_TENANT_ID,
  demoRoleEmail,
  demoTenantClaim,
  hasOnlyLiveBackends,
} from "../util/demo-tenant.js";
import { membershipAggregateOf } from "../util/membership-aggregate.js";
import { catalogueRoleNames } from "../util/role-names.js";
import { isRegistry } from "../util/tenancy-registry.js";
import { tenantFieldName } from "../util/tenant-field.js";

export function applyDemoTenantSeed(m: EnrichedSubdomainIR, sys: SystemIR): EnrichedSubdomainIR {
  if (!demoTenantClaim(sys) || !sys.tenancy) return m;
  return {
    ...m,
    contexts: m.contexts.map((ctx) => {
      // Replaced, never appended to: enriching an enriched model changes nothing.
      const own = ctx.seeds.filter((s) => s.dataset !== DEMO_TENANT_DATASET);
      const c = withDemoInvites({ ...ctx, seeds: own }, sys);
      const registry = c.aggregates.find((a) => isRegistry(sys.tenancy, c.name, a.name));
      if (!registry || !registryOnPostgres(c.name, sys)) return c;
      const seed = demoTenantSeed(registry, hasOnlyLiveBackends(sys));
      return seed ? { ...c, seeds: [...c.seeds, { ...seed, context: c.name }] } : c;
    }),
  };
}

/** One pending invite per catalogue role into the demo tenant, on the context
 *  that holds the membership aggregate: the dev realm's `demo-role-<role>` user
 *  binds it on first sign-in.  Added only when the aggregate needs nothing
 *  beyond what the invite fills. */
function withDemoInvites(
  c: EnrichedSubdomainIR["contexts"][number],
  sys: SystemIR,
): EnrichedSubdomainIR["contexts"][number] {
  const membership = membershipAggregateOf(sys);
  const roles = catalogueRoleNames(sys);
  if (!membership || membership.context.name !== c.name || roles.length === 0) return c;
  if (!registryOnPostgres(c.name, sys)) return c;
  const agg = c.aggregates.find((a) => a.name === membership.aggregate.name);
  const filled = new Set([
    "role",
    "name",
    "email",
    "invitedAt",
    "status",
    ...(agg ? [tenantFieldName(agg)] : []),
    "rowVersion",
  ]);
  if (
    !agg ||
    agg.fields.some((f) => !f.optional && f.type.kind !== "optional" && !filled.has(f.name))
  )
    return c;
  const status = agg.fields.find((f) => f.name === "status")?.type;
  if (status?.kind !== "enum") return c;
  // The other dev users take the first role, the one a `role` claim of theirs
  // carries in a system without a membership.
  const first = roles[0]!;
  const invites = [
    ...roles.map((role) => ({ tenant: DEMO_TENANT_ID, role, email: demoRoleEmail(role) })),
    { tenant: DEMO_TENANT_ID, role: first, email: "demo@example.com" },
    { tenant: DEMO_TENANT_ID, role: first, email: "demo-admin@example.com" },
    ...(hasOnlyLiveBackends(sys)
      ? [{ tenant: DEMO_OTHER_TENANT_ID, role: first, email: `${DEMO_OTHER_USER}@example.com` }]
      : []),
  ];
  const rows = invites.map(({ tenant, role, email }, i) => ({
    aggregate: agg.name,
    fields: [
      { name: "id", value: lit("string", demoInviteId(i)) },
      { name: tenantFieldName(agg), value: lit("string", tenant) },
      { name: "role", value: lit("string", role) },
      { name: "name", value: lit("string", role) },
      { name: "email", value: lit("string", email) },
      { name: "invitedAt", value: lit("now", "now") },
      { name: "status", value: lit("string", "invited") },
    ],
  }));
  return {
    ...c,
    seeds: [...c.seeds, { dataset: DEMO_TENANT_DATASET, path: "raw", rows, context: c.name }],
  };
}

/** A fixed, obviously synthetic id per seeded invite. */
function demoInviteId(i: number): string {
  return `00000000-0000-4000-8000-0000000de${String(i + 1).padStart(3, "0")}`;
}

/** The registry context's `state` dataSource is backed by Postgres — the raw
 *  seed path renders Postgres SQL. */
function registryOnPostgres(contextName: string, sys: SystemIR): boolean {
  const ds = sys.dataSources.find((d) => d.contextName === contextName && d.kind === "state");
  if (!ds) return false;
  return sys.storages.find((s) => s.name === ds.storageName)?.type === "postgres";
}

function demoTenantSeed(
  registry: EnrichedAggregateIR,
  /** Seed the second demo tenant beside the first. */
  second: boolean,
): Omit<SeedIR, "context"> | undefined {
  if (registry.isAbstract || registry.extendsAggregate) return undefined;
  if (registry.persistedAs === "eventLog") return undefined;
  if (registry.savingShape && registry.savingShape !== "relational") return undefined;
  const rows: SeedIR["rows"] = [];
  const tenants = [{ id: DEMO_TENANT_ID, label: "Demo" }];
  if (second) tenants.push({ id: DEMO_OTHER_TENANT_ID, label: "Other" });
  for (const tenant of tenants) {
    const fields: SeedIR["rows"][number]["fields"] = [
      { name: "id", value: lit("string", tenant.id) },
    ];
    for (const f of registry.fields) {
      if (f.optional || f.type.kind === "optional") continue;
      const value = demoValue(f, `${tenant.label} ${registry.name}`);
      if (!value) return undefined;
      fields.push({ name: f.name, value });
    }
    rows.push({ aggregate: registry.name, fields });
  }
  return { dataset: DEMO_TENANT_DATASET, path: "raw", rows };
}

/** A raw-literal value for one required registry column, or `undefined` when
 *  the column's type has no obvious synthetic value. */
function demoValue(f: FieldIR, label: string): ExprIR | undefined {
  const t = f.type;
  if (t.kind !== "primitive") return undefined;
  switch (t.name) {
    case "string":
      return lit("string", label);
    case "int":
    case "long":
    case "decimal":
    case "money":
      return lit(t.name, "0");
    case "bool":
      return lit("bool", "false");
    case "datetime":
      return lit("now", "now");
    case "guid":
      return lit("string", "00000000-0000-0000-0000-000000000000");
    default:
      return undefined;
  }
}

function lit(kind: Extract<ExprIR, { kind: "literal" }>["lit"], value: string): ExprIR {
  return { kind: "literal", lit: kind, value };
}
