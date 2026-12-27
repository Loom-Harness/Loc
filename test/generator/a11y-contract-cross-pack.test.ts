// Cross-pack a11y-contract guard.
//
// The per-primitive a11y tests each pin one primitive on a representative pack.
// This guard runs the MECHANICAL a11y facts across EVERY JSX/markup design
// pack at once, so a template/caller drift that only bites one pack is caught
// centrally: a template variable (`{{{a11yAttr}}}`) one of the button template's
// callers does not pass throws "a11yAttr not defined" on the strict packs only
// (shadcnSvelte).  One system drives the button callers a pack renders (Toolbar
// actions, per-operation Action buttons and, on React's shadcn pack, the
// scaffold's DestroyForm delete) + Skeleton + Icon through each pack, so:
//   1. generation MUST NOT throw (the strict-Handlebars tripwire), and
//   2. the framework-agnostic ARIA facts (role="toolbar", aria-hidden) are
//      present in the emitted output.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/index.js";

// (packName, framework) — one row per JSX/markup pack the a11y contract covers.
// Feliz/HEEx render through their own procedural packs (own per-target tests)
// and don't share the Handlebars pack layer, so they're excluded here.
const PACKS: ReadonlyArray<{ pack: string; framework: string }> = [
  { pack: "mantine", framework: "react" },
  { pack: "shadcn", framework: "react" },
  { pack: "mui", framework: "react" },
  { pack: "chakra", framework: "react" },
  { pack: "vuetify", framework: "vue" },
  { pack: "shadcnVue", framework: "vue" },
  { pack: "shadcnSvelte", framework: "svelte" }, // strict Handlebars
  { pack: "flowbite", framework: "svelte" }, // strict Handlebars
  { pack: "angularMaterial", framework: "angular" },
  { pack: "primeng", framework: "angular" },
  { pack: "spartanNg", framework: "angular" },
];

/** The primitives above with no api read: what every pack renders. */
const STATIC_UI = `
      component Archive(product: Product) { body: Action { product.archive } }
      page Home {
        route: "/"
        body: Stack {
          Toolbar { label: "Product actions", Heading { "Products" }, Button { "Top", to: "#top" } },
          Icon { name: "check" },
          Skeleton { count: 2 }
        }
      }`;

// The reference pack scaffolds its pages from the api, whose detail page drives
// the Toolbar, the per-operation button and the DestroyForm delete button.
const system = (pack: string, framework: string): string =>
  bindUiApis(`
  system Shop {
    api ShopApi has routes(of: Catalog)
    subdomain Catalog {
      context Cat has handlers {
        aggregate Product is optimisticallyConcurrent, has crud {
          name: string
          operation archive() { }
        }
      }
    }
    storage db { type: postgres }
    resource s { for: Cat, kind: state, use: db }
    ui WebApp ${
      pack === "shadcn"
        ? "has pages(of: [ShopApi]), home { framework: react }"
        : `{ framework: ${framework} ${STATIC_UI} }`
    }
    deployable api { platform: node contexts: [Cat] dataSources: [s] serves: ShopApi port: 3000 }
    deployable web { platform: web design: "${pack}" targets: api ui: WebApp port: 3005 }
  }
`);

describe("a11y contract — cross-pack render guard", () => {
  for (const { pack, framework } of PACKS) {
    it(`${pack} (${framework}): renders + carries the mechanical ARIA facts`, async () => {
      // 1. The strict-Handlebars tripwire — a template var no caller passes
      //    throws here rather than shipping a broken page.
      const files = await generateSystemFiles(system(pack, framework));
      const all = [...files.values()].join("\n");

      // 2. Framework-agnostic a11y facts (identical string across React JSX,
      //    Vue/Svelte/Angular templates): the header action cluster is a
      //    labelled toolbar, and decorative glyphs / loading placeholders are
      //    hidden from assistive tech.
      expect(all).toContain('role="toolbar"');
      expect(all).toContain('aria-hidden="true"');
    });
  }
});
