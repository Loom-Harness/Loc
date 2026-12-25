// A `criterion` comparing a column against a NULLABLE value — a
// `currentUser.<claim>` declared `T?`, or a criterion param typed `T?` — on the
// elixir, java and .NET-dapper backends.  The semantics match node's: `==`
// against null is `IS NULL`, `!=` is `IS NOT NULL`, an ordering against null
// matches no row.
//
//  - elixir: a bare `record.col == ^v` RAISES `ArgumentError` ("comparison with
//    nil is forbidden") the moment `v` is nil — Ecto wraps every bare `^v`
//    compared with `==`/`!=`/`<`/… in a nil guard.  So a nullable operand binds
//    through `type(^v, record.col)` (no guard) plus an app-side nil test.
//  - java: JPQL `e.col = :#{…?.claim}` binds `= NULL` for a null value and
//    matches nothing, so a nullable claim carries an actor-present `IS NULL`
//    arm.
//  - dapper: the same `= @v`, plus an id-typed claim / optional id param must
//    bind the id's `.Value` (Dapper cannot bind the id STRUCT).
//
// Also dapper: a predicate over a VALUE-OBJECT LEAF names the flattened
// `<vo>_<leaf>` column the other backends store, but Dapper keeps the whole
// value object in ONE jsonb column — it must read `->>`.
//
// Each criterion is run by a `queryHandler`, which synthesises the repository's
// `findAllBy<Criterion>` read.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string) => `
system X {
  user { id: string  technicianId: Technician id?  boss: Technician id }
  auth { enforcement: opt, oidc { issuer: env("I") clientId: env("C") } }
  subdomain S { context C has handlers {
    valueObject Price { amount: decimal  currency: string }
    aggregate Technician has crud { fullName: string  derived display: string = fullName }
    aggregate WorkOrder has crud { technicianId: Technician id?  priority: int  cost: Price  derived display: string = "wo" }
    criterion Mine of WorkOrder = this.technicianId == currentUser.technicianId
    criterion NotMine of WorkOrder = currentUser.technicianId != this.technicianId
    criterion ByTech(t: Technician id?) of WorkOrder = this.technicianId == t
    criterion Above(p: int?) of WorkOrder = this.priority > p
    criterion Exact(t: Technician id) of WorkOrder = this.technicianId == t
    criterion BossOf of WorkOrder = this.technicianId == currentUser.boss
    criterion Pricey of WorkOrder = this.cost.amount > 100
    criterion InCur(c: string) of WorkOrder = this.cost.currency == c
    query ListMine { }
    queryHandler ListMine(q: ListMine): WorkOrder[] { let r = WorkOrder.all(Mine) return r }
    query ListNotMine { }
    queryHandler ListNotMine(q: ListNotMine): WorkOrder[] { let r = WorkOrder.all(NotMine) return r }
    query ListByTech { t: Technician id? }
    queryHandler ListByTech(q: ListByTech): WorkOrder[] { let r = WorkOrder.all(ByTech(q.t)) return r }
    query ListAbove { p: int? }
    queryHandler ListAbove(q: ListAbove): WorkOrder[] { let r = WorkOrder.all(Above(q.p)) return r }
    query ListExact { t: Technician id }
    queryHandler ListExact(q: ListExact): WorkOrder[] { let r = WorkOrder.all(Exact(q.t)) return r }
    query ListBossOf { }
    queryHandler ListBossOf(q: ListBossOf): WorkOrder[] { let r = WorkOrder.all(BossOf) return r }
    query ListPricey { }
    queryHandler ListPricey(q: ListPricey): WorkOrder[] { let r = WorkOrder.all(Pricey) return r }
    query ListInCur { c: string }
    queryHandler ListInCur(q: ListInCur): WorkOrder[] { let r = WorkOrder.all(InCur(q.c)) return r }
    policy { read WorkOrder requires true }
  } }
  storage p { type: postgres }
  resource r { for: C, kind: state, use: p }
  deployable api { platform: ${platformSource(platform)}, contexts: [C], dataSources: [r], auth: required, port: 3000, serves: none }
}
`;

async function file(platform: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(src(platform));
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return files.get(key!)!;
}

describe("elixir (Ecto) — nullable value operand", () => {
  /** The retrieval module `run(<Criterion>)` reads. */
  const retrieval = (snake: string) => file("elixir", `c/retrievals/work_order_${snake}.ex`);

  it("a nullable claim binds through type/2 and branches on nil (no bare ^nil comparison)", async () => {
    const r = await retrieval("mine");
    expect(r).toContain(
      "where: ((^(not is_nil(current_user) and is_nil(current_user.technician_id)) and is_nil(work_order.technician_id)) or work_order.technician_id == type(^(current_user && current_user.technician_id), work_order.technician_id))",
    );
    expect(r).not.toMatch(/== \^\(current_user && current_user\.technician_id\)/);
  });

  it("!= mirrors to not is_nil; an optional param is null-aware; an ordering is typed, no nil arm", async () => {
    expect(await retrieval("not_mine")).toContain(
      "((^(not is_nil(current_user) and is_nil(current_user.technician_id)) and not is_nil(work_order.technician_id)) or type(^(current_user && current_user.technician_id), work_order.technician_id) != work_order.technician_id)",
    );
    expect(await retrieval("by_tech")).toContain(
      "((^(is_nil(t)) and is_nil(work_order.technician_id)) or work_order.technician_id == type(^t, work_order.technician_id))",
    );
    expect(await retrieval("above")).toContain(
      "where: work_order.priority > type(^p, work_order.priority)",
    );
  });

  it("non-nullable values keep the plain pinned comparison", async () => {
    expect(await retrieval("exact")).toContain("where: work_order.technician_id == ^t)");
    expect(await retrieval("boss_of")).toContain(
      "where: work_order.technician_id == ^(current_user && current_user.boss))",
    );
  });
});

describe("java (JPQL) — nullable value operand", () => {
  const repo = () => file("java", "/WorkOrderJpaRepository.java");
  const criteria = () => file("java", "/WorkOrderCriteria.java");

  it("a nullable claim gets an actor-present IS NULL arm", async () => {
    const r = await repo();
    expect(r).toContain(
      '@Query("select e from WorkOrder e where (e.technicianId = :#{@currentUserAccessor.user()?.technicianId()} or (:#{@currentUserAccessor.user() != null and @currentUserAccessor.user().technicianId() == null} = true and e.technicianId is null)) order by e.id asc")',
    );
    expect(r).toContain(
      '@Query("select e from WorkOrder e where (:#{@currentUserAccessor.user()?.technicianId()} <> e.technicianId or (:#{@currentUserAccessor.user() != null and @currentUserAccessor.user().technicianId() == null} = true and e.technicianId is not null)) order by e.id asc")',
    );
  });

  it("orderings and non-nullable values stay plain", async () => {
    const c = await criteria();
    expect(c).toContain('cb.greaterThan(root.<Integer>get("priority"), p)');
    const exact = c.slice(c.indexOf("Specification<WorkOrder> exact("));
    expect(exact.split("\n")[1]).toContain('cb.equal(root.<TechnicianId>get("technicianId"), t)');
    expect(await repo()).toContain(
      '@Query("select e from WorkOrder e where e.technicianId = :#{@currentUserAccessor.user()?.boss()} order by e.id asc")',
    );
  });

  // An OPTIONAL param: `cb.equal(col, null)` binds `= NULL` and matches no
  // row, so the Specification branches to `IS NULL` like the other backends.
  // An ordering against an optional param stays plain (null matches nothing).
  it("an optional param tests null in the Specification", async () => {
    const c = await criteria();
    const byTech = c.slice(c.indexOf("Specification<WorkOrder> byTech("));
    expect(byTech.split("\n")[1]).toContain(
      'return (root, query, cb) -> (t == null ? cb.isNull(root.<TechnicianId>get("technicianId")) : cb.equal(root.<TechnicianId>get("technicianId"), t));',
    );
    const above = c.slice(c.indexOf("Specification<WorkOrder> above("));
    expect(above.split("\n")[1]).toContain('cb.greaterThan(root.<Integer>get("priority"), p)');
  });
});

describe(".NET dapper — nullable value operand + value-object leaf", () => {
  const repo = () =>
    file("dotnet { persistence: dapper }", "Infrastructure/Repositories/WorkOrderRepository.cs");

  it("a nullable claim / optional param compares null-aware and binds the id's .Value", async () => {
    const r = await repo();
    expect(r).toContain(
      "WHERE (technician_id = @currentUserTechnicianId OR (@currentUserTechnicianId IS NULL AND technician_id IS NULL))",
    );
    expect(r).toContain(
      'parameters.Add("currentUserTechnicianId", RequestContext.Current!.CurrentUser!.TechnicianId?.Value);',
    );
    expect(r).toContain(
      "WHERE (@currentUserTechnicianId <> technician_id OR (@currentUserTechnicianId IS NULL AND technician_id IS NOT NULL))",
    );
    expect(r).toContain("WHERE (technician_id = @t OR (@t IS NULL AND technician_id IS NULL))");
    expect(r).toContain('parameters.Add("t", t?.Value);');
    expect(r).toContain('WHERE (priority > @p) ORDER BY id ASC";');
    expect(r).toContain('parameters.Add("p", p);');
  });

  it("non-nullable values stay plain; a non-optional id claim binds .Value", async () => {
    const r = await repo();
    expect(r).toContain('WHERE (technician_id = @t) ORDER BY id ASC";');
    expect(r).toContain('parameters.Add("t", t.Value);');
    expect(r).toContain('WHERE (technician_id = @currentUserBoss) ORDER BY id ASC";');
    expect(r).toContain(
      'parameters.Add("currentUserBoss", RequestContext.Current!.CurrentUser!.Boss.Value);',
    );
  });
});
