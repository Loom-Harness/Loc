// Python / FastAPI backend — audited LIFECYCLE actions (`create(...) audited` /
// `destroy audited`), the port of the Hono lifecycle-audit handler.  Reuses the
// per-operation audit sink (the repo `record_audit` helper staged in the request
// session), adapting the before/after pair to the lifecycle asymmetry:
//   - create → before = JSON.NULL (the JSON `null` literal, satisfying the NOT
//     NULL jsonb column), after = to_wire(created), keyed by the generated
//     id; recorded after repo.save.
//   - destroy → before = to_wire(loaded), after = JSON.NULL; recorded
//     BEFORE the delete (same session → atomic).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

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
  api CoreApi from Core
  deployable api { platform: python, contexts: [Invoicing], dataSources: [invoicingState], port: 4000, serves: CoreApi }
}
`;

const files = await generateSystemFiles(SRC);
const get = (p: string): string => {
  const f = files.get(p);
  if (f === undefined) throw new Error(`missing emitted file: ${p}`);
  return f;
};
// `api CoreApi from Core` dispatches DELETE to the scaffolded DestroyInvoice
// handler, which owns the load → audit → delete.
const destroy = get("api/app/application/destroy_invoice.py");

describe("python generator — audited lifecycle actions", () => {
  it("audits the destroy with before=wire(loaded) and after=JSON.NULL before the delete", () => {
    expect(destroy).toContain("__audit_before_0 = invoices.to_wire(o)");
    expect(destroy).toContain('operation_id="destroyInvoice",');
    expect(destroy).toContain('action="destroy",');
    expect(destroy).toContain("before=__audit_before_0,");
    expect(destroy).toContain("after=JSON.NULL,");
    // The audit row is recorded BEFORE the hard delete.
    const auditIdx = destroy.indexOf('operation_id="destroyInvoice"');
    const deleteIdx = destroy.indexOf("await invoices.delete(o.id)");
    expect(auditIdx).toBeGreaterThan(-1);
    expect(deleteIdx).toBeGreaterThan(auditIdx);
  });
});
