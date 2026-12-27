// A page starts its reads and permission probes when it opens, so none can take
// a value of the row a `data:` or a `For` binds later: `loom.api-call-argument`.
// A component that takes the value as a parameter can, and a link is built when
// it renders.

import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";

const errors = async (ui: string): Promise<string[]> => {
  const report = await validate(
    bindUiApis(`system S {
  subdomain D { context C has handlers {
    aggregate H has crud { f: string  operation ship(c: string) when f != "z" { f := c } }
    query ByPath { k: string }
    queryHandler ByPath(q: ByPath): string { return q.k }
  } }
  api A has routes(of: D) { route GET "/by-path/{k}" send C.ByPath }
  ui W { ${ui} }
  storage p { type: postgres }
  resource r { for: C, kind: state, use: p }
  deployable d { platform: node contexts: [C] dataSources: [r] serves: A port: 4000 }
  deployable w { platform: web targets: d ui: W design: shadcn port: 3000 }
}
language D { term H { plural: Hs } }`),
  );
  return report.diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
};

const one = (inner: string) =>
  `page P(id: H id) { route: "/p/:id" body: QueryView { of: A.getHById(id: id), data: r => ${inner} } }`;
const listed = (inner: string) =>
  `page P { route: "/p" body: QueryView { of: A.listHs(), data: rows => Stack { For { each: rows, r => ${inner} } } } }`;
const READ = 'QueryView { of: A.byPath(k: r.f + "x"), data: n => Text { `{n}` } }';
const PROBE = 'match { can A.shipH(id: r.id, c: "x") => Text { "yes" } else => Text { "no" } }';

describe("a page's call that takes a value of a row", () => {
  it.each([
    ["a read in a loaded record", one(READ), "byPath", "k"],
    ["a read in a list's row", listed(READ), "byPath", "k"],
    ["a probe in a loaded record", one(PROBE), "canShipH", "id"],
    ["a probe in a list's row", listed(PROBE), "canShipH", "id"],
  ])("refuses %s", async (_, ui, operation, arg) => {
    const found = await errors(ui);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`\`A.${operation}(…)\` with a value of 'r' as '${arg}'`);
  });

  it("admits the read in a component that takes the value", async () => {
    const read =
      "component Read(k: string) { body: QueryView { of: A.byPath(k: k), data: n => Text { `{n}` } } }";
    expect(await errors(`${read} ${one("Read { k: r.f }")}`)).toEqual([]);
    expect(await errors(`${read} ${listed("Read { k: r.f }")}`)).toEqual([]);
  });

  it("admits a read of the page's own values inside the row, and a link to the row", async () => {
    expect(
      await errors(one('QueryView { of: A.byPath(k: "x"), data: n => Text { `{n} {r.f}` } }')),
    ).toEqual([]);
    expect(await errors(listed('Anchor { "open", href: A.byPath(k: r.f) }'))).toEqual([]);
  });
});
