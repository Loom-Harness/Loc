import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { livePages } from "../../_helpers/live-pages.js";
import { withPlurals } from "../../_helpers/plurals.js";

// The Detail page's op modals seed a `this.<field>` param default from the loaded
// record: they render inside the page's QueryView, so the record in scope threads
// through the dialog's `record` prop into the form's `defaultValues`.

const SRC = livePages(`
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
    ui WebApp has pages(of: [SalesApi]), home { }
    storage loomDb { type: postgres }
    resource salesState { for: Sales, kind: state, use: loomDb }
    deployable api { platform: node contexts: [Sales] dataSources: [salesState] serves: SalesApi port: 3000 }
    deployable web { platform: web design: shadcn targets: api ui: WebApp { SalesApi: api } port: 3001 }
  }
`);

describe("scaffolded Detail op-modal this-relative seeding", () => {
  it("threads the loaded record and seeds defaultValues from it", async () => {
    const files = await generateSystemFiles(withPlurals(SRC));
    const tsx = files.get("web/src/pages/orders/detail.tsx");
    expect(tsx, "detail page generated").toBeDefined();
    // The dialog takes the typed record prop and seeds from it.
    expect(tsx!).toMatch(
      /function RetagOrderDialog\(\{ mutation, record \}: \{[^\n]*record: OrderResponse \}\)/,
    );
    expect(tsx!).toMatch(/defaultValues:\s*\{[^}]*memo:\s*record\.customerId/);
    // The call site, inside the QueryView's data branch, passes the loaded record.
    expect(tsx!).toMatch(/<RetagOrderDialog mutation=\{ retag \} record=\{ order\.data! \} \/>/);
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
        ui WebApp has pages(of: [SalesApi]), home { }
        storage loomDb { type: postgres }
        resource salesState { for: Sales, kind: state, use: loomDb }
        deployable api { platform: node contexts: [Sales] dataSources: [salesState] serves: SalesApi port: 3000 }
        deployable web { platform: web design: shadcn targets: api ui: WebApp { SalesApi: api } port: 3001 }
      }
    `;
    const files = await generateSystemFiles(withPlurals(src));
    const tsx = files.get("web/src/pages/orders/detail.tsx");
    // Constant seeds its literal; no record prop is threaded (no this-default).
    expect(tsx!).toMatch(/defaultValues:\s*\{[^}]*label:\s*"urgent"/);
    expect(tsx!).toMatch(/function FlagOrderDialog\(\{ mutation \}/);
  });
});
