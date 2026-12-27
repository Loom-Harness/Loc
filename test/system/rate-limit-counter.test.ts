// Where the `rateLimited` counter is generated: the table and its migration,
// the store on both node adapters, the 429 in the served document and the
// database that keeps the counters.  What a call answers is the booted half,
// `test/fixtures/corpus/rate-limited.ddd`; this pins the wiring that tier does
// not see (a model that counts nothing, a deployable with two databases).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const LIMIT = "rateLimited(5, per: hours(1), by: currentUser.id)";
const STORE = "d/platform/rate-limit.store.ts";

const source = (o: { limit?: string; platform?: string; two?: boolean } = {}) => `
system S {
  user { id: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    ${o.two ? "context Other has handlers { aggregate Thing has crud { label: string } }" : ""}
    context C {
      command Go { k: string }
      command Run { k: string }
      commandHandler GoH(c: Go) ${o.limit ?? LIMIT} { }
      commandHandler Free(c: Run) { }
    }
  }
  api A { route POST "/go" send C.Go  route POST "/free" send C.Run }
  storage pg { type: postgres }
  resource s { for: C, kind: state, use: pg }
  ${o.two ? "storage first { type: postgres }  resource o { for: Other, kind: state, use: first }" : ""}
  deployable d {
    platform: ${o.platform ?? "node"}
    contexts: [${o.two ? "Other, " : ""}C]
    dataSources: [${o.two ? "o, " : ""}s]
    port: 3000
    serves: A
    auth: required
  }
}
language Domain { term Thing { plural: Things } }`;

describe("the rateLimited counter", () => {
  it.each([
    "node",
    "node { persistence: mikroorm }",
  ])("ships its table, migration and store on %s", async (platform) => {
    const files = await generateSystemFiles(source({ platform }));
    const sql = [...files]
      .filter(([p]) => p.endsWith(".sql"))
      .map(([, t]) => t)
      .join("\n");
    expect(sql).toMatch(
      /CREATE TABLE [^\n]*__rate_limit" \([^;]*PRIMARY KEY \("bucket", "key", "window_start"\)/,
    );
    expect(files.get(STORE)).toContain(
      "on conflict (bucket, key, window_start) do update set count =",
    );
  });

  it("ships neither for a model that counts nothing", async () => {
    const files = await generateSystemFiles(source({ limit: "" }));
    expect(files.has(STORE)).toBe(false);
    expect([...files.values()].join("\n")).not.toContain("rate_limit");
  });

  it("is declared as 429 on the limited route only", async () => {
    const files = await generateSystemFiles(source());
    const doc = JSON.parse(files.get("contracts/d.openapi.json")!);
    expect(Object.keys(doc.paths["/api/go"].post.responses)).toContain("429");
    expect(Object.keys(doc.paths["/api/free"].post.responses)).not.toContain("429");
  });

  it("counts on the deployable's own database when it keeps several", async () => {
    const files = await generateSystemFiles(source({ two: true }));
    const [own] = /name: "\w+"/.exec(files.get("d/platform/databases.ts")!)!;
    expect(files.get(STORE)).toContain(`onDatabase(${own.slice("name: ".length)}, sqlOf<`);
    // The handler itself runs on the other one.
    expect(files.get("d/c/dispatch.ts")).toMatch(
      /const work = request\.on\("(?!d")\w+"\)|work = \w+\.on\("(?!d")\w+"\)/,
    );
  });
});
