import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { livePages } from "../../_helpers/live-pages.js";
import { withPlurals } from "../../_helpers/plurals.js";

// FU1 — scaffolded Detail-page op modals seed a `this.<field>` param default
// from the loaded record.  The per-operation modals now render INSIDE the
// Detail QueryView's `data` lambda (instance-qualified `OperationForm { data.<op> }`),
// so the in-scope loaded record threads through the pack's `record` prop
// (`seedsOpFormRecord`) into the op-form's `defaultValues` — closing the gap the
// by-name (sibling) form left as type-zero.

const SRC = (design = "") =>
  livePages(`
  system S {
    subdomain Sales {
      context Sales has handlers {
        aggregate Order {
          customerId: string
          note:       string
          operation retag(memo: string = this.customerId) { note := memo }
        }
      }
    }
    api SalesApi has routes(of: Sales)
    ui WebApp has scaffold(aggregates: [Order], api: [SalesApi]) { }
    storage loomDb { type: postgres }
    resource salesState { for: Sales, kind: state, use: loomDb }
    deployable api { platform: node contexts: [Sales] dataSources: [salesState] serves: SalesApi port: 3000 }
    deployable web { platform: web ${design.includes("design:") ? "" : "design: mantine"} targets: api ui: WebApp { SalesApi: api }${design} port: 3001 }
  }
`);

describe("scaffolded Detail op-modal this-relative seeding", () => {
  it("threads the loaded record and seeds defaultValues from it (mantine)", async () => {
    const files = await generateSystemFiles(withPlurals(SRC()));
    const tsx = files.get("web/src/pages/orders/detail.tsx");
    expect(tsx, "detail page generated").toBeDefined();
    // The op-form component takes the typed record prop and seeds from it.
    expect(tsx!).toMatch(/function RetagForm\(\{ mut, record, onClose \}/);
    expect(tsx!).toMatch(/record:\s*OrderResponse/);
    expect(tsx!).toMatch(/defaultValues:\s*\{[^}]*memo:\s*record\.customerId/);
    // The opener takes the record; the trigger — now inside the QueryView data
    // lambda — passes the resolved loaded-record receiver (`<hook>.data`,
    // non-null-asserted per #2060's data-lambda threading).
    expect(tsx!).toMatch(/function openRetagModal\(mut:[^)]*,\s*record:\s*OrderResponse\)/);
    expect(tsx!).toMatch(/openRetagModal\(retag,\s*order\.data!\)/);
  });

  it("shadcn (self-contained OpModal) threads the record too", async () => {
    const files = await generateSystemFiles(withPlurals(SRC(' design: "shadcn@v4"')));
    const tsx = files.get("web/src/pages/orders/detail.tsx");
    expect(tsx, "detail page generated").toBeDefined();
    expect(tsx!).toMatch(/record:\s*OrderResponse/);
    expect(tsx!).toMatch(/defaultValues:\s*\{[^}]*memo:\s*record\.customerId/);
  });

  it("a constant-only op still seeds without a record prop (no this-default)", async () => {
    const src = `
      system S {
        subdomain Sales {
          context Sales has handlers {
            aggregate Order is optimisticallyConcurrent {
              status: string
              operation flag(label: string = "urgent") { status := label }
            }
          }
        }
        api SalesApi has routes(of: Sales)
        ui WebApp has scaffold(aggregates: [Order], api: [SalesApi]) { }
        storage loomDb { type: postgres }
        resource salesState { for: Sales, kind: state, use: loomDb }
        deployable api { platform: node contexts: [Sales] dataSources: [salesState] serves: SalesApi port: 3000 }
        deployable web { platform: web design: mantine targets: api ui: WebApp { SalesApi: api } port: 3001 }
      }
    `;
    const files = await generateSystemFiles(withPlurals(src));
    const tsx = files.get("web/src/pages/orders/detail.tsx");
    // Constant seeds its literal; no record prop is threaded (no this-default).
    expect(tsx!).toMatch(/defaultValues:\s*\{[^}]*label:\s*"urgent"/);
    expect(tsx!).not.toMatch(/function FlagForm\([^)]*record/);
  });
});
