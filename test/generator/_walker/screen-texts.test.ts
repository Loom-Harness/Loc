// Which literal of a page is a text (`src/generator/_walker/screen-texts.ts`):
// one that only ever reaches the screen is catalogued, one whose value the app
// also uses is left as written and reported.  The other half, that the page then
// shows the translation, is `test/behavioral/visitor-ui.mjs`.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { buildMessageCatalog, untranslatedTexts } from "../../../src/system/i18n-catalog.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";

const VISITOR = readFileSync("test/behavioral/visitor-ui/visitor-ui.ddd", "utf8");

async function textsOf(uiBody: string, design = "shadcn") {
  const source = `system S {
    subdomain D { context C has handlers { aggregate Item has crud { title: string } } }
    api A has routes(of: D)
    storage primary { type: postgres }
    resource st { for: C, kind: state, use: primary }
    ui Web { ${uiBody} }
    deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
    deployable web { platform: web design: ${design} targets: api ui: Web { A: api } port: 3001 }
  }`;
  const { model } = await parseString(source, { validate: false });
  const sys = enrichLoomModel(lowerModel(model)).systems[0]!;
  const catalog = buildMessageCatalog(sys);
  return {
    texts: Object.entries(catalog)
      .filter(([key]) => key.startsWith("Web.") && !key.includes(".name."))
      .map(([, text]) => text)
      .sort(),
    asWritten: untranslatedTexts(sys)
      .map((t) => `${t.where} ${t.name}: ${t.text}`)
      .sort(),
  };
}

const page = (state: string, body: string, rest = "") =>
  `page P { route: "/p" state { ${state} } ${rest} body: Stack { ${body} } }`;

describe("a literal that only reaches the screen is catalogued", () => {
  it("through a state field, also when the field is tested for being empty", async () => {
    const r = await textsOf(
      page(
        "note: string",
        `match { note != "" => Text { note }  else => Text { "Nothing yet" } }, Button { "Go", onClick: go }`,
        `action go() { note := "Done" }`,
      ),
    );
    expect(r).toEqual({ texts: ["Done", "Go", "Nothing yet"], asWritten: [] });
  });

  it("through one name into another", async () => {
    const r = await textsOf(
      page(
        "open: bool",
        "Text { line }",
        `derived word: string = open ? "Open" : "Shut" derived line: string = word`,
      ),
    );
    expect(r).toEqual({ texts: ["Open", "Shut"], asWritten: [] });
  });

  it("in a sentence built around data, as one message", async () => {
    const r = await textsOf(page("left: int", 'Text { left > 0 ? `Only {left} left` : "" }'));
    expect(r).toEqual({ texts: ["Only {left} left"], asWritten: [] });
  });
});

it("a toast of an `on` handler is catalogued under the key the app asks for", async () => {
  const files = await generateSystemFiles(`system S {
    subdomain D { context C has handlers {
      published event Accepted { item: Item id  title: string }
      channel Live { carries: Accepted, delivery: broadcast, retention: ephemeral }
      projection Tally key: item { item: Item id  n: int  on(a: Accepted) { n += 1 } }
      aggregate Item has crud { title: string  operation accept() { emit Accepted { item: id, title: title } } }
    } }
    api A has routes(of: D)
    storage primary { type: postgres }
    resource st { for: C, kind: state, use: primary }
    ui Web {
      page P { route: "/p" body: Text { "home" } }
      on C.Accepted(e) { toast("accepted")  toast("Took " + e.title) }
      on Tally.updated(k) { toast("counted") }
    }
    deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
    deployable web { platform: web design: shadcn targets: api ui: Web port: 3001 }
  }`);
  const texts = (json: string) =>
    Object.entries(JSON.parse(files.get(json)!) as Record<string, string>)
      .filter(([key]) => key.startsWith("Web.on."))
      .map(([, text]) => text)
      .sort();
  expect(texts("web/src/locales/en.json")).toEqual(["Took {title}", "accepted", "counted"]);
  expect(texts("contracts/messages.en.json")).toEqual(["Took {title}", "accepted", "counted"]);
  const handlers = files.get("web/src/components/RealtimeHandlers.tsx")!;
  const shipped = JSON.parse(files.get("web/src/locales/en.json")!) as Record<string, string>;
  const asked = [...handlers.matchAll(/\bt\("([\w.]+)", "/g)].map((m) => m[1]!);
  expect(asked).toHaveLength(3);
  expect(asked.filter((key) => !(key in shipped))).toEqual([]);
});

describe("a literal the app uses as a value stays as written", () => {
  const cases: [string, string][] = [
    ["compared", `Text { tab }, match { tab == "Open" => Text { tab }  else => Text { tab } }`],
    ["bound to an input", `Text { tab }, Field { bind: tab }`],
    [
      "sent to the server",
      `Text { tab }, QueryView { of: A.listItems(sortKey: tab), data: r => Text { tab } }`,
    ],
  ];
  it.each(cases)("%s", async (_how, body) => {
    const r = await textsOf(page(`tab: string = "Open"`, body));
    expect(r).toEqual({ texts: [], asWritten: ["page P tab: Open"] });
  });

  it("when only the name it flows into is compared", async () => {
    const r = await textsOf(
      page(
        `tab: string = "Open"`,
        `Text { tab }, Text { shown }, Text { shown == "Open" ? "1" : "2" }`,
        "derived shown: string = tab",
      ),
    );
    expect(r.texts).toEqual([]);
    expect(r.asWritten).toContain("page P tab: Open");
  });

  it("when a condition behind a shown name compares it", async () => {
    // `kind` is shown, and its use hides in the condition of another shown name.
    const r = await textsOf(
      page(
        `kind: string = "Big"`,
        "Text { kind }, Text { line }",
        `derived line: string = kind == "Big" ? "A lot" : "A bit"`,
      ),
    );
    expect(r).toEqual({ texts: ["A bit", "A lot"], asWritten: ["page P kind: Big"] });
  });
});

it("a frozen design pack keeps the catalog it had", async () => {
  const r = await textsOf(page("open: bool", `Text { open ? "Open" : "Shut" }`), "mantine");
  expect(r).toEqual({ texts: [], asWritten: [] });
});

it("every key the React app looks up is in the catalog it ships", async () => {
  const files = await generateSystemFiles(VISITOR);
  const shipped = JSON.parse(files.get("web/src/locales/en.json")!) as Record<string, string>;
  const asked = new Set<string>();
  for (const [path, source] of files) {
    if (!path.startsWith("web/src/") || !/\.tsx?$/.test(path)) continue;
    for (const m of source.matchAll(/\bt\("([\w.]+)", "/g)) asked.add(m[1]!);
  }
  expect(asked.size).toBeGreaterThan(20);
  expect([...asked].filter((key) => !(key in shipped))).toEqual([]);
});
