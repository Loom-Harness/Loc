import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Vue showcase parity pins (vue-frontend-plan.md Slice 5) — the fast-
// suite mirror of the LOOM_VUE_BUILD showcase case.  Generates
// `examples/vue-showcase.ddd` (acme with the frontend on
// `platform: web`) and pins the workflows surface that the
// scaffold-only tests can't reach.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.resolve(here, "../../../examples/vue-showcase.ddd"), "utf-8");

async function vueFiles(source: string = SOURCE): Promise<Map<string, string>> {
  const all = await generateSystemFiles(source);
  const out = new Map<string, string>();
  for (const [p, c] of all) {
    if (p.startsWith("web_app/")) out.set(p.slice("web_app/".length), c);
  }
  return out;
}

describe("vue showcase — workflows parity", () => {
  it("emits the shared workflows api module with vue-query", async () => {
    const files = await vueFiles();
    const wf = files.get("src/api/workflows.ts")!;
    expect(wf).toContain(`from "@tanstack/vue-query"`);
    expect(wf).toContain("export function usePlaceOrderWorkflow()");
    expect(wf).toContain("export const PlaceOrderRequest");
  });

  it("workflow page wires run handle + LoomForm + id-select lookup hook", async () => {
    const files = await vueFiles();
    const page = files.get("src/pages/workflows/place_order.vue")!;
    expect(page).toContain("const run = reactive(usePlaceOrderWorkflow());");
    expect(page).toContain("const form = useLoomForm(PlaceOrderRequest,");
    expect(page).toContain(`import { pushToast } from "../../lib/toast";`);
    // Default submit: run + success toast + redirect to the workflows index.
    expect(page).toContain(
      `@submit.prevent='form.handleSubmit(async (vals) => { await run.mutateAsync(vals); pushToast(t("chrome.completed.placeOrder", "Place Order completed")); navigate("/workflows"); })($event)'`,
    );
    // `X id` workflow param renders as a select fed by the
    // idTargetHookVar-named use<Plural>Options lookup.
    expect(page).toMatch(/const __\w+ = reactive\(use\w+Options\(\)\);/);
  });

  it("money-free project stays lean: no schemas helper, no decimal.js", async () => {
    // The conditional-dep gate mirrors the React orchestrator: a model with
    // no `money` field must not leak the Decimal machinery into the Vue
    // project.  The built-in `Money` carries a `money` amount, so the model
    // swaps it for a root-level value object with a `decimal` amount.
    const lean = `valueobject Cost { amount: decimal  currency: string }\n${SOURCE.replace(
      /currency: USD/g,
      'currency: "USD"',
    )
      .replace(/\bMoney\b/g, "Cost")
      .replace(/\(\): money =/g, "(): decimal =")}`;
    const files = await vueFiles(lean);
    expect(files.has("src/lib/schemas.ts")).toBe(false);
    const pkg = JSON.parse(files.get("package.json")!) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies["decimal.js"]).toBeUndefined();
  });
});
