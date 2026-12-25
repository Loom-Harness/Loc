// Operation dialogs on the aggregate Detail pages `pages(of:)` writes, and in
// hand-written components and pages.
//
// Every public `operation` of a listed aggregate becomes a dialog whose trigger
// button opens an auto-generated form bound to the `use<Op><Agg>` mutation hook:
// macro → walker (`emitModal` / `emitFormOfOperation`) → the pack's op-form
// template.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const buildAndGenerate = generateSystemFiles;

const SRC = `
  system S {
    subdomain Sales {
      context Sales has handlers {
        aggregate Order is optimisticallyConcurrent {
          customerId: string
          derived display: string = customerId
          quantity:   int
          operation confirm() { }
          operation addLine(qty: int) { }
        }
      }
    }
    api SalesApi has routes(of: Sales)
    ui WebApp has pages(of: [SalesApi]), home {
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
      design: shadcn
      targets: api
      ui: WebApp { SalesApi: api }
      port: 3001
    }
  }

language Domain { term Order { plural: Orders } }
`;

describe("scaffold detail page — operation modals", () => {
  it("emits a module-scope <Op><Agg>Dialog component per public op", async () => {
    const files = await buildAndGenerate(SRC);
    const tsx = files.get("web/src/pages/orders/detail.tsx");
    expect(tsx, "Order detail page is generated").toBeDefined();
    expect(tsx!).toMatch(/^function ConfirmOrderDialog\(\{ mutation \}/m);
    expect(tsx!).toMatch(/^function AddLineOrderDialog\(\{ mutation \}/m);
    // The page renders each dialog, handing it the operation's mutation.
    expect(tsx!).toContain("<ConfirmOrderDialog mutation={ confirm } />");
    expect(tsx!).toContain("<AddLineOrderDialog mutation={ addLine } />");
  });

  it("declares the use<Op><Agg> mutation hook bound to the route id", async () => {
    const files = await buildAndGenerate(SRC);
    const tsx = files.get("web/src/pages/orders/detail.tsx")!;
    expect(tsx).toMatch(/const confirm = useConfirmOrder\(id \?\? ""\)/);
    expect(tsx).toMatch(/const addLine = useAddLineOrder\(id \?\? ""\)/);
    // Imports merged into a single api line (no duplicate-identifier).
    expect(tsx).toMatch(
      /import \{[^}]*useAddLineOrder[^}]*useConfirmOrder[^}]*\} from "\.\.\/\.\.\/api\/order"/,
    );
    // useForm imported exactly once even though two ops use it.
    expect(tsx.match(/from "react-hook-form"/g)!.length).toBe(1);
  });

  it("renders the trigger buttons + RHF form with op-param inputs", async () => {
    const files = await buildAndGenerate(SRC);
    const tsx = files.get("web/src/pages/orders/detail.tsx")!;
    // Trigger buttons with op testids.
    expect(tsx).toMatch(/<DialogTrigger asChild>\s*<Button [^>]*data-testid="orders-op-confirm"/);
    expect(tsx).toMatch(/data-testid="orders-op-addLine"/);
    // confirm() has no params → the "no parameters" note.
    expect(tsx).toMatch(/This operation has no parameters\./);
    // addLine(qty: int) → a numeric input bound to the param.
    expect(tsx).toMatch(/inputMode="numeric"\s+data-testid="orders-op-addLine-input-qty"/);
    // Submit wired to the mutation.
    expect(tsx).toMatch(/await mutation\.mutateAsync\(values\)/);
    expect(tsx).toMatch(/data-testid="orders-op-confirm-submit"/);
  });
});

// A hand-authored op-form inside a user component. Unlike the scaffold
// Detail page (where the record is a QueryView lambda binding, so the
// mutation falls back to the route id), a component param is an in-scope
// instance at function-top — so the hook targets `order.id` directly.
// Exercises the component shell's form wiring (the page shell isn't
// involved here).
const COMPONENT_SRC = `
  system S {
    subdomain Sales {
      context Sales has handlers {
        aggregate Order is optimisticallyConcurrent {
          customerId: string
          derived display: string = customerId
          operation confirm() { }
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
    deployable api { platform: node contexts: [Sales] dataSources: [salesState] serves: SalesApi port: 3000 }
    deployable web {
      platform: web
      design: shadcn
      targets: api
      ui: WebApp
      port: 3001
    }
  }

language Domain { term Order { plural: Orders } }
`;

describe("instance-qualified op-form inside a component", () => {
  it("wires the module-scope form + function-top hook against the instance id", async () => {
    const files = await buildAndGenerate(COMPONENT_SRC);
    const tsx = files.get("web/src/components/OrderPanel.tsx");
    expect(tsx, "OrderPanel component is generated").toBeDefined();
    // Function-top mutation hook targets the prop instance (`order.id`),
    // not the route `id ?? ""` the scaffold Detail page falls back to.
    expect(tsx!).toMatch(/const confirm = useConfirmOrder\(order\.id\)/);
    // The component shell emits the module-scope dialog as the page shell does.
    expect(tsx!).toMatch(/^function ConfirmOrderDialog\(\{ mutation \}/m);
    expect(tsx!).toContain("<ConfirmOrderDialog mutation={ confirm } />");
    expect(tsx!).toMatch(/await mutation\.mutateAsync\(values\)/);
  });
});

// A BARE `OperationForm(<instance>.<op>)` in a hand-written page body — NOT
// wrapped in a `Modal { … }`.  The module-scope dialog references the pack's
// dialog, form and button modules, the toast and `applyServerErrors`, so the
// op-form registers those imports itself rather than an enclosing Modal.
const BARE_OPFORM_SRC = `
  system S {
    subdomain Sales {
      context Sales has handlers {
        aggregate Order is optimisticallyConcurrent {
          customerId: string
          derived display: string = customerId
          operation confirm() { }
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
          data: o => Card { OperationForm { o.confirm } }
        }
      }
    }
    storage loomDb { type: postgres }
    resource salesState { for: Sales, kind: state, use: loomDb }
    deployable api { platform: node contexts: [Sales] dataSources: [salesState] serves: SalesApi port: 3000 }
    deployable web {
      platform: web
      design: shadcn
      targets: api
      ui: WebApp { SalesApi: api }
      port: 3001
    }
  }

language Domain { term Order { plural: Orders } }
`;

describe("bare op-form (no enclosing Modal) in a hand-written page", () => {
  it("self-registers the dialog imports so the emitted component compiles", async () => {
    const files = await buildAndGenerate(BARE_OPFORM_SRC);
    const tsx = files.get("web/src/pages/order-console.tsx");
    expect(tsx, "OrderConsole page is generated").toBeDefined();
    // The module-scope dialog is emitted...
    expect(tsx!).toMatch(/^function ConfirmOrderDialog\(\{ mutation \}/m);
    // ...so every identifier it references must be imported.
    expect(tsx!).toMatch(
      /import \{ Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger \} from "@\/components\/ui\/dialog"/,
    );
    expect(tsx!).toMatch(/import \{ Form, [^}]*\} from "@\/components\/ui\/form"/);
    expect(tsx!).toMatch(/import \{ Button \} from "@\/components\/ui\/button"/);
    expect(tsx!).toMatch(/import \{ useForm \} from "react-hook-form"/);
    expect(tsx!).toMatch(/import \{ toast as sonnerToast \} from "sonner"/);
    expect(tsx!).toMatch(/import \{ applyServerErrors \} from "\.\.\/lib\/apply-server-errors"/);
  });
});
