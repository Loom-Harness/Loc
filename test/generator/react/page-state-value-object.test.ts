// A page cell typed as a value object: one declared at the root has a type a page can
// spell, its initial value is a plain object, and a copy of a computed value is built from
// one read of it.  Spelling, since no booted tier compiles this page: the generated page
// typechecks with exactly these lines.

import { expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const MODEL = `
valueObject Geo { lat: int  lng: int }
system W {
  subdomain D { context C has handlers { aggregate Home has crud { at: Geo } } }
  api A has routes(of: D) { }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui Web {
    component Pin(at: Geo) {
      state { start: Geo = Geo { lat: 3, lng: 4 } }
      body: Text { string(at.lat + start.lng) }
    }
    page P {
      route: "/p"
      state { at: Geo = Geo { lat: 1, lng: 2 } }
      action north() { at := (at.lat > 5 ? at : Geo { lat: 0, lng: 9 }) with { lat: 90 } }
      body: Stack { Pin { at: at with { lng: 8 } }, Button { "N", onClick: north } }
    }
  }
  deployable d { platform: node, contexts: [C], dataSources: [st], serves: A, port: 4000 }
  deployable w { platform: web, targets: d, ui: Web, port: 3000, design: shadcn }
}
language Domain { term Home { plural: Homes } }`;

it("a value object in a page's and a component's state", async () => {
  const files = await generateSystemFiles(MODEL);
  const lines = (path: string) =>
    [...files.entries()]
      .find(([p]) => p.endsWith(path))![1]
      .split("\n")
      .filter((l) => /useState<|const north|<Pin/.test(l))
      .map((l) => l.trim());
  const cell = "{ lat: number; lng: number } | null | undefined";
  expect(lines("src/pages/p.tsx")).toEqual([
    `const [at, setAt] = useState<${cell}>(({ lat: 1, lng: 2 }));`,
    "const north = () => { setAt(((copied) => ({ lat: 90, lng: copied.lng }))((((at?.lat! > 5) ? at : ({ lat: 0, lng: 9 })))!)); };",
    "<Pin at={({ lat: at?.lat!, lng: 8 })} />",
  ]);
  expect(lines("src/components/Pin.tsx")).toEqual([
    `const [start, setStart] = useState<${cell}>(({ lat: 3, lng: 4 }));`,
  ]);
});
