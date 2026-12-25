// Gate for D-SVELTE-FRONTEND (docs/decisions).
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// ---------------------------------------------------------------------------
// Svelte generator — fast string-level shape assertions over the
// emitted SvelteKit project (the compile gates live in the opt-in
// LOOM_SVELTE_BUILD suite): one assertion block per emission concern.  The ui
// holds static pages, the only ones the frozen target renders.
// ---------------------------------------------------------------------------

const SRC = `
system Shop {
    subdomain Sales {
        context Orders has handlers {
            enum OrderStatus { Draft, Confirmed, Cancelled }
            aggregate Customer is optimisticallyConcurrent, has crud {
                name: string
                email: string
                invariant name.length > 0
                derived display: string = name
            }
            aggregate Order is optimisticallyConcurrent {
                customerId: Customer id
                status: OrderStatus
                placedAt: datetime
                operation confirm() {
                    precondition status == OrderStatus.Draft
                    status := OrderStatus.Confirmed
                }
                derived display: string = "Order"
            }
            command CreateOrder { customerId: Customer id  status: OrderStatus  placedAt: datetime }
            commandHandler CreateOrder(cmd: CreateOrder): Order id {
              let o = Order.create(customerId: cmd.customerId, status: cmd.status, placedAt: cmd.placedAt)
              return o.id
            }

            workflow placeOrder {
                create(customerId: Customer id) {
                    send CreateOrder { customerId: customerId, status: Draft, placedAt: now() }
                }
            }
        }
    }
    api SalesApi has routes(of: Sales)
    storage primarySql { type: postgres }
    resource ordersState { for: Orders, kind: state, use: primarySql }
    ui WebApp {
        framework: svelte
        page Home { route: "/"  body: Heading { "Home" } }
        page ShopFront { route: "/shops/:id"  body: Text { id } }
        page Welcome {
            route: "/welcome"
            title: "Welcome"
            state { count: int = 0 }
            action bump() { count := count + 1 }
            body: Stack {
                Heading { "Shop", level: 1 },
                Button { "Bump", onClick: bump, testid: "bump" }
            }
        }
    }
    deployable api {
        platform: node
        contexts: [Orders]
        dataSources: [ordersState]
        serves: SalesApi
        port: 8080
    }
    deployable web {
        platform: web
        design: shadcnSvelte
        targets: api
        ui: WebApp
        port: 3002
    }
}

language Domain { term Customer { plural: Customers } term Order { plural: Orders } }
`;

async function files(): Promise<Map<string, string>> {
  return generateSystemFiles(SRC);
}

describe("svelte generator — project shape", () => {
  it("emits the SvelteKit shell (config, app.html, layouts, theme)", async () => {
    const out = await files();
    expect(out.get("web/svelte.config.js")).toContain("adapter-static");
    expect(out.get("web/svelte.config.js")).toContain('fallback: "index.html"');
    expect(out.get("web/vite.config.ts")).toContain("sveltekit()");
    expect(out.get("web/src/app.html")).toContain("%sveltekit.body%");
    expect(out.get("web/src/routes/+layout.ts")).toContain("export const ssr = false;");
    expect(out.get("web/src/routes/+layout.svelte")).toContain("QueryClientProvider");
    expect(out.get("web/src/routes/(app)/+layout.svelte")).toContain("{@render children()}");
    expect(out.get("web/src/theme.css")).toContain("--app-primary");
    expect(out.get("web/package.json")).toContain('"@tanstack/svelte-query"');
    expect(out.get("web/Dockerfile")).toContain("vite preview");
  });

  it("emits per-aggregate api modules with svelte-query factories + shared zod schemas", async () => {
    const out = await files();
    const customer = out.get("web/src/lib/api/customer.ts") ?? "";
    expect(customer).toContain('from "@tanstack/svelte-query"');
    expect(customer).toContain("export const CreateCustomerRequest = z.object({");
    // Paged-by-default findAll: the `all` hook takes a query getter and
    // parses the `<Agg>Paged` envelope (a block body, not the `() => ({` form).
    expect(customer).toContain(
      "export function useCustomerList(query: () => CustomerListQueryInput = () => ({})) {",
    );
    expect(customer).toContain("return CustomerPaged.parse(response);");
    expect(customer).toContain("export function useCustomerById(id: () => string | undefined) {");
    expect(customer).toContain("export function useCreateCustomer() {");
    // The schema half must match the react module byte-for-byte (the
    // wire contract is framework-independent).
    const order = out.get("web/src/lib/api/order.ts") ?? "";
    expect(order).toContain("export function useConfirmOrder(id: () => string) {");
  });

  it("emits workflows api module", async () => {
    const out = await files();
    expect(out.get("web/src/lib/api/workflows.ts")).toContain(
      "export function usePlaceOrderWorkflow() {",
    );
  });

  it("maps pages onto SvelteKit file routes in the (app) group", async () => {
    const out = await files();
    expect(out.has("web/src/routes/(app)/+page.svelte")).toBe(true);
    expect(out.has("web/src/routes/(app)/welcome/+page.svelte")).toBe(true);
    // A route parameter is a bracketed segment, read off `page.params`.
    const shop = out.get("web/src/routes/(app)/shops/[id]/+page.svelte") ?? "";
    expect(shop).toContain('const id = $derived(page.params.id ?? "");');
  });

  it("walks page bodies through the shared walker with the svelte target", async () => {
    const out = await files();
    // Runes state + plain-assignment writes + $effect title.
    const welcome = out.get("web/src/routes/(app)/welcome/+page.svelte") ?? "";
    expect(welcome).toContain("let count = $state<number>(0);");
    expect(welcome).toContain("count = (count + 1);");
    expect(welcome).toContain("$effect(() => {");
    expect(welcome).toContain('document.title = t("WebApp.page.Welcome.title.okelqr", "Welcome");');
  });

  it("emits the runes form/toast/format lib and no react artifacts", async () => {
    const out = await files();
    expect(out.get("web/src/lib/forms.svelte.ts")).toContain("export function createForm");
    // The modal focus-trap action ships in the shared forms runtime — moves
    // focus in, traps Tab, closes on Escape, restores focus on teardown.
    const forms = out.get("web/src/lib/forms.svelte.ts") ?? "";
    expect(forms).toContain("export function modalTrap(node: HTMLElement, onClose: () => void)");
    expect(forms).toContain('if (e.key === "Escape")');
    expect(forms).toContain("previouslyFocused?.focus?.()");
    expect(out.get("web/src/lib/toast.svelte.ts")).toContain("export const toast");
    expect(out.get("web/src/lib/format.ts")).toContain("export function formatMoney");
    for (const path of out.keys()) {
      if (!path.startsWith("web/")) continue;
      expect(path).not.toMatch(/\.tsx$/);
    }
    expect(out.has("web/src/App.tsx")).toBe(false);
    expect(out.has("web/index.html")).toBe(false);
  });
});
