// A `<W>Instance` record names state its workflow keeps, as the workflow keeps it.  A
// refused model emits nothing, so no booted tier can carry these; a record that leaves
// state out boots in `workflow-instance-record`.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { toLoomModel } from "../../_helpers/ir.js";
import { parseString } from "../../_helpers/parse.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

const refused = async (fields: string, platform = "node", observe = "") => {
  const { model, errors } = await parseString(`system S {
  user { id: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C {
    ${observe}
    aggregate Order { code: string  create(code: string) { code := code } }
    workflow Ship { order: Order id  total: money  note: string?
      create(order: Order id, total: money): Ship { order := order  total := total  return this } }
    response OrderResponse { code: string }
    response ShipInstance { ${fields} }
    query One { k: Order id }
    queryHandler One(q: One): ShipInstance { let r = Ship.instance(q.k)  return r }
  } }
  api Api { route GET "/ships/{k}" send C.One }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [C], dataSources: [st], serves: Api, port: 3000, auth: required }
}
language Domain { term Order { plural: Orders }  term Ship { plural: Ships }  term Seen { plural: Seens } }`);
  expect(errors).toEqual([]);
  return validateLoomModel(await toLoomModel(model)).flatMap((d) =>
    d.severity === "error" ? [`${d.code} ${d.source}: ${d.message}`] : [],
  );
};

describe("a workflow's instance record", () => {
  it.each([
    ["the whole state", "order: Order id  total: money  note: string?"],
    ["part of it, without the key", "total: money"],
  ])("may name %s", async (_, fields) => {
    expect(await refused(fields)).toEqual([]);
  });

  it.each([
    [
      "state the workflow does not keep",
      "order: Order id  extra: string",
      "'extra' names no state",
    ],
    ["a field under another type", "order: Order id  total: string", "'total' does not carry"],
    [
      "an optional field as always present",
      "order: Order id  note: string",
      "'note' does not carry",
    ],
    ["a required field as optional", "order: Order id  total: money?", "'total' does not carry"],
  ])("cannot name %s", async (_, fields, says) => {
    const [hit, ...others] = await refused(fields);
    expect(others).toEqual([]);
    expect(hit).toContain("loom.payload-response-field C/ShipInstance");
    expect(hit).toContain(says);
  });

  it.each([
    "dotnet",
    "java",
    "python",
    "elixir",
  ])("names its key on %s, which renders no other shape", async (platform) => {
    expect(await refused("order: Order id", platform)).toEqual([]);
    const [hit, ...others] = await refused("total: money", platform);
    expect(others).toEqual([]);
    expect(hit).toContain("loom.target-frozen-unsupported C/ShipInstance");
  });

  it("names its key where the reads are recorded", async () => {
    const seen = `aggregate Seen is appendOnly { what: string  create(what: string) { } }
      response SeenResponse { what: string }
      observe onRead { Seen.create(what: served.id) }`;
    expect(await refused("order: Order id", "node", seen)).toEqual([]);
    const [hit, ...others] = await refused("total: money", "node", seen);
    expect(others).toEqual([]);
    expect(hit).toContain("loom.disclosure-unnamed C/ShipInstance");
  });
});
