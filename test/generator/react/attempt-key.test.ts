// The `Idempotency-Key` the React client puts on a write is asserted in the
// browser (`test/behavioral/route-read-ui.pw.ts`).  What no booted tier sees is
// the absence: a frozen design pack keeps the client it was frozen with.

import { describe, expect, it } from "vitest";
import { kitFile } from "../../../src/generator/_kit/kit.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

const system = (design: string) => `
system S {
  subdomain Notes {
    context NotesCtx has handlers { aggregate Note has crud { title: string } }
  }
  api NotesApi has routes(of: Notes)
  storage db { type: postgres }
  resource st { for: NotesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [NotesCtx], dataSources: [st], serves: NotesApi, port: 3000 }
  ui Web { framework: react page Home { route: "/" body: Heading { "Notes" } } }
  deployable web { platform: web, design: ${design}, targets: api, ui: Web, port: 3001 }
}
language Domain { term Note { plural: Notes } }
`;

describe("the react client's attempt key", () => {
  it("leaves a frozen pack's client as the kit ships it", async () => {
    const files = await generateSystemFiles(system("mantine"));
    expect(files.get("web/src/api/client.ts")).toBe(kitFile("react", "src/api/client.ts"));
  });
});
