// Settings that would change nothing where they are written: each is refused there and
// accepted where it has an effect.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/index.js";

const model = (web: string, api = "", extra = "", home = "") => `
system S {
  user { id: string }
  auth { provider: keycloak }
  subdomain D { context C has handlers {
    aggregate A { n: int }
    aggregate B persistedAs: eventLog {
      m: int
      create(m: int) { emit Made { b: id, m: m } }
      apply(e: Made) { m := e.m }
    }
    event Made { b: B id, m: int }
  } }
  api P has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg ${extra} }
  resource log { for: C, kind: eventLog, use: pg ${extra} }
  ui W {
    page About { route: "/about"  body: Text { "a" } }
    page Home { route: "/"  ${home}  body: Text { "h" } }
  }
  deployable api { platform: node, contexts: [C], dataSources: [st, log], serves: P, auth: required ${api} }
  deployable web { platform: web, targets: api, ui: W, design: shadcn ${web} }
}
language L { term A { plural: As } term B { plural: Bs } }`;

const refused = async (source: string) =>
  (await parseString(source, { validate: true })).errors.filter((e) =>
    /has no effect|Frontend deployable/.test(e),
  );

describe("a clause on the wrong kind of deployable", () => {
  it.each([
    ["contexts", ", contexts: [C]", "", "lists 'contexts:'"],
    ["origins", `, origins: "https://a.example"`, "", "lists 'origins:'"],
    ["auth: required", ", auth: required", "", "Write 'auth: ui'"],
    ["design", ", auth: ui", ", design: shadcn", "'design:' has no effect"],
    ["favicon", ", auth: ui", `, favicon: "a.svg"`, "'favicon:' has no effect"],
  ])("%s", async (_, web, api, text) => {
    const found = await refused(model(web, api));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(text);
  });

  it("is accepted on the other kind", async () => {
    const right = model(`, auth: ui, favicon: "a.svg"`, `, origins: "https://a.example"`);
    expect((await parseString(right, { validate: true })).errors).toEqual([]);
  });

  it("design and favicon belong to a backend that serves the ui itself", async () => {
    const own = model(", auth: ui", `, ui: W, design: shadcn, favicon: "a.svg"`)
      .replace(/ {2}deployable web .*\n/, "")
      .replace("platform: node", "platform: dotnet");
    expect((await parseString(own, { validate: true })).errors).toEqual([]);
  });
});

it("isolationLevel is read from the state resource only", async () => {
  const found = await refused(model(", auth: ui", "", ", isolationLevel: serializable"));
  expect(found).toHaveLength(1);
  expect(found[0]).toContain("kind: eventLog");
});

describe("page metadata", () => {
  const misplaced = async (source: string) =>
    validateLoomModel(
      enrichLoomModel(lowerModel((await parseString(source, { validate: false })).model)),
    ).filter((d) => d.code === "loom.page-metadata-misplaced");
  const META = `description: "d"  ogImage: "/o.png"  canonical: "https://a.example/"`;

  it("belongs to the page at /, wherever it is declared", async () => {
    expect(await misplaced(model(", auth: ui", "", "", META))).toEqual([]);
  });

  it("is refused on another page, naming every key", async () => {
    const found = await misplaced(
      model(", auth: ui").replace(`route: "/about"`, `route: "/about"  ${META}`),
    );
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("'description:', 'ogImage:', 'canonical:'");
    expect(found[0]?.message).toContain("landing page (page 'Home')");
  });
});
