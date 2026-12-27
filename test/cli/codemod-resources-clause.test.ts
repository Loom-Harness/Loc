// `scripts/codemod-resources-clause.mjs` renames the deployable clause and the
// diagnostic codes, and nothing else that is spelled `dataSources`.

import { describe, expect, it } from "vitest";
import { renameResourcesClause } from "../../scripts/codemod-resources-clause.mjs";

const run = (file: string, text: string) => {
  const left: string[] = [];
  return { text: renameResourcesClause(file, text, (w) => left.push(w)), left };
};
// The old word, spelled so that the codemod leaves this file alone.
const OLD = "data".concat("Sources");

describe("the resources clause codemod", () => {
  it.each([
    ["a list", `deployable d { platform: node  ${OLD}: [st] }`],
    ["one bare name", `deployable d {\n  ${OLD}: st\n}`],
    ["after a nested block", `deployable d { ui: W { A: b }  ${OLD}: [st] }`],
    ["in a comment", `// the ${OLD}: clause\nsystem S { }`],
  ])("renames the clause: %s", (_what, src) => {
    expect(run("a.ddd", src)).toEqual({ text: src.replace(OLD, "resources"), left: [] });
  });

  it("leaves a field of that name, and lists it", () => {
    const src = `aggregate A { ${OLD}: string }`;
    expect(run("a.ddd", src)).toEqual({ text: src, left: [`1: '${OLD}:' outside a deployable`] });
  });

  it("leaves a name and a string", () => {
    const src = `deployable ${OLD} { description: "${OLD}: x" }`;
    expect(run("a.ddd", src).text).toBe(src);
  });

  it("reads a model in a template literal across its interpolations", () => {
    const src = `const m = (x: string) => \`deployable d { platform: \${x}, ${OLD}: [\${x}State] }\`;`;
    expect(run("a.ts", src).text).toBe(src.replace(OLD, "resources"));
  });

  it("renames a fragment with no block around it, in a string and a regular expression", () => {
    const src = `src.replace("${OLD}: [st]", "").match(/${OLD}: \\[/);`;
    expect(run("a.ts", src).text).toBe(src.replaceAll(OLD, "resources"));
  });

  it("leaves a property of a TypeScript object", () => {
    const src = `const sys = { ${OLD}: [], deployable: { ${OLD}: 1 } };`;
    expect(run("a.ts", src)).toEqual({ text: src, left: [] });
  });

  it("renames the diagnostic codes, with their slugs", () => {
    const code = "loom.data".concat("source-multiple-storages#context");
    expect(run("a.md", `\`${code}\``).text).toBe("`loom.resource-multiple-storages#context`");
  });

  it("changes nothing the second time", () => {
    const once = run("a.ddd", `deployable d { ${OLD}: [st] }`).text;
    expect(run("a.ddd", once).text).toBe(once);
  });
});
