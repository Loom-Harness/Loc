// Java / Spring backend — audited LIFECYCLE actions (`create(...) audited` /
// `destroy audited`), the port of the Hono lifecycle-audit route.  Reuses the
// per-operation audit sink (AuditRecordRepository persisted in the service's own
// @Transactional method), adapting the before/after pair to the lifecycle
// asymmetry:
//   - create → before = NullNode (the JSON `null` token, satisfying the NOT NULL
//     jsonb column), after = wire(created), keyed by the generated id; persisted
//     after repository.save.
//   - destroy → before = wire(loaded), after = NullNode; persisted BEFORE
//     repository.delete (same @Transactional method → atomic).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { javaFile } from "../../_helpers/java-layout.js";

const SRC = `
system Billing {
  subdomain Core {
    context Invoicing {
      aggregate Invoice {
        total: money
        create(total: money) audited { total := total }
        destroy audited { }
        operation pay() { }
      }
      repository Invoices for Invoice { }
    }
  }
  storage pg { type: postgres }
  resource invoicingState { for: Invoicing, kind: state, use: pg }
  deployable api { platform: java, contexts: [Invoicing], dataSources: [invoicingState], port: 4000 }
}
`;

const ROOT = "api/src/main/java/com/loom/api";
const files = await generateSystemFiles(SRC);
const get = (p: string): string => {
  const f = javaFile(files, p);
  if (f === undefined) throw new Error(`missing emitted file: ${p}`);
  return f;
};
const svc = get(`${ROOT}/features/invoices/InvoiceService.java`);

describe("java generator — audited lifecycle actions", () => {
  it("audits the destroy with before=wire(loaded) and after=NullNode before the delete", () => {
    expect(svc).toContain("var __before = InvoiceResponse.from(aggregate);");
    expect(svc).toContain('"destroyInvoice",');
    expect(svc).toContain('"destroy",');
    // destroy asymmetry: before = __before, after = NullNode.
    expect(svc).toMatch(/__before,\s*\n\s*NullNode\.getInstance\(\),/);
    // The audit row is persisted BEFORE the hard delete.
    const auditIdx = svc.indexOf('"destroyInvoice",');
    const deleteIdx = svc.indexOf("repository.delete(aggregate);");
    expect(auditIdx).toBeGreaterThan(-1);
    expect(deleteIdx).toBeGreaterThan(auditIdx);
  });
});
