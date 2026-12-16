// Page-level `derived` bindings on the Flutter frontend.  A `derived x = …` on a
// PAGE hoists one `final x = <dart>;` local into `build` (the page twin of a
// component's derived GETTER — `component-emit.ts`), in declaration order so a
// later one may read an earlier, and the body reads it BARE through the walker's
// `renderDerivedRead` seam.
//
// Before this the page walk was handed an EMPTY `derivedNames` set, so every
// page-level derived read fell through to the walker's give-up comment — and the
// pack then wrapped that Dart source in `Text('…')`, so the running app PRINTED
// `const SizedBox.shrink() /* ref: total */` on screen.  No Dart is compiled
// here; `generated-flutter-build.yml` owns the SDK gate.

import { describe, expect, it } from "vitest";
import { giveUpText } from "../../../src/generator/_walker/give-up.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

const PRELUDE = `
system S {
  api A with scaffoldApi(of: D)
  subdomain D { context C with scaffoldHandlers {
    aggregate Item { name: string }
    repository Items for Item {}
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
`;

const EPILOGUE = `
  deployable api1 { platform: node contexts: [C] dataSources: [st] serves: A port: 8081 }
  deployable app { platform: flutter targets: api1 ui: App { Shop: api1 } port: 3006 }
}
`;

const src = (ui: string): string => `${PRELUDE}\n${ui}\n${EPILOGUE}`;

async function pageSource(ddd: string, file: string): Promise<string> {
  const files = await generateSystemFiles(ddd);
  const page = [...files.entries()].find(([k]) => k.endsWith(file));
  expect(page, `no ${file}`).toBeDefined();
  return page![1];
}

describe("flutter page-level derived bindings", () => {
  it("defers a derived reaching a page-shell-only binding instead of naming it", async () => {
    const source = await pageSource(
      src(`
  ui App {
    framework: flutter
    api Shop: A
    page Home {
      route: "/"
      derived viaId: string = id
      body: Card { Text { viaId } }
    }
  }
`),
      "home_page.dart",
    );
    // The magic route `id` is bound only when a READ keys on it, so a derived
    // over one keeps its pre-existing drop rather than emitting Dart that names
    // nothing.  (A derived over a STORE field used to sit here too; W1.2 /
    // M-T1.28 taught the shell to hoist that binding — `derived-store-read.test.ts`.)
    expect(source).not.toContain("final viaId");
    // …and the give-up sentinel stays a WIDGET — never Dart source printed as text.
    expect(source).toContain(
      `const SizedBox.shrink() /* ${giveUpText("loom.unresolved-page-ref", "ref: viaId")} */`,
    );
    expect(source).not.toContain("Text('const SizedBox");
  });
});
