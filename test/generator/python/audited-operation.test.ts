import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Python backend — per-operation `audited` (audit-and-logging.md), the port
// of the node / .NET / Java runtime.  An `audited` public operation emits:
//   - app/db/audit.py — the AuditRecordRow SQLAlchemy history model (jsonb
//     actor/before/after, indexes on (target_type, target_id) +
//     (correlation_id)).
//   - the repository: a `record_audit(...)` helper that stages the row in the
//     request session (same txn as the save), stamped from RequestContext.
//   - the operation's application handler: before/after wire snapshots
//     either side of the mutation + the record_audit call; the record is
//     never on the response.
//   - the `audit_records` table, from the shared MigrationsIR.
//
// Boot-verified via LOOM_PYTHON_BUILD against
// test/e2e/fixtures/python-build/audited-operation.ddd.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = fs.readFileSync(
  path.resolve(here, "../../e2e/fixtures/python-build/audited-operation.ddd"),
  "utf8",
);

async function build(): Promise<Map<string, string>> {
  return generateSystemFiles(FIXTURE);
}

describe("python per-operation audit runtime", () => {
  it("emits the AuditRecordRow history model in app/db/audit.py", async () => {
    const f = (await build()).get("api/app/db/audit.py")!;
    expect(f).toContain("class AuditRecordRow(Base):");
    expect(f).toContain('__tablename__ = "audit_records"');
    expect(f).toContain('Index("audit_records_target_idx", "target_type", "target_id")');
    expect(f).toContain('Index("audit_records_correlation_idx", "correlation_id")');
    expect(f).toContain("audit_id: Mapped[str] = mapped_column(Text, primary_key=True)");
    expect(f).toContain("actor: Mapped[object | None] = mapped_column(JSONB)");
    // Nullable, matching the shared `auditTableShape` — a lifecycle action has
    // one side only (a `create` has no `before`, a `destroy` no `after`).  The
    // writer stores a JSON `null` literal today, but the entity-history READ
    // (docs/audit.md) has to be able to type the side as absent.
    expect(f).toContain("before: Mapped[object | None] = mapped_column(JSONB)");
    expect(f).toContain("after: Mapped[object | None] = mapped_column(JSONB)");
  });

  it("emits the record_audit repository helper staged in the request session", async () => {
    const f = (await build()).get("api/app/db/repositories/order_repository.py")!;
    expect(f).toContain("from app.db.audit import AuditRecordRow");
    expect(f).toContain("from app.obs.log import correlation_id, log, parent_id, scope_id");
    expect(f).toContain("async def record_audit(");
    expect(f).toContain("self._session.add(");
    expect(f).toContain("AuditRecordRow(");
    expect(f).toContain("audit_id=uuid4().hex,");
    expect(f).toContain("at=datetime.now(UTC),");
    expect(f).toContain("correlation_id=correlation_id(),");
    expect(f).toContain("scope_id=scope_id(),");
    expect(f).toContain("parent_id=parent_id(),");
    expect(f).toContain("await self._session.flush()");
    // audit_recorded (debug) announced after the staged add
    expect(f).toContain(
      'log("debug", "audit_recorded", action=action, target=target_type, actor=actor)',
    );
  });

  it("captures before/after around the mutation and records it in the handler", async () => {
    // `api OrderingApi from Ordering` dispatches the cancel route to the
    // scaffolded CancelOrder handler, which owns the load → mutate → save.
    const f = (await build()).get("api/app/application/cancel_order.py")!;
    // Versioning is default-on (M-T3.4): the load is guarded on expected_version.
    const guardAt = f.indexOf(
      "if expected_version is not None and expected_version != o.row_version:",
    );
    // cancel() is a void op → before BEFORE the call, after AFTER save.
    const beforeAt = f.indexOf("__audit_before_0 = orders.to_wire(o)", guardAt);
    const callAt = f.indexOf("o.cancel(", beforeAt);
    const saveAt = f.indexOf("await orders.save(o)", callAt);
    const recordAt = f.indexOf("await orders.record_audit(", saveAt);
    const afterAt = f.indexOf("after=orders.to_wire(o),", recordAt);
    expect(guardAt).toBeGreaterThan(-1);
    expect(beforeAt).toBeGreaterThan(guardAt);
    expect(callAt).toBeGreaterThan(beforeAt);
    expect(saveAt).toBeGreaterThan(callAt);
    expect(recordAt).toBeGreaterThan(saveAt);
    expect(afterAt).toBeGreaterThan(recordAt);
    expect(f).toContain('operation_id="cancelOrder",');
    expect(f).toContain('action="cancel",');
    expect(f).toContain('target_type="Order",');
    expect(f).toContain("target_id=str(o.id),");
    expect(f).toContain("before=__audit_before_0,");
  });

  it("never returns the audit record on the operation response", async () => {
    const files = await build();
    const handler = files.get("api/app/application/cancel_order.py")!;
    // The void audited handler returns nothing …
    expect(handler).toMatch(/async def cancel_order\([^)]*\) -> None:/);
    expect(handler).not.toContain("return ");
    // … and its route answers the 204 Response, not the record.
    const route = files.get("api/app/http/ordering_api_routes.py")!;
    const block = route.slice(route.indexOf('@router.post("/orders/{id}/cancel"'));
    expect(block.slice(0, block.indexOf("\n\n"))).toContain("return Response(status_code=204)");
  });

  // The DDL moved to the shared MigrationsIR (`auditTableShape`), so it is
  // rendered by the ordinary module-migration emitter rather than a per-backend
  // late migration.  `before`/`after` are NULLABLE by design: a create has no
  // before and a destroy no after, and a NOT NULL there rolled the whole action
  // transaction back.
  it("creates audit_records through the shared migration emitter", async () => {
    const files = await build();
    const mig = [...files.entries()].find(
      ([p, c]) => p.endsWith(".sql") && c.includes("audit_records"),
    );
    expect(mig, "audit_records DDL must be emitted somewhere").toBeDefined();
    const sql = mig![1];
    expect(sql).toMatch(/audit_records_target_idx/);
    expect(sql).not.toMatch(/before[^,\n]*NOT NULL/i);
    expect(sql).not.toMatch(/after[^,\n]*NOT NULL/i);
  });
});
