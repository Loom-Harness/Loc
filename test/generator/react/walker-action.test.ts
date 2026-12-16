// `Action { <instance>.<operation>, then? }` — a button bound to an
// aggregate operation invoked on an in-scope instance.  The operation
// is referenced through the instance (`order.confirm`), so the walker
// resolves the aggregate + the id to mutate (`order.id`) from the
// component param's declared type, declares the `use<Op><Agg>`
// mutation hook at function top, and runs the optional `then:` effect
// on success.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const buildAndGenerate = generateSystemFiles;

const SRC = `
  system S {
    subdomain Sales {
      context Sales with scaffoldHandlers {
        aggregate Order {
          customerId: string
          derived display: string = customerId
          operation confirm() { }
          operation cancel() { }
        }
        repository Orders for Order { }
      }
    }
    api SalesApi with scaffoldApi(of: Sales)
    ui WebApp with scaffold(aggregates: [Order]) {
      api Sales: SalesApi
      component OrderPanel(order: Order) {
        body: Toolbar {
          Action { order.confirm, then: navigate(OrderHome, { customerId: order.customerId }) },
          Action { order.cancel }
        }
      }
      page OrderHome { route: "/order-home" body: Text { "home" } }
    }
    storage loomDb { type: postgres }
    resource salesState { for: Sales, kind: state, use: loomDb }
    deployable api {
      platform: node
      contexts: [Sales] dataSources: [salesState]
      serves: SalesApi
      port: 3000
    }
    deployable web {
      platform: web
      design: mantine
      targets: api
      ui: WebApp { Sales: api }
      port: 3001
    }
  }
`;

describe("Action primitive — instance-qualified operation refs", () => {
  it("declares the use<Op><Agg> mutation hook bound to the instance id", async () => {
    const files = await buildAndGenerate(SRC);
    const tsx = files.get("web/src/components/OrderPanel.tsx");
    expect(tsx, "OrderPanel component is generated").toBeDefined();
    // The id is optional-chained (the receiver may be pending query data) AND
    // coalesced (`use<Op><Agg>` is typed `(id: string)`) — see
    // `test/generator/_walker/action-mutation-id-coalesce.test.ts` for the
    // Detail-page shape where the missing `?? ""` was an actual TS2345.
    expect(tsx!).toMatch(/const confirmOrder = useConfirmOrder\(order\?\.id \?\? ""\)/);
    expect(tsx!).toMatch(/const cancelOrder = useCancelOrder\(order\?\.id \?\? ""\)/);
    // Hooks imported from the aggregate's api module (one hop up).
    expect(tsx!).toMatch(
      /import \{[^}]*useCancelOrder[^}]*useConfirmOrder[^}]*\} from "\.\.\/api\/order"/,
    );
  });

  it("types an aggregate-instance prop as the wire DTO so member access typechecks", async () => {
    const files = await buildAndGenerate(SRC);
    const tsx = files.get("web/src/components/OrderPanel.tsx")!;
    // `order: Order` → the aggregate's wire DTO, imported from its api.
    expect(tsx).toMatch(/import type \{ OrderResponse \} from "\.\.\/api\/order"/);
    expect(tsx).toMatch(/order: OrderResponse;/);
  });

  it("renders a button firing the mutation then running the then-effect", async () => {
    const files = await buildAndGenerate(SRC);
    const tsx = files.get("web/src/components/OrderPanel.tsx")!;
    // confirm → mutate then navigate to the page route with state.
    expect(tsx).toMatch(
      /confirmOrder\.mutateAsync\(\{\}\)\.then\(\(\) => \{ navigate\("\/order-home", \{ state: \{ customerId: order\.customerId \} \}\); \}, showRefusalToast\)/,
    );
    // cancel → bare mutation, no then-effect.
    expect(tsx).toMatch(/cancelOrder\.mutateAsync\(\{\}\)/);
    // Button labels are the operations' identity-keyed, humanised names.
    expect(tsx).toMatch(/\{t\("Sales\.Order\.op\.confirm", "Confirm"\)\}/);
    expect(tsx).toMatch(/\{t\("Sales\.Order\.op\.cancel", "Cancel"\)\}/);
    // navigate hook is wired for the then-effect.
    expect(tsx).toMatch(/const navigate = useNavigate\(\)/);
  });
});
