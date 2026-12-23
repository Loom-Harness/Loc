// `rateLimited(n, per:, by:)`: what lowers into `rateLimit`, what the
// validator refuses, and the frozen refusal.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { isCommandHandler } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const model = (members: string, platform = "node") => `
system S {
  user { id: string  role: string  team: string?  tags: string[] }
  subdomain M {
    context C {
      command Go { k: string }
      query Ask { k: string }
      event Went { note: Note id }
      aggregate Note { text: string  operation touch() OPLIMIT { text := "x" } }
${members}
    }
  }
  storage pg { type: postgres }
  resource s { for: C, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [C], dataSources: [s], port: 3000, serves: none, auth: required }
}`;

const LIMIT = "rateLimited(5, per: hours(1), by: currentUser.id)";
const handler = (header: string) => `      commandHandler GoH(c: Go) ${header} { }`;

async function check(members: string, platform = "node", opLimit = "") {
  const parsed = await parseString(model(members, platform).replace("OPLIMIT", opLimit), {
    validate: true,
  });
  const loom = enrichLoomModel(lowerModel(parsed.model));
  const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
  const found = parsed.diagnostics.filter((d) => String(d.code).startsWith("loom.rate-limit"));
  return {
    parsed,
    ctx,
    parseErrors: parsed.doc.parseResult.parserErrors.map((e) => e.message),
    found: found.map((d) => `${d.code}: ${d.message}`).join("\n"),
    ir: () => validateLoomModel(loom).map((d) => d.code),
  };
}

describe("rateLimited", () => {
  it("lowers into the handler's rate limit and leaves the gates alone", async () => {
    const { parseErrors, found, ctx } = await check(handler(`requires c.k != "" ${LIMIT}`));
    expect(parseErrors).toEqual([]);
    expect(found).toBe("");
    const h = ctx.commandHandlers[0]!;
    expect(h.rateLimit).toMatchObject({ bucket: "C.GoH", max: 5, windowMs: 3_600_000 });
    expect(h.statements.map((s) => s.kind)).toEqual(["requires"]);
  });

  it("stands on an extern handler, a query handler and a command create", async () => {
    const { parseErrors, found, ctx } = await check(`
      commandHandler Ext(c: Go) ${LIMIT} extern;
      queryHandler AskH(q: Ask): string rateLimited(3, per: minutes(2), by: q.k) { return q.k }
      workflow W { create(k: string) rateLimited(1, per: days(1), by: k) { } }`);
    expect(parseErrors).toEqual([]);
    expect(found).toBe("");
    expect(ctx.commandHandlers[0]!.rateLimit?.bucket).toBe("C.Ext");
    expect(ctx.queryHandlers![0]!.rateLimit).toMatchObject({ bucket: "C.AskH", windowMs: 120_000 });
    expect(ctx.workflows[0]!.creates[0]!.rateLimit).toMatchObject({ bucket: "C.W", max: 1 });
  });

  it("is still usable as a name", async () => {
    const { parseErrors } = await check(
      `      valueObject Plan { rateLimited: bool }
      commandHandler GoH(c: Go) { let rateLimited = c.k }`,
    );
    expect(parseErrors).toEqual([]);
  });

  it("prints back as written", async () => {
    const { parsed } = await check(handler(`requires c.k != "" ${LIMIT}`));
    const node = AstUtils.streamAllContents(parsed.model).find(isCommandHandler)!;
    expect(printStructural(node)).toContain(
      `commandHandler GoH(c: Go) requires c.k != "" ${LIMIT}`,
    );
  });

  it("is refused on an aggregate operation", async () => {
    const { parseErrors, found } = await check("", "node", LIMIT);
    expect(parseErrors).toEqual([]);
    expect(found).toContain("loom.rate-limit-placement");
    expect(found).toContain("an aggregate operation");
  });

  it("is refused on a create an event starts", async () => {
    const { parseErrors, found } = await check(`
      workflow W { note: Note id  create(e: Went) by e.note ${LIMIT} { } }`);
    expect(parseErrors).toEqual([]);
    expect(found).toContain("has no caller to refuse");
  });

  it.each([
    ["no key", "rateLimited(5, per: hours(1))", "`by:` names whose quota"],
    ["no window", "rateLimited(5, by: c.k)", "`per:` is a window"],
    ["a window that is no duration", "rateLimited(5, per: 60, by: c.k)", "`per:` is a window"],
    ["a zero count", "rateLimited(0, per: hours(1), by: c.k)", "positive whole number"],
    ["no arguments", "rateLimited()", "positive whole number"],
    ["an unknown argument", "rateLimited(5, per: hours(1), by: c.k, burst: 2)", "each once"],
    ["two clauses", `${LIMIT} ${LIMIT}`, "one clause per declaration"],
    ["an optional key", "rateLimited(5, per: hours(1), by: currentUser.team)", "may be absent"],
    ["a list key", "rateLimited(5, per: hours(1), by: currentUser.tags)", "`by:` is one value"],
  ])("refuses %s", async (_n, header, message) => {
    const { parseErrors, found } = await check(handler(header));
    expect(parseErrors).toEqual([]);
    expect(found).toContain("loom.rate-limit-invalid");
    expect(found).toContain(message);
  });

  it("refuses a key that names nothing", async () => {
    const { parsed } = await check(handler("rateLimited(5, per: hours(1), by: nobody)"));
    expect(parsed.diagnostics.map((d) => d.code)).toContain("loom.unknown-name");
  });

  it.each(["dotnet", "java", "python", "elixir"])("is refused on frozen %s", async (platform) => {
    const { ir } = await check(handler(LIMIT), platform);
    expect(ir()).toContain("loom.target-frozen-unsupported");
  });
});
