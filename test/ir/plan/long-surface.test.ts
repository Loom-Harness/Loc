import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import type { LoomDiagnostic } from "../../../src/ir/validate/checks/diagnostic.js";
import { validateFrozenTargets } from "../../../src/ir/validate/checks/frozen-target-checks.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { parseValid } from "../../_helpers/index.js";
import { systemsOf } from "../../_helpers/system-view.js";

// A `long` that reaches the wire is a decimal string, which only the live
// targets render.  Inside one body it stays a host integer, on every target.

const refused = async (src: string): Promise<string[]> => {
  const diags: LoomDiagnostic[] = [];
  for (const sys of systemsOf(enrichLoomModel(lowerModel(await parseValid(src)))))
    validateFrozenTargets(sys, diags, ["type:long@wire"]);
  return diags.map((d) => `${d.code} ${d.source}`);
};

const system = (members: string, platform: string, ui = "") =>
  bindUiApis(`
system W {
  subdomain Sales {
    context Orders has handlers {
      ${members}
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable api { platform: ${platform}${platform === "elixir" ? " design: coreComponents" : ""}, contexts: [Orders], dataSources: [st], serves: SalesApi, port: 3000 }
  ${ui}
}`);

const aggregate = (body: string) => `aggregate Video has crud { title: string  ${body} }`;

const FROZEN = ["dotnet", "java", "python", "elixir"];

describe("a `long` on the wire", () => {
  it.each([
    ["a field", aggregate("views: long"), "Orders.Video.views"],
    ["a derived field", aggregate("n: int  derived big: long = n"), "Orders.Video.big"],
    [
      "an operation's parameter",
      aggregate("operation add(by: long) { title := string(by) }"),
      "Orders.Video.add.by",
    ],
    ["a value object's field", "valueObject Range { low: long }", "Orders.Range.low"],
    ["an event's field", "event Seen { views: long[] }", "Orders.Seen.views"],
    [
      "a find's parameter",
      `${aggregate("n: int")} repository Videos for Video { find above(least: long): Video[] where this.n > least }`,
      "Orders.above.least",
    ],
  ])("is refused for %s on a frozen backend", async (_, members, source) => {
    for (const platform of FROZEN) {
      const found = await refused(system(members, platform));
      expect(found, platform).toEqual([`loom.target-frozen-unsupported ${source}`]);
    }
    expect(await refused(system(members, "node"))).toEqual([]);
  });

  it("is refused once per member, not once per record that carries it", async () => {
    const members = aggregate("views: long  likes: long");
    expect(await refused(system(members, "java"))).toEqual([
      "loom.target-frozen-unsupported Orders.Video.views",
      "loom.target-frozen-unsupported Orders.Video.likes",
    ]);
  });

  it("is refused for a literal past 2^53, which a double cannot hold", async () => {
    const wide = (digits: string) =>
      aggregate(`operation big() { title := string(${digits}) }`);
    expect(await refused(system(wide("9007199254740993"), "java"))).toHaveLength(1);
    expect(await refused(system(wide("9007199254740991"), "java"))).toEqual([]);
  });

  it("stays allowed inside a body", async () => {
    const members = aggregate(
      "from: datetime  operation age() { title := string((now() - from).toDays()) }",
    );
    for (const platform of FROZEN)
      expect(await refused(system(members, platform)), platform).toEqual([]);
  });

  it.each([
    ["react", ", design: shadcn", 0],
    ["react", ", design: mantine", 1],
    ["vue", ", design: vuetify", 1],
  ])("follows the ui over a live backend: %s%s", async (framework, design, count) => {
    const ui = `ui Web { framework: ${framework}  page X { route: "/x"  title: "X"  body: Text { "x" } } }
  deployable web { platform: web, targets: api, port: 3001${design}, ui: Web { SalesApi: api } }`;
    expect(await refused(system(aggregate("views: long"), "node", ui))).toHaveLength(count);
  });
});
