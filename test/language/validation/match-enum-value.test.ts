// `match` over an enum value (`match stage { New => …, Done => … }`): which arms
// it takes, that a value without an arm is an error everywhere, that it prints
// back as written, and that a frozen target refuses it.  What it does at run
// time is `test/fixtures/corpus/match-enum-value.ddd`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { printStructural } from "../../../src/language/print/index.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";
import { designClauseFor, platformSource } from "../../fixtures/corpus/backends.js";

/** The errors of `src`: the source's, or the resolved model's once it has none. */
async function errors(src: string): Promise<{ code: string; message: string }[]> {
  const { model, diagnostics } = await parseString(src);
  const own = diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => ({ code: String(d.code), message: String(d.message) }));
  if (own.length > 0) return own;
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => ({ code: String(d.code), message: String(d.message) }));
}

const ENUM = "enum Stage { New, user, Done }";
const inAggregate = (member: string) => `system S {
  subdomain D { context C has handlers { ${ENUM}
    aggregate A is optimisticallyConcurrent has crud {
      stage: Stage  was: Stage?  title: string  n: int
      ${member}
    }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: none port: 3000 }
}`;
const value = (match: string, type = "string") => inAggregate(`derived d: ${type} = ${match}`);
const statement = (match: string) => inAggregate(`operation go() { ${match} }`);
const inPage = (rest: string, framework = "react") =>
  bindUiApis(`system S {
    subdomain D { context C has handlers { ${ENUM} aggregate A has crud { stage: Stage } } }
    api AApi has routes(of: D)
    storage pg { type: postgres }
    resource st { for: C, kind: state, use: pg }
    ui W { framework: ${framework}  page P { route: "/p"  state { stage: Stage = New  n: int = 0 } ${rest} } }
    deployable api { platform: node contexts: [C] dataSources: [st] serves: AApi port: 3000 }
    deployable web { platform: web${designClauseFor(framework)} targets: api, ui: W, port: 3001 }
  }`);

const ALL = 'New => "a", user => "b", Done => "c"';

