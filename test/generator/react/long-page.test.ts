import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { errorsIn } from "../../_helpers/generated-tsc.js";
import { generateSystemFiles } from "../../_helpers/index.js";

// A `long` in a page's state and expressions, run rather than read: a literal
// that is a JavaScript number shows another digit past 2^53, and throws beside
// a `bigint` the api client read.

const MODEL = bindUiApis(`
system S {
  subdomain D { context C has handlers { aggregate Video has crud { views: long } } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui Web {
    framework: react
    page Counter {
      route: "/"
      title: "Counter"
      state { seen: long = 9007199254740993 }
      derived next: long = seen + 2
      derived low: bool = seen == 5
      body: Stack { Text { next }, Text { low ? "low" : "high" } }
    }
  }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
  deployable web { platform: web, targets: api, port: 3001, design: shadcn, ui: Web { A: api } }
}
language Domain { term Video { plural: Videos } }`);

describe("a page that holds a `long`", () => {
  it("computes it as a bigint", async () => {
    const files = await generateSystemFiles(MODEL);
    const page = [...files].find(([p]) => p.endsWith("pages/counter.tsx"))![1];
    const part = (re: RegExp): string => {
      const found = re.exec(page)?.[1];
      expect(found, `${re} in\n${page}`).toBeDefined();
      return found!;
    };
    const run = new Function(`
      const seen = ${part(/useState<bigint>\((.*)\);/)};
      const next = ${part(/const next = useMemo\(\(\) => (.*), \[/)};
      const low = ${part(/const low = useMemo\(\(\) => (.*), \[/)};
      return { seen, next, low };`) as () => unknown;
    expect(run()).toEqual({ seen: 9007199254740993n, next: 9007199254740995n, low: false });
  });

  it("hands it to a route's read as a bigint, in the path and in the query", async () => {
    const model = fs.readFileSync("test/behavioral/long-ui.ddd", "utf8");
    const web = new Map(
      [...(await generateSystemFiles(model))]
        .filter(([p]) => p.startsWith("web_app/"))
        .map(([p, text]) => [p.slice("web_app/".length), text]),
    );
    web.set(
      "src/call.ts",
      'import { useListSeenAtLeast } from "./api/routes";\nuseListSeenAtLeast(1n, 7n);\n',
    );
    expect(errorsIn(web, ["src/call.ts"])).toEqual([]);
  });
});
