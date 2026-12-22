// `rateLimited(n, per:, by:)`: what lowers into `rateLimit`, what the
// validator refuses, and the frozen refusal.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const model = (members: string, platform = "node") => `
system S {
  user { id: string  role: string }
  subdomain M {
    context C {
      command Go { k: string }
${members}
    }
  }
  storage pg { type: postgres }
  resource s { for: C, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [C], dataSources: [s], port: 3000, serves: none, auth: required }
}`;

const handler = (gate: string) => `      commandHandler GoH(c: Go) requires ${gate} { }`;
const LIMIT = "rateLimited(5, per: hours(1), by: currentUser.id)";

async function check(src: string) {
  const parsed = await parseString(src);
  const loom = enrichLoomModel(lowerModel(parsed.model));
  const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
  return { parsed, ctx, ir: validateLoomModel(loom) };
}

describe("rateLimited", () => {
  it("lowers out of the gate into the handler's rate limit", async () => {
    const { parsed, ctx } = await check(model(handler(`c.k != "" && ${LIMIT}`)));
    expect(parsed.errors).toEqual([]);
    const h = ctx.commandHandlers[0]!;
    expect(h.rateLimit).toMatchObject({ bucket: "C.GoH", max: 5, windowMs: 3_600_000 });
    expect(h.statements.map((s) => s.kind)).toEqual(["requires"]);
  });

  it("leaves a lone rate limit with no gate statement", async () => {
    const { ctx } = await check(model(handler(LIMIT)));
    expect(ctx.commandHandlers[0]!.statements).toEqual([]);
  });

  it.each([
    ["under ||", `c.k != "" || ${LIMIT}`],
    ["negated", `!${LIMIT}`],
  ])("refuses it %s", async (_n, gate) => {
    const { parsed } = await check(model(handler(gate)));
    expect(parsed.errors.join("\n")).toContain("counts requests");
  });

  it.each([
    ["no by", "rateLimited(5, per: hours(1))", "`by:` names whose quota"],
    ["no window", "rateLimited(5, by: c.k)", "`per:` is a window"],
    ["a zero count", "rateLimited(0, per: hours(1), by: c.k)", "positive call count"],
    ["two limits", `${LIMIT} && ${LIMIT}`, "one `rateLimited` per declaration"],
  ])("refuses %s", async (_n, gate, message) => {
    const { parsed } = await check(model(handler(gate)));
    expect(parsed.errors.join("\n")).toContain(message);
  });

  it.each(["dotnet", "java", "python", "elixir"])("is refused on frozen %s", async (platform) => {
    const { ir } = await check(model(handler(LIMIT), platform));
    expect(ir.map((d) => d.code)).toContain("loom.target-frozen-unsupported");
  });
});
