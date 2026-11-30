# Cross-backend probe: tenancy `ignoring`, timer principal, event tenant

All behaviour claims are READ of generated output under spike/out/base-<plat>/ (not executed). Generation itself was RAN; all four exited 0 (0 errors, 2 warnings each; the NightRun "no code path can create" warning is the one printed).

## Commands run
```
cd /home/user/Loc
for p in dotnet java python elixir; do
  sed "s/platform: node/platform: $p/" spike/models/base.ddd > spike/models/base-$p.ddd
  node bin/cli.js generate system spike/models/base-$p.ddd -o spike/out/base-$p
done
# exit 0 for all four; dotnet 137 files, java 129, python 68, elixir 120
```
Paths below are relative to spike/out/base-<plat>/d (java: d/src/main/java/com/loom/d = JAVA).

## Q1: `ignoring tenantOwned` drops the WHOLE filter (all four)
The normal filter is ONE combined predicate (clerk: tenant AND createdBy=me | boss: tenant | other: tenant), registered under the `tenantOwned` capability. Ignoring removes that whole predicate; no `tenantId == org` floor survives, so the read is cross-tenant and all-creators.

| backend | behaviour | evidence |
|---|---|---|
| dotnet | Whole filter dropped. Single named EF filter "Filter1" is the full level ladder; ignoring maps `tenantOwned` -> "Filter1" and calls `IgnoreQueryFilters(["Filter1"])`. Normal: `(role=="clerk" && TenantId==OperatingOrg && CreatedBy==Id) \|\| (role=="boss" && TenantId==OperatingOrg) \|\| (role!=clerk && role!=boss && TenantId==OperatingOrg)` | filter: Infrastructure/Persistence/AppDbContext.cs:105; ignore: Infrastructure/Repositories/InvoiceRepository.cs:110-120; call: Application/Workflows/NightlyStartNightTickHandler.cs:40 (`FilterBypass.Bypass("tenantOwned")`); spec has only `Owing`: Domain/Invoices/FindAllByOwingIgnoringTenantOwnedSpec.cs:14 |
| java | Whole filter dropped. Hibernate `@Filter Invoice_tenantOwned` carries the same ladder; the ignoring finder does `disableFilter("Invoice_tenantOwned")`, queries `InvoiceCriteria.Owing()`, re-enables in finally. Separate `Invoice_writeScope` (`tenant_id = :org`) is off by default and only enabled in getById, so it does NOT apply to this read | features/invoices/Invoice.java:42 (filter), :43 (writeScope); features/invoices/InvoiceRepositoryImpl.java:133-141 (ignoring), :54-59 (writeScope only in getById) |
| python | Whole filter dropped: `execution_options(ignoring=frozenset({"tenantOwned"}))`; `_invoice_scope` skips the entire `with_loader_criteria` when `_bypassed("tenantOwned")`. Normal: `or_(and_(role=="clerk", tenant_id==org, created_by==id), and_(role=="boss", tenant_id==org), and_(other, tenant_id==org))`; no principal -> `false()` | db/repositories/invoice_repository.py:63; db/read_scope.py:24-34 (bypass at :28, normal at :32, fail-closed `false()` at :30) |
| elixir | Whole filter dropped: `skip_filters: [:tenant_owned]`; `Repo.prepare_query` skips that key, and `__filters__` has only `{:tenant_owned, true}`, so nothing is left. No principal is needed (the `principal!` raise is only reached for a non-skipped filter). Normal predicate is the same 3-arm ladder | workflow call: lib/d/billing/workflows/nightly/start_night_tick.ex:20; filter: lib/d/billing/invoice.ex:33-37; skip logic: lib/d/repo.ex:41-45, :54-56, :58-63 |

Conclusion: on all four backends `ignoring tenantOwned` is a bypass of the whole `tenantOwned` predicate (floor AND `own` createdBy reach AND role ladder), not just the `tenantId == org` floor. The reach rules are not a separate filter, so they cannot be kept.

## Q2: timer `Invoice.create(...)` with no principal
Dispatch: no timer sets a principal or frame on any backend.

