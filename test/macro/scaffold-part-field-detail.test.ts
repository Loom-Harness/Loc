// A field typed on an entity part (`lines: QuoteLine[]`) is the same part on
// the wire as `contains lines: QuoteLine[]`, so the scaffolded detail page
// shows it the same way: the two spellings generate the same project, byte for byte.
//
// Non-vacuity: the same model without the part field generates a different
// project, so an equality that held only because neither spelling rendered
// the part would fail here.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/index.js";

type Spelling = "field" | "contains" | "none";

const LINES: Record<Spelling, string> = {
  field: "lines: QuoteLine[]",
  contains: "contains lines: QuoteLine[]",
  none: "",
};

function model(spelling: Spelling): string {
  return bindUiApis(`
system Freight {
  subdomain Sales {
    context Sales has handlers {
      enum TransportMode { Air, Sea }
      aggregate Quote {
        reference: string
        ${LINES[spelling]}
        ${spelling === "none" ? "" : "entity QuoteLine { mode: TransportMode  price: money  transitDays: int }"}
      }
    }
  }
  api SalesApi has routes(of: Sales)
  ui Web has pages(of: [SalesApi]), home { }
  storage primary { type: postgres }
  resource st { for: Sales, kind: state, use: primary }
  deployable api { platform: node  contexts: [Sales]  dataSources: [st]  serves: SalesApi  port: 3000 }
  deployable web { platform: web design: shadcn  targets: api  ui: Web  port: 3001 }
}
`);
}

function sameFiles(a: Map<string, string>, b: Map<string, string>): string[] {
  const diffs: string[] = [];
  for (const p of new Set([...a.keys(), ...b.keys()])) if (a.get(p) !== b.get(p)) diffs.push(p);
  return diffs.sort();
}

describe("a field typed on an entity part shows on the detail page as a contained part does", () => {
  it("`lines: QuoteLine[]` and `contains lines: QuoteLine[]` generate the same project", async () => {
    const field = await generateSystemFiles(model("field"));
    const contains = await generateSystemFiles(model("contains"));
    const none = await generateSystemFiles(model("none"));
    expect(sameFiles(field, contains), "files that differ").toEqual([]);
    expect(sameFiles(contains, none).length, "the part reaches the project").toBeGreaterThan(0);
  }, 120_000);
});
