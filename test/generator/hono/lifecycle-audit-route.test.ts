// Hono emission for audited LIFECYCLE actions (`create(...) audited` /
// `destroy audited`).  Reuses the per-operation `audit_records` sink, adapting
// the before/after pair to the lifecycle asymmetry:
//   - create → `before: null`, `after = repoTx.toWire(created)`, keyed by the
//     generated id, staged AFTER the insert, in the save transaction.
//   - destroy → `before = repoTx.toWire(loaded)`, `after: null`, written BEFORE
//     `repoTx.delete`, in the same transaction (a failed delete must roll back
//     the spurious audit row).
// Soft-delete is not a fork here: the canonical `destroy` route is always a hard
// delete, so `after` is always null.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { nodeFile } from "../../_helpers/node-layout.js";

// `audited` is a HOSTED capability: `validateAuditedOperationSupport` refuses
// an audited lifecycle action that no audit-capable backend deployable hosts
// (`loom.audited-backend-unsupported`), so the fixture declares the system
// deployable that hosts it.
const SRC = `
  system Sys {
    subdomain Billing {
      context Invoicing {
        aggregate Invoice {
          total: money
          create(total: money) audited { total := total }
          destroy audited { }
        }
        repository Invoices for Invoice { }
      }
    }
    storage primary { type: postgres }
    resource st { for: Invoicing, kind: state, use: primary }
    api BillingApi from Billing
    deployable api { platform: node  contexts: [Invoicing]  dataSources: [st]  port: 3000 serves: BillingApi }
  }
`;

async function routes(): Promise<string> {
  return (await generateSystemFiles(SRC)).get("api/billing-api/invoice.routes.ts")!;
}

describe("hono routes — audited lifecycle actions", () => {
  it("threads db + events into the router (transactional signature)", async () => {
    const r = await routes();
    expect(r).toContain(
      "export function invoiceRoutes(repo: InvoiceRepository, db: NodePgDatabase<typeof schema>, events: DomainEventDispatcher): OpenAPIHono {",
    );
    expect(r).toContain('import * as schema from "../host/schema";');
    expect(r).toContain('import { randomUUID } from "node:crypto";');
  });

  it("audits the create with before:null and after=wire(created) inside the tx", async () => {
    const r = await routes();
    expect(r).toContain("const created = Invoice.create({ total: body.total });");
    expect(r).toContain("await db.transaction(async (tx) => {");
    // The repo built on the route's `tx` takes the DEFERRING dispatcher, not
    // the root one: dispatching inside the caller's open transaction
    // deadlocks an in-process subscriber on a single-connection driver
    // (see audited-route-dispatch.test.ts).
    expect(r).toContain("const repoTx = new InvoiceRepository(tx, __deferred);");
    expect(r).toContain("await repoTx.save(created);");
    expect(r).toContain("await tx.insert(schema.auditRecordsOf.Invoicing.Invoice).values({");
    expect(r).toContain('action: "create",');
    expect(r).toContain("targetId: created.id as string,");
    expect(r).toContain("before: null,");
    expect(r).toContain("after: repoTx.toWire(created),");
  });

  it("audits the destroy with before=wire(loaded) and after:null before delete", async () => {
    const r = await routes();
    expect(r).toContain("const loaded = await repoTx.getById(Ids.InvoiceId(id));");
    expect(r).toContain("const before = repoTx.toWire(loaded);");
    expect(r).toContain('action: "destroy",');
    expect(r).toContain("before,");
    expect(r).toContain("after: null,");
    // The audit row is written BEFORE the hard delete (last trace).
    const auditIdx = r.indexOf('action: "destroy"');
    const deleteIdx = r.indexOf("await repoTx.delete(Ids.InvoiceId(id));");
    expect(auditIdx).toBeGreaterThan(-1);
    expect(deleteIdx).toBeGreaterThan(auditIdx);
    // The still-referenced → 409 mapping is preserved on the audited destroy
    // path, including the widened SQLSTATE set — `ON DELETE RESTRICT` raises
    // `restrict_violation` (23001), which is what actually fires (F16).
    expect(r).toContain(
      'if (err && typeof err === "object" && ["23001", "23503"].includes(((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) as string)) {',
    );
  });

  it("stamps actor + correlation/scope/parent like the per-op path", async () => {
    const r = await routes();
    expect(r).toContain("const actor = auditActor();");
    expect(r).toContain("const reqCtx = requestContext();");
    expect(r).toContain("correlationId: reqCtx?.correlationId ?? null,");
    expect(r).toContain("scopeId: reqCtx?.scopeId ?? null,");
    expect(r).toContain("parentId: reqCtx?.parentId ?? null,");
  });

  it("emits the audit_records table when ONLY lifecycle actions are audited", async () => {
    const files = await generateSystemFiles(SRC);
    const schema = nodeFile(files, "api/db/schema.ts")!;
    expect(schema).toContain('invoicingSchema.table("audit_records"');
  });

  it("announces audit_recorded (debug) after each audit insert", async () => {
    const r = await routes();
    expect(r).toContain(
      '.debug({ event: "audit_recorded", action: "create", target: "Invoice", actor });',
    );
    expect(r).toContain(
      '.debug({ event: "audit_recorded", action: "destroy", target: "Invoice", actor });',
    );
  });
});