| backend | behaviour | evidence |
|---|---|---|
| dotnet | Throws. Hangfire job `NightlyTimerJob` calls `_events.DispatchAsync(new NightTick(...))` with no `RequestContext` (ambient `RequestContext.Current` is null; only RequestContextMiddleware and `EnterEventOrigin` open one). The stamp interceptor does `RequestContext.Current!.CurrentUser!.OperatingOrg`, a `NullReferenceException` (null-forgiving) on `Added`; with a principal whose OperatingOrg is empty it throws `ForbiddenException`. It never persists a blank tenant. The `Modified` branch (the earlier `o.bump()` saves) also dereferences `RequestContext.Current!` at AuditableInterceptor.cs:51, so it throws even before the create. In-process dispatcher with `IsolateReactorFailures` defaulting true logs `reactor_failed` and swallows | Infrastructure/Scheduling/TimerScheduler.cs:34; Infrastructure/Persistence/AuditableInterceptor.cs:42-47 (Added), :51 (Modified); Auth/User.cs:44 ("No origin (a timer tick) => an empty tenant"); Domain/Common/RequestContext.cs:21-25 (Current null outside a flow); Infrastructure/Events/InProcessDispatcher:39-53 |
| java | Persists NULL tenant -> DB NOT NULL violation (fail-closed by accident, not by a check). `@PrePersist _stampOnCreate` does `if (currentUser == null) return;`, silently skipping the stamp; `tenant_id` is `TEXT NOT NULL` so the insert fails. `NightlyTimerJob` publishes NightTick with no principal. `RequestContext.openChild()` is a no-op outside a request and never binds a principal | features/invoices/Invoice.java:134-141; resources/db/migration/V20260101000000.1__Core_Initial.sql:9; NightlyTimerJob.java:24; config/RequestContext.java:83-88; application/workflows/BillingDispatcher.java:45 |
| python | **Persists tenant_id = `""` and succeeds (silent).** `Invoice.create()` initialises `tenant_id=""`, `created_by=""`. The workflow's stamp is guarded: `if (__principal := ambient_principal()) is not None: inv._stamp_on_create(...)`; with no principal the stamp is skipped, and the Forbidden check inside `_stamp_on_create` is never reached. Column is `Text` with no NOT NULL/CHECK, so `save()` upserts a row with an empty tenant, readable by no tenant-scoped principal (orphan row). Timer opens a bare session and dispatches with no `current_user_var` set | domain/invoice.py:113-124 (create), :84-89 (stamp + Forbidden); dispatch.py:47-49; db/schema.py:22; scheduling.py:50-52 |
| elixir | Refuses (clean). `D.Billing.create_invoice(attrs)` delegates to `InvoiceRepository.insert(attrs, current_user \\ nil)`; nil user -> `{:error, {:forbidden, "...no operating organization..."}}`; the workflow `else err -> throw(err)` rolls the whole reaction transaction back, including the earlier bump writes. Oban worker dispatches NightTick with no principal | lib/d/billing/invoice_repository.ex:67-71; start_night_tick.ex:30 and :43-45; lib/d/scheduler/nightly_worker.ex:36-37 |

## Q3: event tenant for (a) `emit Swept`, (b) `o.bump()` on a foreign-tenant row, (c) `p.reprice()` on crossTenant Plan
"Row tenant" = wrapping the dispatch in the row's tenant as event origin (node: `runInRowTenant`). There is no outbox/channel in this model (no `channel`), so "tenant" here is the ambient event-origin frame at dispatch (what an outbox row or CloudEvents envelope would capture). Origin capture helpers exist on every backend (`current_event_origin`, `EventOrigin`).

