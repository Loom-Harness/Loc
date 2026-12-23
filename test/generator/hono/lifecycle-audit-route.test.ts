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
import { withPlurals } from "../../_helpers/plurals.js";

// `audited` is a HOSTED capability: `validateAuditedOperationSupport` refuses
// an audited lifecycle action that no audit-capable backend deployable hosts
// (`loom.audited-backend-unsupported`), so the fixture declares the system
// deployable that hosts it.
const SRC = `
  system Sys {
    subdomain Billing {
      context Invoicing has handlers {
        aggregate Invoice {
          total: money
          create(total: money) audited { total := total }
          destroy audited { }
        }
      }
    }
    storage primary { type: postgres }
    resource st { for: Invoicing, kind: state, use: primary }
    api BillingApi has routes(of: Billing)
    deployable api { platform: node  contexts: [Invoicing]  dataSources: [st]  port: 3000 serves: BillingApi }
  }
`;

async function routes(): Promise<string> {
  return (await generateSystemFiles(withPlurals(SRC))).get("api/billing-api/invoice.routes.ts")!;
}

/** The scaffolded create / destroy handlers' dispatch module, where the audit
 *  rows are staged inside the handler's transaction. */
async function dispatch(): Promise<string> {
  return (await generateSystemFiles(withPlurals(SRC))).get("api/invoicing/dispatch.ts")!;
}

/** The store both handlers record through. */
async function store(): Promise<string> {
  return (await generateSystemFiles(withPlurals(SRC))).get("api/invoicing/history.store.ts")!;
}

describe("hono routes — audited lifecycle actions", () => {
  it("threads db + events into the router (transactional signature)", async () => {
    const r = await routes();
    expect(r).toContain(
      "export function invoiceRoutes(repo: InvoiceRepository, db: NodePgDatabase<typeof schema>, events: DomainEventDispatcher): OpenAPIHono {",
    );
    expect(r).toContain('import * as schema from "../host/schema";');
    // The audit rows are staged by the dispatch module, not this router.
    expect(r).not.toContain("randomUUID");
  });

  it("audits the create with before:null and after=wire(created) inside the tx", async () => {
    const r = await dispatch();
    expect(r).toContain("const o = Invoice.create({ total: cmd.total });");
    expect(r).toContain("await db.transaction(async (tx) => {");
    // The repo built on the handler's `tx` takes the DEFERRING dispatcher, not
    // the root one: dispatching inside the caller's open transaction
    // deadlocks an in-process subscriber on a single-connection driver
    // (see audited-route-dispatch.test.ts).
    expect(r).toContain("const invoices = new InvoiceRepository(tx, __deferred);");
    expect(r).toContain("await invoices.save(o);");
    expect(r).toContain(
      'await openInvoiceHistory(tx).append(o, { action: "create", operationId: "createInvoice", before: null, after: invoices.toWire(o) });',
    );
  });

  it("audits the destroy with before=wire(loaded) and after:null before delete", async () => {
    const r = await dispatch();
    expect(r).toContain("const o = await invoices.getById(cmd.id);");
    expect(r).toContain("const __auditBefore0 = invoices.toWire(o);");
    expect(r).toContain(
      'await openInvoiceHistory(tx).append(o, { action: "destroy", operationId: "destroyInvoice", before: __auditBefore0, after: null });',
    );
    // The audit row is written BEFORE the hard delete (last trace).
    const auditIdx = r.indexOf('action: "destroy"');
    const deleteIdx = r.indexOf("await invoices.delete(o.id, o.rowVersion);");
    expect(auditIdx).toBeGreaterThan(-1);
    expect(deleteIdx).toBeGreaterThan(auditIdx);
    // The still-referenced → 409 mapping is preserved on the audited destroy
    // path, including the widened SQLSTATE set — `ON DELETE RESTRICT` raises
    // `restrict_violation` (23001), which is what actually fires (F16).
    expect(r).toContain(
      '["23001", "23503"].includes(((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) as string)',
    );
  });

  it("stamps actor + correlation/scope/parent like the per-op path", async () => {
    const s = await store();
    expect(s).toContain("const request = requestContext();");
    expect(s).toContain("actor: auditActor(),");
    for (const id of ["correlationId", "scopeId", "parentId"]) {
      expect(s).toContain(`${id}: request?.${id} ?? null,`);
      expect(s).toContain(`${id}: by.${id},`);
    }
    expect(s).toContain("await conn.insert(schema.auditRecordsOf.Invoicing.Invoice).values({");
  });

  it("emits the audit_records table when ONLY lifecycle actions are audited", async () => {
    const files = await generateSystemFiles(withPlurals(SRC));
    const schema = nodeFile(files, "api/db/schema.ts")!;
    expect(schema).toContain('invoicingSchema.table("audit_records"');
  });

  it("announces audit_recorded (debug) after each audit insert", async () => {
    const s = await store();
    const log =
      '.debug({ event: "audit_recorded", action: write.action, target: "Invoice", actor: by.actor });';
    expect(s.indexOf(log)).toBeGreaterThan(s.indexOf("await conn.insert("));
  });
});
