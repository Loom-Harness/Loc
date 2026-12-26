// The stub of a hand-written component is a hatch: it leaves generation beside
// the output, so `ddd generate` refuses while the file is missing.  What it
// renders is asserted in the browser (`test/behavioral/route-read-ui.pw.ts`);
// here, the wiring no booted tier sees.

import { describe, expect, it } from "vitest";
import { generateSystemResult } from "../../_helpers/generate.js";

const system = (design: string) => `
system S {
  subdomain Notes {
    context NotesCtx has handlers { aggregate Note has crud { title: string } }
  }
  api NotesApi has routes(of: Notes)
  storage db { type: postgres }
  resource st { for: NotesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [NotesCtx], dataSources: [st], serves: NotesApi, port: 3000 }
  ui Web {
    framework: react
    component RiskChip(score: int) extern from "widgets/badge"
    page Home { route: "/" body: RiskChip { score: 1 } }
  }
  deployable web { platform: web, design: ${design}, targets: api, ui: Web, port: 3001 }
}
`;

describe("the stub of an extern component", () => {
  it("is a hatch on a live pack, and nothing on a frozen one", async () => {
    const live = await generateSystemResult(system("shadcn"));
    expect([...live.hatches.keys()]).toEqual(["web/src/widgets/badge.tsx"]);
    expect(live.hatches.get("web/src/widgets/badge.tsx")!.owner).toBe("Web.RiskChip");
    expect(live.files.has("web/src/widgets/badge.tsx")).toBe(false);

    const frozen = await generateSystemResult(system("mantine"));
    expect([...frozen.hatches.keys()]).toEqual([]);
  });
});
