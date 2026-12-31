import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// this-relative op-param default seeding — a `this.<field>` default on an operation
// seeds the op dialog's `defaultValues` from the loaded record, threaded as a
// `record` prop into the module-scope dialog component.  Exercised through an
// instance-qualified `OperationForm { order.confirm }` where `order` is in scope.

const SRC = `
  system S {
    subdomain Sales {
      context Sales has handlers {
        aggregate Order is optimisticallyConcurrent {
          customerId: string
          note:       string
          derived display: string = customerId
          operation confirm(memo: string = this.customerId) { note := memo }
        }
      }
    }
    api SalesApi has routes(of: Sales)
    ui WebApp {
      component OrderPanel(order: Order) {
        body: Modal { OperationForm { order.confirm }, trigger: Button { "Confirm" }, title: "Confirm" }
      }
      page Home { route: "/" body: Text { "hi" } }
    }
    storage loomDb { type: postgres }
    resource salesState { for: Sales, kind: state, use: loomDb }
    deployable api { platform: node contexts: [Sales] resources: [salesState] serves: SalesApi port: 3000 }
    deployable web { platform: web design: shadcn targets: api ui: WebApp port: 3001 }
  }
`;

describe("this-relative op-form seeding", () => {
  it("threads the record prop and seeds defaultValues from it", async () => {
    const files = await generateSystemFiles(SRC);
    const tsx = files.get("web/src/components/OrderPanel.tsx");
    expect(tsx, "OrderPanel component generated").toBeDefined();
    // The dialog takes the typed record prop…
    expect(tsx!).toMatch(/function ConfirmOrderDialog\(\{ mutation, id, record \}/);
    expect(tsx!).toMatch(/record:\s*OrderResponse/);
    // …seeds defaultValues from it, and the call site passes the instance.
    expect(tsx!).toMatch(/defaultValues:\s*\{[^}]*memo:\s*record\.customerId/);
    expect(tsx!).toMatch(
      /<ConfirmOrderDialog mutation=\{ confirmWrite \} id=\{ order\.id \} record=\{ order \} \/>/,
    );
    // Response type imported.
    expect(tsx!).toMatch(
      /import (?:type )?\{[^}]*\bOrderResponse\b[^}]*\} from "\.\.\/api\/order"/,
    );
  });

  // The instance can also be a QueryView data-lambda binding (a hand-written
  // Detail-shaped page) — there the call site must pass the RENDERED receiver
  // (`<hook>.data`, non-null-asserted past the closure-lost `data &&`
  // narrowing), not the raw source name (which is not a JS identifier in the
  // emitted scope), and `<Agg>Response` must be imported explicitly (the
  // shell's props-interface channel only covers component params).
  const LAMBDA_SRC = `
    system S {
      subdomain Sales {
        context Sales has handlers {
          aggregate Order is optimisticallyConcurrent {
            customerId: string
            note:       string
            derived display: string = customerId
            operation confirm(memo: string = this.customerId) { note := memo }
          }
        }
      }
      api SalesApi has routes(of: Sales)
      ui WebApp {
        page OrderConsole(id: Order id) {
          route: "/orders/:id"
          body: QueryView {
            of: SalesApi.getOrderById(id: id),
            single: true,
            empty: Empty { "not found" },
            data: o => Card { Modal { OperationForm { o.confirm }, trigger: Button { "Confirm" }, title: "Confirm" } }
          }
        }
      }
      storage loomDb { type: postgres }
      resource salesState { for: Sales, kind: state, use: loomDb }
      deployable api { platform: node contexts: [Sales] resources: [salesState] serves: SalesApi port: 3000 }
      deployable web { platform: web design: shadcn targets: api ui: WebApp { SalesApi: api } port: 3001 }
    }
  `;

  it("passes the rendered receiver + imports the Response type for a QueryView data-lambda instance", async () => {
    const files = await generateSystemFiles(LAMBDA_SRC);
    const tsx = files.get("web/src/pages/order-console.tsx");
    expect(tsx, "OrderConsole page generated").toBeDefined();
    // The call site passes the RENDERED lambda binding (non-null-asserted), not the
    // raw source name `o` (undefined in the emitted scope).
    expect(tsx!).toMatch(
      /<ConfirmOrderDialog mutation=\{ confirmWrite \} id=\{ order\.data\?\.id \?\? "" \} record=\{ order\.data! \} \/>/,
    );
    // The Response type the record prop is typed as is imported (the shell
    // imports it for component params only, not data-lambda bindings).
    expect(tsx!).toMatch(/import \{[^}]*\bOrderResponse\b[^}]*\} from "\.\.\/api\/order"/);
  });
});
