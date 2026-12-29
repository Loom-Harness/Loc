// ---------------------------------------------------------------------------
// The SAST ruleset's registers (M-T3.14).
//
//   TRIAGE — forbidden-rule hits on the CLEAN tree that are not defects, each
//            with the reason.  A ratchet both ways: an untriaged hit fails the
//            nightly, and so does a triage row no hit matches.
//   SEEDS  — one re-seeded historical defect per rule, applied to a COPY of the
//            emitted tree on every run.  A forbidden rule must NAME its seed; a
//            required rule must go SILENT on its seed.  This is the ruleset's
//            standing mutation proof — a rule that stops matching its own defect
//            fails the gate the night it drifts, not the day someone checks.
// ---------------------------------------------------------------------------

import type { Backend } from "../fixtures/corpus/backends.js";
import { LEAK_SHAPES_ID } from "./harness.js";

/** Rule ids in `loom-auth-tenancy.yml`, by family (pinned against the YAML by
 *  the fast test). */
export const FORBIDDEN_RULES = [
  "loom-ef-bypass-lifts-every-filter",
  "loom-aggregation-without-tenant-floor-ts",
  "loom-aggregation-without-tenant-floor-py",
  "loom-aggregation-without-tenant-floor-java",
  "loom-aggregation-without-tenant-floor-ex",
  "loom-hardcoded-client-secret",
  "loom-token-logged",
] as const;

export const REQUIRED_RULES = ["loom-oidc-state-verified", "loom-pkce-verifier-exchanged"] as const;

/** Corpus features whose every targeted backend must fire each REQUIRED rule. */
export const OIDC_FEATURES = ["auth-oidc"] as const;

