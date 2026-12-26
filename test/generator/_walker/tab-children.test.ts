// ---------------------------------------------------------------------------
// A `Tab` panel renders EVERY body child — every one after the first was
// dropped, on all SEVEN targets (A7, the #2567 `Card` class).
//
// `emitTabs` read the panel body as ONE expression (`tabPositionals[1]`).  So
// `Tab { "Ovw", Text { "A" }, Text { "B" } }` rendered `A` and silently deleted
// `B` — while the exact same body under a `Stack` worked.  The give-away that
// it was a DROP rather than a language limit: the deleted literal still
// reached `contracts/messages.en.json`, so translators got a key nothing renders.
//
// A tab panel is a children container like `Stack`/`Card` and now joins its
// children the same way.  The two packs that emit a PROGRAMMING LANGUAGE take
// them UNJOINED (`bodyChildren`) and join them their own way: an F#
// `prop.children [ … ]` list needs `;` between elements (a bare newline reads
// as function application — §24) and a Dart `TabBarView` takes exactly ONE
// widget per tab, so several fold into a `Column`.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles, generateSystemFilesUnchecked } from "../../_helpers/generate.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

/** Which deployable platform hosts a given ui framework. */
const HOST: Record<string, string> = {
  react: "web",
  vue: "web",
  svelte: "web",
  angular: "web",
  feliz: "feliz",
  flutter: "flutter",
};

const sys = (framework: string, body: string) =>
  bindUiApis(`
system TabChildren {
  subdomain S {
    context Ops has handlers {
      aggregate Job { name: string }
    }
  }
  ui App {
    framework: ${framework}
    page Home {
      route: "/"
      body: ${body}
    }
  }
  api OpsApi has routes(of: S)
  storage primary { type: postgres }
  resource st { for: Ops, kind: state, use: primary }
  deployable api { platform: node contexts: [Ops] dataSources: [st] serves: OpsApi port: 4400 }
  deployable app { platform: ${HOST[framework]}${designClauseFor(framework)} targets: api ui: App port: 3007 }
}`);

/** The emitted page source, whatever file the framework puts it in. */
async function pageSource(framework: string, body: string, refused?: string): Promise<string> {
  const source = sys(framework, body);
  const files = await (refused
    ? generateSystemFilesUnchecked(source, refused)
    : generateSystemFiles(source));
  let out = "";
  for (const [p, c] of files) {
    if (/\/pages?\/|\/routes\/|App\.fs$|\.dart$|home\.(tsx|vue|svelte|ts|html)$/.test(p)) {
      out += `\n${c}`;
    }
  }
  expect(out, `no page source emitted for ${framework}`).not.toBe("");
  return out;
}

/** The rendered marker, ignoring the message catalog: the dropped literal was
 *  always PRESENT in `contracts/messages.en.json`, so a bare `toContain("second")`
 *  over the whole tree would have passed against the bug. */
const rendered = (src: string, text: string): boolean =>
  src.split("\n").some((l) => l.includes(text) && !/^\s*["']?(page|pack)\./.test(l.trim()));

describe("a Tab panel keeps every body child", () => {
  for (const framework of Object.keys(HOST)) {
    it(`${framework} — the second panel child still renders`, async () => {
      const src = await pageSource(
        framework,
        `Tabs { Tab { "Ovw", Text { "tab-first" }, Text { "tab-second" } } }`,
      );
      expect(rendered(src, "tab-first"), `${framework} lost the FIRST child`).toBe(true);
      expect(rendered(src, "tab-second"), `${framework} dropped the Tab's second child`).toBe(true);
    });
  }

  it("a single-child Tab is unchanged — no separator, no Column fold", async () => {
    const react = await pageSource("react", `Tabs { Tab { "Ovw", Text { "only-child" } } }`);
    expect(rendered(react, "only-child")).toBe(true);
    const flutter = await pageSource("flutter", `Tabs { Tab { "Ovw", Text { "only-child" } } }`);
    expect(flutter).not.toContain(
      "crossAxisAlignment: CrossAxisAlignment.start, children: <Widget>[Text",
    );
  });

  it("a bodyless Tab still renders its placeholder comment", async () => {
    const src = await pageSource(
      "react",
      `Tabs { Tab { "Ovw" } }`,
      "a live ui with an incomplete page is refused; what the walker writes in its place is the subject",
    );
    expect(src).toContain("missing tab body");
  });
});
