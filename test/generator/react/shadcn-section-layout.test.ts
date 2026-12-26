// String tier by necessity: spacing is a CSS fact no compile or corpus leg
// observes.  A `Section` of inline formatters (`DateDisplay`, `Money`) rendered
// a bare `<section>`, so its children ran together on one line
// ("Jan 02, 2026, 03:04 AM1234.5678EUR 1234.57").  On shadcn it lays its
// children out as a column with `Stack`'s gap.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system S {
  subdomain M { context C { } }
  ui WebApp {
    page P {
      route: "/"
      body: Stack {
        Section { id: "fmt",
          DateDisplay { "2026-01-02T03:04:05Z" },
          Money { "1234.5678" }
        }
      }
    }
  }
  deployable api { platform: node, contexts: [C], port: 3000, serves: none }
  deployable web { platform: web design: "shadcn@v4", targets: api, ui: WebApp, port: 3001 }
}
`;

describe("shadcn v4 Section", () => {
  it("stacks its children with a gap", async () => {
    const tsx = (await generateSystemFiles(SRC)).get("web/src/pages/p.tsx")!;
    expect(tsx).toContain(
      '<section className="flex flex-col gap-4 [&>button]:self-start" id="fmt">',
    );
  });
});
