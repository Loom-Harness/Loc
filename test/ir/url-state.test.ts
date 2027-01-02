// `state persist: url { … }`: what the language admits and where it is refused.  What
// the page does with its address is the browser case `list-filter-ui`.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { buildFrontendContract } from "../../src/ir/contract/frontend-contract.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { deployableView } from "../../src/ir/util/tenancy-view.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { isPage } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseString } from "../_helpers/parse.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

const system = (ui: string, framework = "react", design = designClauseFor(framework)) =>
  bindUiApis(`
system Demo {
  subdomain S { context C has handlers {
    enum Status { Open, Done }
    valueObject Place { city: string }
    aggregate Order has crud { customerId: string }
  } }
  api A has routes(of: S)
  ui Web {
    framework: ${framework}
    ${ui}
  }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable api { platform: node, contexts: [C], resources: [st], serves: A, port: 3000 }
  deployable web { platform: web${design}, targets: api, ui: Web, port: 3001 }
}`);

const page = (state: string, body = `Text { "x" }`, more = "") =>
  `page P { route: "/p" ${state} body: ${body} } ${more}`;

async function codesOf(source: string): Promise<string[]> {
  const { model, errors } = await parseString(source, { validate: true });
  if (errors.length > 0) return errors;
  const loom = enrichLoomModel(lowerModel(model));
  return validateLoomModel(loom)
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");
}

const FIELDS = `q: string = ""  status: Status[] = [Status.Open]  only: Status?  many: Status[]?
  n: int = 1  l: long  d: decimal = 0.5  m: money?  b: bool = true  day: date?  at: datetime?
  who: Order id?  ids: Order id[]`;

describe("state persist: url", () => {
  it("admits every type a text spells, one, optional or a list", async () => {
    expect(await codesOf(system(page(`state persist: url { ${FIELDS} }`)))).toEqual([]);
  });

  it.each([
    ["place: Place?", "loom.state-url-field-invalid"],
    ["file: File?", "loom.state-url-field-invalid"],
    ['lang: string = ""', "loom.state-url-name-taken"],
    ['kept: string = ""', "loom.state-url-name-taken"],
  ])("refuses `%s`", async (field, code) => {
    const store = `store S persist: url { state { kept: string = "" } }`;
    expect(
      await codesOf(system(page(`state persist: url { ${field} }`, undefined, store))),
    ).toEqual([code]);
  });

  it("refuses a start value that differs between two visits", async () => {
    const ui = `page P(k: string) { route: "/p/:k" state persist: url { q: string = k } body: Text { q } }`;
    expect(await codesOf(system(ui))).toEqual(["loom.state-url-init-not-constant"]);
  });

  it("refuses a password", async () => {
    const ui = page(`state persist: url { pw: string = "" }`, `PasswordField { "Key", bind: pw }`);
    expect(await codesOf(system(ui))).toEqual(["loom.state-url-password"]);
  });

  it("refuses another place, and a host with no address", async () => {
    const other = await codesOf(system(page(`state persist: session { q: string = "" }`)));
    expect(other.join()).toContain("unknown place 'session'");
    const component = await codesOf(
      system(`component Box() { state persist: url { q: string = "" } body: Text { q } }`),
    );
    expect(component.join()).toContain("a component has no address");
    const store = await codesOf(system(`store S { state persist: url { q: string = "" } }`));
    expect(store.join()).toContain("a store has no address");
  });

  it("is refused on a frozen framework and a frozen pack", async () => {
    const ui = page(`state persist: url { q: string = "" }`, "Text { q }");
    for (const [framework, design] of [
      ["vue", undefined],
      ["react", ", design: mantine"],
    ] as const)
      expect(await codesOf(system(ui, framework, design))).toContain(
        "loom.target-frozen-unsupported",
      );
  });

  it("prints as written", async () => {
    const { model } = await parseString(system(page(`state persist: url { q: string = "" }`)));
    const block = AstUtils.streamAst(model).find(isPage);
    expect(block && printStructural(block)).toContain("state persist: url {");
  });

  it("sorts by the columns of the route's own context, where another has an aggregate of that name", async () => {
    const source = bindUiApis(`
system Demo {
  subdomain S { context C has handlers { aggregate Order has crud { customer: string } } }
  subdomain T { context D has handlers { aggregate Order has crud { weight: int } } }
  api A has routes(of: S)
  api B has routes(of: T)
  ui Web {
    page P {
      route: "/p"
      state persist: url { key: string = ""  dir: string = "" }
      body: QueryView { of: A.listOrder(page: 1, pageSize: 10, sortKey: key, sortDir: dir), data: rows => Text { "x" } }
    }
  }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  resource su { for: D, kind: state, use: primary }
  deployable api { platform: node, contexts: [C], resources: [st], serves: A, port: 3000 }
  deployable other { platform: node, contexts: [D], resources: [su], serves: B, port: 3002 }
  deployable web { platform: web design: shadcn, targets: api, ui: Web, port: 3001 }
}`);
    expect(await codesOf(source)).toEqual([]);
    const { model } = await parseString(source, { validate: false });
    const loom = enrichLoomModel(lowerModel(model));
    const [sys] = loom.systems;
    const web = sys!.deployables.find((d) => d.name === "web")!;
    const contract = JSON.stringify(buildFrontendContract(loom, deployableView(sys!, web)));
    const columns = [...contract.matchAll(/"sortColumns":(\[[^\]]*\])/g)].map((m) => m[1]!);
    expect(columns.length).toBeGreaterThan(0);
    for (const list of columns) {
      expect(JSON.parse(list)).toContain("customer");
      expect(JSON.parse(list)).not.toContain("weight");
    }
  });
});