| backend | (a) emit Swept | (b) Bumped on foreign-tenant row | (c) PlanRepriced (crossTenant) | row-tenant mechanism? |
|---|---|---|---|---|
| dotnet | Dispatched straight via `_events.DispatchAsync` after the transaction; no origin wrapper, so ambient origin = whatever the frame is (none in a timer, null origin) | Row tenant applied. Repo `SaveAsync` computes `__rowTenant = Convert.ToString(aggregate.TenantId)`; if it differs from the ambient origin tenant it wraps both `RecordDurableAsync` and the post-save dispatch in `User.EnterEventOrigin(new EventOrigin(rowTenant, ambient?.CausedBy))`, a system-principal frame of the ROW tenant | No origin/frame: PlanRepository saves and dispatches with plain `RecordDurableAsync`/`DomainEventDeferral.DispatchAsync` (no tenant, as expected for crossTenant) | YES: InvoiceRepository `__rowOrigin` + `EnterEventOrigin` (analogue of node `runInRowTenant`) |
| java | `events.publishEvent(__e)` plain, no origin wrapper | **Not published at all in the workflow.** Only `inv` has a pullEvents/publish block (line 53). `o` and `p` are only `repository.save(...)`d and their raised events are never pulled/published (silent drop). The row-tenant wrapper exists only in InvoiceService.publishEvents (HTTP op path) and for `inv` in the workflow | Same: Plan events never pulled/published in the workflow. PlanService.publishEvents publishes plainly (no wrapper) on the HTTP path | YES, but only at: `CurrentUserAccessor.runAsEventOrigin(new EventOrigin(rowTenant, causedBy), ...)` in InvoiceService.publishEvents and in the workflow for `inv` |
| python | `await events.dispatch(ev)` plain, outside any tenant frame (timer has no principal -> origin None) | Row tenant applied: `InvoiceRepository.save` does `with row_tenant_frame(aggregate.tenant_id): await self._events.dispatch(event)` (no-op if same tenant) | Plain `await self._events.dispatch(event)`, no frame | YES: `row_tenant_frame` (auth/user.py:137-148) used by invoice_repository only |
| elixir | `D.Billing.Dispatcher.dispatch(%Swept{})` plain; no origin | Row tenant applied: `DWeb.Auth.in_row_tenant(record.tenant_id, fn -> AfterCommit.dispatch(Bumped) end)` in both `bump_invoice` and the workflow's staged `__apply_bump_invoice` after-save. NB: unreachable in this model's timer, since the create refusal throws and rolls everything back | Plain `AfterCommit.dispatch(PlanRepriced)`, no wrapper | YES: `DWeb.Auth.in_row_tenant/2` |

Evidence (file:line):
- dotnet: (a) Application/Workflows/NightlyStartNightTickHandler.cs:47,57-58; (b) Infrastructure/Repositories/InvoiceRepository.cs:70-86 (`__ambientRowOrigin` :71, `__rowTenant` :72, `__rowOrigin` :73-75, `EnterEventOrigin` :77 and :83); (c) Infrastructure/Repositories/PlanRepository.cs:63-71; origin type: Auth/EventOrigin.cs:11-15, Auth/User.cs:28-34, :56-62.
- java: (a) application/workflows/BillingDispatcher.java:46,55; (b)(c) same file :41-44, :48-51 (no pull/publish) vs :53 (only `inv`); wrapper in features/invoices/InvoiceService.java:73-83; plans: features/plans/PlanService.java:68-72; origin: auth/CurrentUserAccessor.java:42-62.
- python: (a) dispatch.py:42,51-52; (b) db/repositories/invoice_repository.py:99-103; (c) db/repositories/plan_repository.py:86-88; helper auth/user.py:79-92 (`current_event_origin`), :119-148.
- elixir: (a) lib/d/billing/workflows/nightly/start_night_tick.ex:41; (b) lib/d/billing.ex:63, :80; (c) lib/d/billing.ex:159, :175; helper lib/d_web/auth.ex:301-316, :346-380.

Cross-cutting notes
- A timer-raised event with no principal has null origin (origin tenant None) on all four; every `system_principal_for(nil)` gives an empty tenant "which matches no tenant-owned row" (dotnet Auth/User.cs:42-44, java auth/User.java:40-44, python auth/user.py:95-110, elixir d_web/auth.ex:326-338).
- Row-tenant framing is applied only to events raised through a tenant-owned aggregate's repository save/publish path. crossTenant Plan events and workflow-level `emit` are never row-framed.
- Divergences worth fixing: python silently persists `tenant_id=""` (dotnet/java/elixir fail); java never publishes events raised by `o.bump()` / `p.reprice()` inside the workflow.