describe("match over an enum value", () => {
  const legal: Record<string, string> = {
    "an arm for every value": value(`match stage { ${ALL} }`),
    "a qualified value": value('match stage { Stage.New => "a", else => "b" }'),
    "a `null` arm on a value that may be absent": value(`match was { ${ALL}, null => "d" }`),
    "`else` for the absent value": value('match was { New => "a", else => "b" }'),
    "a statement with an arm for every value": statement(
      "match stage { New => { stage := user } user => { stage := Done } Done => { } }",
    ),
    "a function's parameter": inAggregate(`function f(s: Stage): string = match s { ${ALL} }`),
    "page elements": inPage(
      'body: Stack { match stage { New => Text { "a" }, user => Text { "b" }, Done => Text { "c" } } }',
    ),
    "a value in a page action": inPage(
      'action go() { n := match stage { New => 1, else => 2 } } body: Button { "x", onClick: go }',
    ),
  };
  for (const [what, src] of Object.entries(legal)) {
    it(`accepts ${what}`, async () => {
      expect(await errors(src)).toEqual([]);
    });
  }

  const refused: Record<string, [src: string, code: string, says: string]> = {
    "a value without an arm": [
      value('match stage { New => "a", Done => "b" }'),
      "loom.match-non-exhaustive",
      "no value for 'user'",
    ],
    "an absent value without an arm": [
      value(`match was { ${ALL} }`),
      "loom.match-non-exhaustive",
      "no value for 'null'",
    ],
    "a statement that misses a value": [
      statement("match stage { New => { stage := Done } }"),
      "loom.match-non-exhaustive",
      "does nothing for 'user', 'Done'",
    ],
    "page elements that miss a value": [
      inPage('body: Stack { match stage { New => Text { "a" }, Done => Text { "c" } } }'),
      "loom.match-non-exhaustive",
      "'user'",
    ],
    "a statement in a page action": [
      inPage(
        'action go() { match stage { New => { n := 1 } else => { n := 2 } } } body: Button { "x", onClick: go }',
      ),
      "loom.variant-match-placement",
      "`match stage { … }`, to a state field",
    ],
    "a second arm for a value": [
      value(`match stage { ${ALL}, New => "d" }`),
      "loom.match-duplicate-variant",
      "a second arm for 'New'",
    ],
    "a name the enum does not have": [
      value(`match stage { ${ALL}, Gone => "d" }`),
      "loom.match-unknown-variant",
      "Its values are New, user, Done.",
    ],
    "a value of another enum": [
      value(`match stage { ${ALL}, Level.Low => "d" }`),
      "loom.match-unknown-variant",
      "'Level.Low' is not a value of enum 'Stage'",
    ],
    "a `null` arm on a value that is always there": [
      value(`match stage { ${ALL}, null => "d" }`),
      "loom.match-unknown-variant",
      "never null",
    ],
    "a binding": [
      value('match stage { New n => "a", else => "b" }'),
      "loom.match-unknown-variant",
      "Write 'New => …' without 'n'",
    ],
    "a `null` arm on another subject": [
      value('match title { null => "a", else => "b" }'),
      "loom.match-unknown-variant",
      "belongs to a 'match' on an enum value",
    ],
    "a language word as an arm on another subject": [
      value('match title { user => "a", else => "b" }'),
      "loom.match-unknown-variant",
      "'user' names no type",
    ],
  };
  for (const [what, [src, code, says]] of Object.entries(refused)) {
    it(`refuses ${what}`, async () => {
      const [e, ...more] = await errors(src);
      expect(more).toEqual([]);
      expect(e).toMatchObject({ code });
      expect(e!.message).toContain(says);
    });
  }

  it("judges each arm's value against the type it fills", async () => {
    const found = await errors(value('match stage { New => 1, user => "b", Done => 3 }', "int"));
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain('user => "b"');
  });

  it("prints back as written, a value named by a language word included", async () => {
    const model = async (src: string) => (await parseString(src)).model.members[0]!;
    const printed = printStructural(
      await model(
        `system S { subdomain D { context C { ${ENUM} aggregate A is optimisticallyConcurrent {
          was: Stage?
          derived d: string = match was { New => "a", user => "b", Done => "c", null => "d" }
          operation go() { match was { user => { was := New } null => { was := Done } else => { } } }
        } } } }`,
      ),
    );
    for (const arm of ['New => "a"', 'user => "b"', 'null => "d"', "user => { was := New }"])
      expect(printed).toContain(arm);
    expect(printStructural(await model(printed))).toBe(printed);
  });

  it("renders page markup and a value in a page action on React", async () => {
    const files = await generateSystemFiles(
      inPage(
        "action go() { n := match stage { New => 1, else => 2 } } " +
          'body: Stack { match stage { New => Text { "first" }, user => Text { "second" }, Done => Text { "third" } },  Button { "x", onClick: go } }',
      ),
    );
    const page = [...files].find(
      ([p]) => /pages\/.*\.tsx$/.test(p) && files.get(p)!.includes("first"),
    );
    // No compile or booted tier covers a `match` on page state; the wiring is
    // read off the page.
    expect(page?.[1]).toMatch(
      /stage === "New"\)* \?[\s\S]*first[\s\S]*stage === "user"\)* \?[\s\S]*second[\s\S]*third/,
    );
    expect(page?.[1]).toMatch(/setN\(\(*stage === "New"\)* \? 1 : 2\)*;/);
  });

  it("is refused on a frozen backend and a frozen ui framework", async () => {
    const backend = (platform: string) => `system S {
      subdomain D { context C has handlers { ${ENUM} aggregate A has crud { stage: Stage  derived d: string = match stage { ${ALL} } } } }
      api AApi has routes(of: D)
      storage pg { type: postgres }
      resource st { for: C, kind: state, use: pg }
      deployable api { platform: ${platformSource(platform)} contexts: [C] dataSources: [st] serves: AApi port: 3000 }
    }`;
    expect(await errors(backend("node"))).toEqual([]);
    for (const platform of ["dotnet", "java", "python", "elixir"]) {
      const found = await errors(backend(platform));
      expect(
        found.map((e) => e.code),
        platform,
      ).toContain("loom.target-frozen-unsupported");
      expect(found.map((e) => e.message).join("\n")).toContain("a `match` on an enum value");
    }
    const page = 'body: Stack { match stage { New => Text { "a" }, else => Text { "b" } } }';
    const found = await errors(inPage(page, "vue"));
    expect(found.map((e) => e.message).join("\n")).toContain("a `match` on an enum value");
  });
});
