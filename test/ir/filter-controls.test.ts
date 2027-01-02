// The bindings of the controls outside a form: what each admits, and where they are
// refused.  What they do on a page is the browser case `filter-bar-ui`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { controlTemplates } from "../../src/ir/plan/filter-controls.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseString } from "../_helpers/parse.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

const system = (body: string, framework = "react", design = designClauseFor(framework)) =>
  bindUiApis(`
system Demo {
  subdomain S { context C has handlers {
    enum Status { Open, Done }
    aggregate Order has crud { code: string  derived display: string = code }
  } }
  api A has routes(of: S)
  ui Web {
    framework: ${framework}
    page P {
      route: "/p"
      state {
        q: string?  text: string = ""  one: Status?  many: Status[]?  sure: bool?  who: Order id?
        day: date?  last: date?  due: date  from: datetime?  before: datetime?  n: int = 1  d: decimal = 1.5
      }
      body: Stack { ${body} }
    }
  }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable api { platform: node, contexts: [C], resources: [st], serves: A, port: 3000 }
  deployable web { platform: web${design}, targets: api, ui: Web, port: 3001 }
}`);

async function modelOf(source: string) {
  const { model, errors } = await parseString(source, { validate: true });
  expect(errors).toEqual([]);
  return enrichLoomModel(lowerModel(model));
}

async function errorsOf(body: string, framework?: string, design?: string): Promise<string[]> {
  return validateLoomModel(await modelOf(system(body, framework, design)))
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code}: ${d.message}`);
}

const BAR = `FilterBar { page: n,
  Field { "Q", bind: q }, SelectField { "Many", bind: many, multiple: true },
  SelectField { "Sure", bind: sure }, SelectField { "Who", bind: who },
  DateRangeField { "At", from: from, before: before }, DateRangeField { "Day", from: day, to: last },
  DateField { "On", bind: due }, NumberField { "D", bind: d } }`;

describe("the controls of a list", () => {
  it("takes every control, on the reference pair", async () => {
    expect(await errorsOf(BAR)).toEqual([]);
  });

  it.each([
    [`SelectField { "T", bind: text }`, "has nothing to offer"],
    [`SelectField { "M", bind: many }`, "Add `multiple: true`"],
    [`SelectField { "O", bind: one, multiple: true }`, "Make it a list"],
    [`DateField { "F", bind: from }`, "`DateField` binds a day"],
    [`DateField { "None" }`, "`DateField` binds a day"],
    [`DateRangeField { "R", from: day }`, "binds the two ends of a range"],
    [`DateRangeField { "R", from: from, to: before }`, "binds the two ends of a range"],
    [`DateRangeField { "R", from: due, to: last }`, "binds the two ends of a range"],
    [`FilterBar { page: d, Field { "Q", bind: q } }`, "the `int` state field"],
    [`FilterBar { MultilineField { "T", bind: text } }`, "`MultilineField` is an input of a form"],
  ])("refuses %s", async (body, said) => {
    const errors = await errorsOf(body);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("loom.ui-control-binding");
    expect(errors[0]).toContain(said);
  });

  it.each([
    ["vue", ", design: vuetify"],
    ["react", ", design: mantine"],
  ])("is refused on %s%s", async (framework, design) => {
    const said = (await errorsOf(BAR, framework, design)).join("\n");
    for (const what of [
      "`FilterBar`",
      "`DateField`",
      "`DateRangeField`",
      "`multiple:`",
      "without `options:`",
    ])
      expect(said).toContain(what);
  });

  it("names the pack templates a body needs, and none for the plain select", async () => {
    const templates = async (body: string) => {
      const page = (await modelOf(system(body))).systems[0]!.uis[0]!.pages[0]!;
      return [...new Set(controlTemplates(page.body!).map(([, t]) => t))].sort();
    };
    expect(await templates(BAR)).toEqual([
      "primitive-choice-field",
      "primitive-date-range-field",
      "primitive-draft-field",
      "primitive-filter-bar",
    ]);
    expect(await templates(`SelectField { "T", bind: text, options: ["A"] }`)).toEqual([]);
  });
});
