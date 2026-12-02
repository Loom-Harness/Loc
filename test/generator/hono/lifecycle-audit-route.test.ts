// Hono emission for audited LIFECYCLE actions (`create(...) audited` /
// `destroy audited`), in the scaffolded create/destroy handlers the api routes
// dispatch to.  Reuses the per-operation `audit_records` sink, adapting
// the before/after pair to the lifecycle asymmetry:
//   - create → `before: null`, `after = repo.toWire(created)`, keyed by the
//     generated id, staged AFTER the insert, in the save transaction.
//   - destroy → `before = repo.toWire(loaded)`, `after: null`, written BEFORE
//     `repo.delete`, in the same transaction (a failed delete must roll back
//     the spurious audit row).
// Soft-delete is not a fork here: the canonical `destroy` route is always a hard
// delete, so `after` is always null.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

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
  return (await generateSystemFiles(SRC)).get("api/http/invoice.routes.ts")!;
}

/** The context's dispatch module: the scaffolded handlers the api routes call. */
async function dispatch(): Promise<string> {
  const d = (await generateSystemFiles(SRC)).get("api/http/invoicing-dispatch.ts");
  expect(d, "api/http/invoicing-dispatch.ts").toBeDefined();
  return d!;
}

/** One exported handler function, up to its closing brace. */
function fn(src: string, name: string): string {
  const at = src.indexOf(`export async function ${name}(`);
  expect(at, name).toBeGreaterThan(-1);
  return src.slice(at, src.indexOf("\n}\n", at));
}

describe("hono routes — audited lifecycle actions", () => {
  it("threads db + events into the router (transactional signature)", async () => {
    const r = await routes();
    expect(r).toContain(
      "export function invoiceRoutes(repo: InvoiceRepository, db: NodePgDatabase<typeof schema>, events: DomainEventDispatcher): OpenAPIHono {",
    );
    expect(r).toContain('import * as schema from "../db/schema";');
    expect(r).toContain('import { randomUUID } from "node:crypto";');
  });

  // `api BillingApi from Billing` — the create and destroy routes dispatch to
  // the scaffolded handlers, which own the transaction and the audit write.
  it("audits the create with before:null and after=wire(created) inside the tx", async () => {
    const d = fn(await dispatch(), "dispatchCreateInvoiceCommand");
    expect(d).toContain("const o = Invoice.create({ total: cmd.total });");
    expect(d).toContain("await db.transaction(async (tx) => {");
    // The repo built on the handler's `tx` takes the DEFERRING dispatcher, not
    // the root one: dispatching inside the caller's open transaction
    // deadlocks an in-process subscriber on a single-connection driver
    // (see audited-route-dispatch.test.ts).
    expect(d).toContain("const invoices = new InvoiceRepository(tx, __deferred);");
    expect(d).toContain("await invoices.save(o);");
    expect(d).toContain("await tx.insert(schema.auditRecords).values({");
    expect(d).toContain('action: "create",');
    expect(d).toContain("targetId: o.id as string,");
    expect(d).toContain("before: null,");
    expect(d).toContain("after: invoices.toWire(o),");
    // Staged AFTER the insert.
    expect(d.indexOf("await tx.insert(schema.auditRecords)")).toBeGreaterThan(
      d.indexOf("await invoices.save(o);"),
    );
  });

  it("audits the destroy with before=wire(loaded) and after:null before delete", async () => {
    const all = await dispatch();
    const d = fn(all, "dispatchDestroyInvoiceCommand");
    expect(d).toContain("const o = await invoices.getById(cmd.id);");
    expect(d).toContain("const __auditBefore0 = invoices.toWire(o);");
    expect(d).toContain('action: "destroy",');
    expect(d).toContain("before: __auditBefore0,");
    expect(d).toContain("after: null,");
    // The audit row is written BEFORE the hard delete (last trace), in the same
    // transaction.
    const auditIdx = d.indexOf('action: "destroy"');
    const deleteIdx = d.indexOf("await invoices.delete(o.id);");
    expect(auditIdx).toBeGreaterThan(-1);
    expect(deleteIdx).toBeGreaterThan(auditIdx);
    expect(d.indexOf("await db.transaction(async (tx) => {")).toBeLessThan(auditIdx);
    // The still-referenced → 409 mapping is preserved on the audited destroy
    // path, including the widened SQLSTATE set — `ON DELETE RESTRICT` raises
    // `restrict_violation` (23001), which is what actually fires (F16).
    const files = await generateSystemFiles(SRC);
    const surface = `${files.get("api/http/billingApi-routes.ts")!}\n${all}`;
    expect(surface).toContain(
      'if (err && typeof err === "object" && ["23001", "23503"].includes(((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) as string)) {',
    );
  });

  it("stamps actor + correlation/scope/parent like the per-op path", async () => {
    const all = await dispatch();
    for (const name of ["dispatchCreateInvoiceCommand", "dispatchDestroyInvoiceCommand"]) {
      const d = fn(all, name);
      expect(d).toContain("const __auditActor0 = auditActor();");
      expect(d).toContain("const __auditCtx0 = requestContext();");
      expect(d).toContain("actor: __auditActor0,");
      expect(d).toContain("correlationId: __auditCtx0?.correlationId ?? null,");
      expect(d).toContain("scopeId: __auditCtx0?.scopeId ?? null,");
      expect(d).toContain("parentId: __auditCtx0?.parentId ?? null,");
    }
  });

  it("emits the audit_records table when ONLY lifecycle actions are audited", async () => {
    const files = await generateSystemFiles(SRC);
    const schema = files.get("api/db/schema.ts")!;
    expect(schema).toContain('pgTable("audit_records"');
  });

  it("announces audit_recorded (debug) after each audit insert", async () => {
    const all = await dispatch();
    for (const [name, action] of [
      ["dispatchCreateInvoiceCommand", "create"],
      ["dispatchDestroyInvoiceCommand", "destroy"],
    ] as const) {
      const d = fn(all, name);
      const line = `requestLog().debug({ event: "audit_recorded", action: "${action}", target: "Invoice", actor: __auditActor0 });`;
      expect(d).toContain(line);
      expect(d.indexOf(line)).toBeGreaterThan(d.indexOf("await tx.insert(schema.auditRecords)"));
    }
  });
});
