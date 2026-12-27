import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { backendPlatformNames, factsFor } from "../../src/platform/metadata.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseValid } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// Each deployable that generates for a frozen target gets one warning, whatever
// it is frozen in, and the reference pair gets none.

const system = (platform: string, web?: { framework: string; design: string }): string =>
  bindUiApis(`
system W {
  subdomain Sales {
    context Orders has handlers {
      aggregate Customer is optimisticallyConcurrent { name: string }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  ${web ? `ui WebApp { framework: ${web.framework}  page X { route: "/x"  title: "X"  body: Text { "x" } } }` : ""}
  deployable api { platform: ${platformSource(platform)}, contexts: [Orders], dataSources: [st], serves: SalesApi, port: 3000 }
  ${web ? `deployable web { platform: web, targets: api, port: 3001, design: ${web.design}, ui: WebApp { SalesApi: api } }` : ""}
}`);

async function warnings(src: string): Promise<{ severity: string; message: string }[]> {
  const loom = enrichLoomModel(lowerModel(await parseValid(withPlurals(src))));
  return validateLoomModel(loom).filter((d) => d.code === "loom.target-experimental");
}

const backends = backendPlatformNames();

describe("the experimental-target warning", () => {
  it.each(backends.filter((p) => factsFor(p)!.frozen))("warns once on platform %s", async (p) => {
    const found = await warnings(system(p));
    expect(found.map((d) => d.severity)).toEqual(["warning"]);
    expect(found[0]!.message).toContain(
      `Deployable 'api' generates for an experimental target: platform ${p}`,
    );
    expect(found[0]!.message).toContain("supports platform node with ui framework react (shadcn)");
  });

  it("is silent on the reference pair", async () => {
    expect(await warnings(system("node", { framework: "react", design: "shadcn" }))).toEqual([]);
  });

  it("warns on a frozen design pack of the live framework", async () => {
    const found = await warnings(system("node", { framework: "react", design: "mantine" }));
    expect(found.map((d) => d.message)).toEqual([
      expect.stringContaining(
        "Deployable 'web' generates for an experimental target: design pack mantine.",
      ),
    ]);
  });

  it("names every way a deployable is frozen in its one warning", async () => {
    const found = await warnings(system("node", { framework: "vue", design: "vuetify" }));
    expect(found.map((d) => d.message)).toEqual([
      expect.stringContaining("target: ui framework vue, design pack vuetify."),
    ]);
  });
});
