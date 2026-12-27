// A text longer than a Postgres index row holds is the caller's value: every
// router's error handler answers its 54000 with a 422 ahead of the internal
// fallback.  Wiring claim over emitted routers: an e2e block has no way to
// build a value that long.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system S {
  subdomain M { context C has handlers {
    aggregate Flow has crud { name: string  unique (name) }
    command Open { name: string }
    commandHandler Open(cmd: Open): string { let f = Flow.create(name: cmd.name)  return f.name }
  } }
  api A has routes(of: M) { route POST "/open" send C.Open }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable d { platform: node  contexts: [C]  dataSources: [st]  serves: A  port: 3000 }
}`;

describe("a value too long to index", () => {
  it("has its arm in every router that falls back to a 500", async () => {
    const files = await generateSystemFiles(SRC);
    const routers = [...files].filter(
      ([p, text]) =>
        p.startsWith("d/") && p.endsWith(".ts") && text.includes('event: "internal_error"'),
    );
    const handlers = routers.filter(([, text]) => text.includes("err instanceof HTTPException"));
    expect(handlers.length).toBeGreaterThanOrEqual(2);
    for (const [path, text] of handlers) {
      expect(text.includes('"54000"'), path).toBe(true);
    }
  });
});