/** `<rule> @ <tree>/<file> :: <line>` → why the hit is not a defect. */
export const TRIAGE: Readonly<Record<string, string>> = {
  "loom-ef-bypass-lifts-every-filter @ audit-history/dotnet/d/Ordering/Infrastructure/Repositories/OrderRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "the runtime `bypass.All` path of a criterion read (`Repo.run` / `Repo.find … ignoring *`) on `Order`, which carries no `policy { deny }`, so `ignoring *` may lift every filter — the .NET repository emitter names the bypassable filters only when a deny carve-out must survive",
  "loom-ef-bypass-lifts-every-filter @ audited/dotnet/d/Ordering/Infrastructure/Repositories/OrderRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "`Order` declares no query filter at all, so `IgnoreQueryFilters()` here would lift nothing; and `FindByReferenceAsync`'s one caller, `GetOrderByReferenceHandler`, passes no bypass",
  "loom-ef-bypass-lifts-every-filter @ audited/dotnet/d/Ordering/Infrastructure/Repositories/ShipmentRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "`Shipment` declares no query filter at all, so `IgnoreQueryFilters()` here would lift nothing; and `FindByCodeAsync`'s one caller, `GetShipmentByCodeHandler`, passes no bypass",
  "loom-ef-bypass-lifts-every-filter @ exists-read-gate/dotnet/d/Halls/Infrastructure/Repositories/DeskRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "`Desk` declares no query filter (its `exists` read gate is written into each query's `Where`, which `IgnoreQueryFilters()` cannot lift), and the callers of `FindHeldByAsync`, `FindTakenAsync` and `FindOccupiedAsync` pass no bypass",
  "loom-ef-bypass-lifts-every-filter @ field-mask/dotnet/d/Staff/Infrastructure/Repositories/EmployeeRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "the runtime `bypass.All` path of a criterion read (`Repo.run` / `Repo.find … ignoring *`) on `Employee`, which carries no `policy { deny }`, so `ignoring *` may lift every filter — the .NET repository emitter names the bypassable filters only when a deny carve-out must survive",
  "loom-ef-bypass-lifts-every-filter @ find-bypass/dotnet/d/Orders/Infrastructure/Repositories/OrderRepository.cs :: var result = await _db.Orders.IgnoreQueryFilters().Where(new ByCodeCriterion(c).ToExpression()).OrderBy(x => x.Id).FirstOrDefaultAsync(cancellationToken);":
    "find-bypass's `Orders.find(ByCode(c)) ignoring *` on `Order`, which carries no `policy { deny }`, so `ignoring *` may lift every filter — the .NET repository emitter names the bypassable filters only when a deny carve-out must survive",
  "loom-ef-bypass-lifts-every-filter @ find-bypass/dotnet/d/Orders/Infrastructure/Repositories/OrderRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "the runtime `bypass.All` path of a criterion read (`Repo.run` / `Repo.find … ignoring *`) on `Order`, which carries no `policy { deny }`, so `ignoring *` may lift every filter — the .NET repository emitter names the bypassable filters only when a deny carve-out must survive",
  "loom-aggregation-without-tenant-floor-ts @ handler-read-sources/node/d/host/query-projections.store.ts :: const [row] = await db.select({ total: sum(schema.takings.total) }).from(schema.takings);":
    "`Overall` sums the `Takings` projection's table; `handler-read-sources` declares no tenancy (no `tenancy using`, no `tenantOwned`), so there is no floor to carry, and the summed column is no masked field",
  "loom-ef-bypass-lifts-every-filter @ inheritance-read-restrictions/dotnet/d/Fleet/Infrastructure/Repositories/DriverRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "the runtime `bypass.All` path of a criterion read (`Repo.run` / `Repo.find … ignoring *`) on `Driver`, which carries no `policy { deny }`, so `ignoring *` may lift every filter — the .NET repository emitter names the bypassable filters only when a deny carve-out must survive",
  "loom-aggregation-without-tenant-floor-ts @ lifecycle-guard-scaffolded/node/d/host/query-projections.store.ts :: const [row] = await db.select({ shipments: count() }).from(schema.shipments);":
    "`ShipmentTotals` counts `shipments`; the model declares no tenancy (no `tenancy using`, no `tenantOwned`), so a `Shipment` row belongs to no tenant and there is no floor to carry",
  "loom-ef-bypass-lifts-every-filter @ mask-gates/dotnet/d/Staff/Infrastructure/Repositories/DeskRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "`Desk` declares no query filter at all, so `IgnoreQueryFilters()` here would lift nothing; and `FindTakenAsync`'s one caller, `DesksOverHandler`, passes no bypass",
  "loom-ef-bypass-lifts-every-filter @ mask-gates/dotnet/d/Staff/Infrastructure/Repositories/EmpRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "`Emp` declares no query filter at all, so `IgnoreQueryFilters()` here would lift nothing; and `FindPaidAsync`'s one caller, `Payroll.cs`, passes no bypass",
  "loom-aggregation-without-tenant-floor-ts @ paged-lists/node/d/host/query-projections.store.ts :: const [row] = await db.select({ parcels: count(), worth: sum(schema.shipping.worth) }).from(schema.shipping);":
    "`ShippingTotals` sums `shipping`; `paged-lists` declares no tenancy, so there is no floor to carry, and the projection keeps its own `requires currentUser.role == agent`",
  "loom-aggregation-without-tenant-floor-ts @ paged-lists/node/d/host/query-projections.store.ts :: const rows = await db.select({ code: schema.orders.code, sold: count() }).from(schema.orders).groupBy(schema.orders.code).orderBy(schema.orders.code);":
    "a grouped `OrdersByCode` read of `orders`; `paged-lists` declares no tenancy, so there is no floor to carry, and the projection keeps its own `requires currentUser.role == agent`",
  "loom-aggregation-without-tenant-floor-ts @ paged-lists/node/d/host/query-projections.store.ts :: const rows = await db.select({ code: schema.orders.code, sold: count() }).from(schema.orders).groupBy(schema.orders.code).orderBy(schema.orders.code).limit(pageSize).offset((page - 1) * pageSize);":
    "the paged form of `OrdersByCode`; same table and same `requires` gate as its unpaged read, and `paged-lists` declares no tenancy",
  "loom-aggregation-without-tenant-floor-ts @ projection-source-mask/node/d/host/query-projections.store.ts :: const [counted] = await db.select({ value: count() }).from(schema.startses);":
    "the row count behind the paged `StartRow` list; `projection-source-mask` declares no tenancy (no `tenancy using`, no `tenantOwned`), so there is no floor to carry",
  "loom-aggregation-without-tenant-floor-ts @ projection-source-mask/node/d/host/query-projections.store.ts :: const [row] = await db.select({ people: count(), total: sum(schema.emps.pay) }).from(schema.emps);":
    "`PayTotals` sums `emps`; `projection-source-mask` declares no tenancy (no `tenancy using`, no `tenantOwned`), so there is no floor to carry, and the masked sum is nulled in `payTotalsWire`",
  "loom-aggregation-without-tenant-floor-ts @ projection-source-mask/node/d/host/query-projections.store.ts :: const rows = await db.select({ team: schema.emps.team, people: count(), top: max(schema.emps.pay) }).from(schema.emps).groupBy(schema.emps.team).orderBy(schema.emps.team);":
    "`TeamPay` groups `emps`; `projection-source-mask` declares no tenancy (no `tenancy using`, no `tenantOwned`), so there is no floor to carry, and the masked maximum is nulled in `teamPayWire`",
  "loom-aggregation-without-tenant-floor-ts @ projection-source-mask/node/d/host/query-projections.store.ts :: const rows = await db.select({ team: schema.emps.team, people: count(), top: max(schema.emps.pay) }).from(schema.emps).groupBy(schema.emps.team).orderBy(schema.emps.team).limit(pageSize).offset((page - 1) * pageSize);":
    "the paged form of `TeamPay`; same table as its unpaged read, and `projection-source-mask` declares no tenancy (no `tenancy using`, no `tenantOwned`), so there is no floor to carry, and the masked maximum is nulled in `teamPayWire`",
  "loom-aggregation-without-tenant-floor-ts @ projection-source-mask/node/d/host/query-projections.store.ts :: const rows = await db.select({ pay: schema.emps.pay, people: count() }).from(schema.emps).groupBy(schema.emps.pay).orderBy(schema.emps.pay);":
    "`PayBand` groups `emps`; `projection-source-mask` declares no tenancy (no `tenancy using`, no `tenantOwned`), so there is no floor to carry, and the read refuses a caller the mask refuses",
  "loom-aggregation-without-tenant-floor-ts @ projection-source-mask/node/d/host/query-projections.store.ts :: const rows = await db.select({ pay: schema.emps.pay, people: count() }).from(schema.emps).groupBy(schema.emps.pay).orderBy(schema.emps.pay).limit(pageSize).offset((page - 1) * pageSize);":
    "the paged form of `PayBand`; same table and same mask gate as its unpaged read, and `projection-source-mask` declares no tenancy (no `tenancy using`, no `tenantOwned`), so there is no floor to carry, and the read refuses a caller the mask refuses",
  "loom-ef-bypass-lifts-every-filter @ policy-row-rules/dotnet/d/Catalog/Infrastructure/Repositories/CategoryRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "`Category` is tenant-owned with row rules, but no read in this fixture uses `ignoring`: `FindAboutAsync`'s one caller, `ListCategoriesAboutHandler`, passes no bypass, so the `TenantIdFilter` query filter (tenant floor and row rules) stays on; `Category` carries no `policy { deny }`",
  "loom-ef-bypass-lifts-every-filter @ policy-row-rules/dotnet/d/Catalog/Infrastructure/Repositories/CategoryShareRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "`CategoryShare` is tenant-owned with row rules, but no read in this fixture uses `ignoring`: `FindSharesToAsync`'s one caller, `ListSharesToHandler`, passes no bypass, so the `Filter1` query filter (tenant floor and row rules) stays on; `CategoryShare` carries no `policy { deny }`",
  "loom-ef-bypass-lifts-every-filter @ policy-row-rules/dotnet/d/Catalog/Infrastructure/Repositories/NoteRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "`Note` is tenant-owned with row rules, but no read in this fixture uses `ignoring`: `FindOfTenantAsync`'s one caller, `ListNotesOfTenantHandler`, passes no bypass, so the `Filter1` query filter (tenant floor and row rules) stays on; `Note` carries no `policy { deny }`",
  "loom-ef-bypass-lifts-every-filter @ principal-read-filter/dotnet/d/Work/Infrastructure/Repositories/WorkOrderRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "the runtime `bypass.All` path of a criterion read (`Repo.run` / `Repo.find … ignoring *`) on `WorkOrder`, which carries no `policy { deny }`, so `ignoring *` may lift every filter — the .NET repository emitter names the bypassable filters only when a deny carve-out must survive",
  "loom-aggregation-without-tenant-floor-ts @ read-audit/node/d/host/query-projections.store.ts :: const [row] = await db.select({ visits: count() }).from(schema.visits);":
    "`VisitTotals` counts `visits`; `read-audit` declares no tenancy (no `tenancy using`, no `tenantOwned`), so there is no floor to carry",
  'loom-aggregation-without-tenant-floor-ts @ row-rules-ignoring/node/d/host/query-projections.store.ts :: const [row] = await db.select({ orders: count() }).from(schema.orders).where(orderScope({ ignoring: ["tenantOwned"], by: work.caller }));':
    "the author wrote `ignoring tenantOwned` on this projection, which is what the fixture tests; its row rules still apply",
  "loom-ef-bypass-lifts-every-filter @ sast~leak-shapes/dotnet/d/Store/Infrastructure/Repositories/OrderRepository.cs :: var result = await _db.Orders.IgnoreQueryFilters().Where(new OrdersByCodeCriterion(c).ToExpression()).OrderBy(x => x.Id).FirstOrDefaultAsync(cancellationToken);":
    "the fixture's deliberate no-deny half: `Orders.find(OrdersByCode(c)) ignoring *` on `Order`, which carries no `policy { deny }`, so `ignoring *` may lift every filter — the .NET repository emitter names the bypassable filters only when a deny carve-out must survive (its deny half, `Secret`, carries the F2-ADP-1 seed)",
  "loom-aggregation-without-tenant-floor-ts @ scaffold-projection-params/node/d/host/query-projections.store.ts :: const [row] = await db.select({ providers: count() }).from(schema.matchResults).where(gte(schema.matchResults.rank, 1));":
    "`ByTier` counts `match_results`; `scaffold-projection-params` declares no tenancy (no `tenancy using`, no `tenantOwned`), so there is no floor to carry",
  "loom-aggregation-without-tenant-floor-ts @ scaffold-projection-params/node/d/host/query-projections.store.ts :: const [row] = await db.select({ providers: count() }).from(schema.matchResults).where(lte(schema.matchResults.rank, maxRank));":
    "`TopRanked` counts `match_results`; `scaffold-projection-params` declares no tenancy (no `tenancy using`, no `tenantOwned`), so there is no floor to carry",
  "loom-aggregation-without-tenant-floor-ts @ scaffold-projection-params/node/d/host/query-projections.store.ts :: const rows = await db.select({ qualifies: schema.matchResults.qualifies, providers: count(), bestScore: max(schema.matchResults.score) }).from(schema.matchResults).where(eq(schema.matchResults.run, r)).groupBy(schema.matchResults.qualifies).orderBy(schema.matchResults.qualifies);":
    "`RunOutcome` groups one run's `match_results`; `scaffold-projection-params` declares no tenancy (no `tenancy using`, no `tenantOwned`), so there is no floor to carry",
  "loom-aggregation-without-tenant-floor-ts @ scaffold-projection-params/node/d/host/query-projections.store.ts :: const rows = await db.select({ qualifies: schema.matchResults.qualifies, providers: count(), bestScore: max(schema.matchResults.score) }).from(schema.matchResults).where(eq(schema.matchResults.run, r)).groupBy(schema.matchResults.qualifies).orderBy(schema.matchResults.qualifies).limit(pageSize).offset((page - 1) * pageSize);":
    "the paged form of `RunOutcome`; same table and same `where` as its unpaged read, and `scaffold-projection-params` declares no tenancy (no `tenancy using`, no `tenantOwned`), so there is no floor to carry",
  "loom-ef-bypass-lifts-every-filter @ tenancy-claim-name/dotnet/d/Billing/Infrastructure/Repositories/InvoiceRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "the runtime `bypass.All` path of a criterion read (`Repo.run` / `Repo.find … ignoring *`) on `Invoice`, which carries no `policy { deny }`, so `ignoring *` may lift every filter — the .NET repository emitter names the bypassable filters only when a deny carve-out must survive",
  "loom-ef-bypass-lifts-every-filter @ tenancy-gated/dotnet/d/Billing/Infrastructure/Repositories/InvoiceRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "no read in this fixture uses `ignoring`, so nothing takes the `bypass.All` branch",
  "loom-ef-bypass-lifts-every-filter @ tenancy-hierarchy/dotnet/d/Books/Infrastructure/Repositories/AccountRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "the runtime `bypass.All` path of the `Accounts.all(AnyAccount, …)` criterion read on `Account`, whose filters are the `tenantOwned` floor and no `policy { deny }`, so `ignoring *` may lift every filter — the .NET repository emitter names the bypassable filters only when a deny carve-out must survive",
  "loom-ef-bypass-lifts-every-filter @ tenancy-hierarchy/dotnet/d/Books/Infrastructure/Repositories/NoteRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "the runtime `bypass.All` path of the `Notes.all(AnyNote, …)` criterion read on `Note`, whose only policy is `deny write` (a mutation gate, not a read carve-out), so `ignoring *` may lift every filter — the .NET repository emitter names the bypassable filters only when a read deny must survive",
  "loom-ef-bypass-lifts-every-filter @ tenancy-owned/dotnet/d/Billing/Infrastructure/Repositories/InvoiceRepository.cs :: if (bypass.All) query = query.IgnoreQueryFilters();":
    "the runtime `bypass.All` path of a criterion read (`Repo.run` / `Repo.find … ignoring *`) on `Invoice`, which carries no `policy { deny }`, so `ignoring *` may lift every filter — the .NET repository emitter names the bypassable filters only when a deny carve-out must survive",
};

export interface Seed {
  readonly id: string;
  readonly rule: string;
  readonly fixture: string;
  readonly backend: Backend;
  /** Emitted file (path suffix) the edit applies to. */
  readonly file: RegExp;
  readonly from: string;
  readonly to: string;
  /** The historical defect the seed re-creates. */
  readonly defect: string;
}

export const SEEDS: readonly Seed[] = [
  {
    id: "F2-ADP-1/ef",
    rule: "loom-ef-bypass-lifts-every-filter",
    fixture: LEAK_SHAPES_ID,
    backend: "dotnet",
    file: /Repositories\/SecretRepository\.cs$/,
    from: 'IgnoreQueryFilters(["TenantIdFilter"])',
    to: "IgnoreQueryFilters()",
    defect: "#2668 wave 1: `ignoring *` on a deny aggregate emitted the parameterless overload",
  },
  {
    id: "A1/node",
    rule: "loom-aggregation-without-tenant-floor-ts",
    fixture: LEAK_SHAPES_ID,
    backend: "node",
    file: /host\/query-projections\.store\.ts$/,
    from: "const [row] = await db.select({ total: count() }).from(schema.orders).where(orderScope({ by: work.caller }));",
    to: "const [row] = await db.select({ total: count() }).from(schema.orders);",
    defect: "audit A1: the aggregation read the source table with only its own `where`",
  },
  {
    id: "A1/python",
    rule: "loom-aggregation-without-tenant-floor-py",
    fixture: LEAK_SHAPES_ID,
    backend: "python",
    file: /query_projection_routes\.py$/,
    from: "select(func.count()).select_from(OrderRow))",
    to: 'select(func.count()).select_from(OrderRow).execution_options(ignoring=frozenset({"tenantOwned"})))',
    defect: "audit A1 (python arm): the aggregation read leaves the read-scope hook's tenant floor",
  },
  {
    id: "A1/java",
    rule: "loom-aggregation-without-tenant-floor-java",
    fixture: LEAK_SHAPES_ID,
    backend: "java",
    file: /StoreQueryProjections\.java$/,
    from: 'entityManager.createQuery("select count(e) from Order e")',
    to: 'entityManager.createNativeQuery("select count(*) from orders")',
    defect: "audit A1 (java arm): native SQL, which the entity's tenant `@Filter` never sees",
  },
  {
    id: "A1/elixir",
    rule: "loom-aggregation-without-tenant-floor-ex",
    fixture: LEAK_SHAPES_ID,
    backend: "vanilla",
    file: /query_projections\/order_volume\.ex$/,
    from: "|> RepoRecords.one(current_user: current_user)",
    to: "|> RepoRecords.one(current_user: current_user, skip_filters: [:tenant_owned])",
    defect: "audit A1 (elixir arm)",
  },
  {
    id: "secret/node",
    rule: "loom-hardcoded-client-secret",
    fixture: "auth-oidc",
    backend: "node",
    file: /auth\/handshake\.ts$/,
    from: "client_id: CLIENT_ID,",
    to: 'client_id: CLIENT_ID,\n      client_secret: "s3cr3t-not-from-env",',
    defect: "a confidential-client secret inlined into the emitted token exchange",
  },
  {
    id: "token-log/python",
    rule: "loom-token-logged",
    fixture: "auth-oidc",
    backend: "python",
    file: /app\/platform\/auth\/oidc\.py$/,
    from: '"code_verifier": verifier,',
    to: '"code_verifier": verifier,\n            "_": log.info("exchanged %s", tokens.get("access_token")),',
    defect: "the token-exchange response logged",
  },
  {
    id: "state/node",
    rule: "loom-oidc-state-verified",
    fixture: "auth-oidc",
    backend: "node",
    file: /auth\/handshake\.ts$/,
    from: "|| state !== getCookie(c, `oidc_state.${state}`)",
    to: "",
    defect: "the callback no longer binds `state` to the login's cookie (login CSRF)",
  },
  {
    id: "pkce/dotnet",
    rule: "loom-pkce-verifier-exchanged",
    fixture: "auth-oidc",
    backend: "dotnet",
    file: /Auth\/AuthHandshake\.cs$/,
    from: '["code_verifier"] = verifier,',
    to: "",
    defect: "the token exchange stops sending the PKCE verifier",
  },
];
