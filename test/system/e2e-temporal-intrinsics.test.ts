// A `test e2e` body holds a `date` / `datetime` as its wire string, so their
// intrinsics render over strings: `today().year()` verbatim is a TypeError.
// The rendered expression is evaluated, since the fixture suite is not booted
// here.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const SRC = `
system S {
  function monthKey(d: date): int = d.year() * 100 + d.month()
  subdomain Sales {
    context C has handlers {
      aggregate Task has crud { title: string  due: date }
    }
  }
  api A has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
  test e2e "dates" against api {
    let fromFunction = monthKey(today())
    let fromBody = now().toDate().year() * 100 + today().month()
    expect(fromFunction).toBe(fromBody)
  }
}
language Domain { term Task { plural: Tasks } }
`;

describe("date intrinsics in a test e2e", () => {
  it("evaluate to the parts of today's date", async () => {
    const files = await generateSystemFiles(SRC);
    const suite = [...files].find(([path]) => path.startsWith("e2e/") && path.endsWith(".test.ts"));
    expect(suite).toBeDefined();
    const now = new Date();
    for (const name of ["fromFunction", "fromBody"]) {
      const expr = new RegExp(`const ${name} = (.*);$`, "m").exec(suite![1])?.[1];
      expect(expr, name).toBeDefined();
      expect(new Function(`return ${expr};`)(), name).toBe(
        now.getUTCFullYear() * 100 + now.getUTCMonth() + 1,
      );
    }
  });
});
