// A repository module that needs a generated type and a model type of one name
// imports or declares both.  That it compiles is the compile sweep's claim
// (`landing/*`); what no build shows is which side keeps the name.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { landingModel } from "../../sweeps/names.js";

const moduleOf = async (landing: string, name: string, file: string): Promise<string> =>
  (await generateSystemFiles(landingModel(landing, name))).get(`d/${file}`)!;

describe("a model type named like a generated one keeps its name in the repository modules", () => {
  it.each([
    ["table", "HRepositoryPort"],
    ["mikroorm", "HRepositoryPort"],
    ["mikroorm", "HRow"],
  ])("%s: the import of the generated %s moves aside", async (landing, name) => {
    const text = await moduleOf(landing, name, "c/h.repository.ts");
    expect(text).toMatch(new RegExp(`\\b${name} as _${name}\\b`));
  });

  it.each([
    ["document", "HDoc"],
    ["embedded", "LineDoc"],
  ])("%s: the private type %s moves aside", async (landing, name) => {
    expect(await moduleOf(landing, name, "c/h.repository.ts")).toContain(`type _${name} = {`);
  });

  it("the ports module keeps the exported port and aliases the aggregate it names", async () => {
    const text = await moduleOf("aggregate", "ORepositoryPort", "c/repository-ports.ts");
    expect(text).toContain("export interface ORepositoryPort {");
    expect(text).toMatch(/\bORepositoryPort as _ORepositoryPort\b/);
  });
});
