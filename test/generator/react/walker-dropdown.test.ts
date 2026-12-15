// `Dropdown` on the four React packs: each renders through its library's own
// menu (the keyboard / focus behaviour is asserted in a real browser by
// `test/behavioral/dropdown-ui.pw.ts`).  This is the string tier for what no
// booted tier observes: which component each pack wires, and that the menu is
// named by the label.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const src = (design: string): string => `
  system S {
    subdomain M { context C { } }
    ui WebApp {
      page Home {
        route: "/"
        body: Dropdown {
          trigger: Text { "Open" },
          label: "Account",
          Anchor { "Profile", to: "/p" }
        }
      }
    }
    deployable api { platform: node, contexts: [C], port: 3000   serves: none
}
    deployable web { platform: web, targets: api, ui: WebApp, design: "${design}", port: 3001 }
  }
`;

const page = async (design: string): Promise<string> =>
  (await generateSystemFiles(src(design))).get("web/src/pages/home.tsx")!;

describe("Dropdown on the React packs", () => {
  it("mantine renders MenuButton and ships it from the format helpers", async () => {
    const files = await generateSystemFiles(src("mantine@v9"));
    expect(files.get("web/src/pages/home.tsx")!).toMatch(/<MenuButton trigger=\{ .* \} label=/);
    const helpers = files.get("web/src/lib/format.tsx")!;
    expect(helpers).toMatch(/export function MenuButton/);
    expect(helpers).toMatch(/<Menu\.Dropdown role="menu" aria-label=/);
  });

  it("shadcn renders the Radix DropdownMenu and emits its component file", async () => {
    const files = await generateSystemFiles(src("shadcn@v4"));
    const out = files.get("web/src/pages/home.tsx")!;
    expect(out).toMatch(/<DropdownMenuTrigger asChild>/);
    expect(out).toMatch(/<DropdownMenuContent align="start" aria-label=/);
    expect(files.has("web/src/components/ui/dropdown-menu.tsx")).toBe(true);
  });

  it("mui renders MenuButton and ships it from the format helpers", async () => {
    const files = await generateSystemFiles(src("mui@v7"));
    expect(files.get("web/src/pages/home.tsx")!).toMatch(/<MenuButton trigger=\{ .* \} label=/);
    expect(files.get("web/src/lib/format.tsx")!).toMatch(/export function MenuButton/);
  });

  it("chakra renders Menu.Root with a labelled content", async () => {
    const out = await page("chakra@v3");
    expect(out).toMatch(/<Menu\.Trigger asChild>/);
    expect(out).toMatch(/<Menu\.Content aria-label=/);
  });
});
