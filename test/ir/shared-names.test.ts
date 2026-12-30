// Two declarations of one name in one deployable (`src/ir/plan/shared-names.ts`):
// the names each gets, what nobody can name, what a frozen target refuses, and
// the stored rows an event left behind while it was the only one of its name.

import { describe, expect, it } from "vitest";
import { inboxConsumerKey } from "../../src/ir/plan/consumer-inbox.js";
import {
  deliveryPickSql,
  parkAmbiguousSql,
  renameStoredSql,
  storedNames,
  tenantBoundDestinations,
} from "../../src/ir/plan/delivery.js";
import { sharedNames, withSharedNames } from "../../src/ir/plan/shared-names.js";
import { unionReturn, variantTag } from "../../src/ir/stdlib/unions.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";
import { theSystem } from "../_helpers/system-view.js";

const KIND = {
  A: "published enum Kind { x }  published event Done { n: int }",
  B: "published enum Kind { y }  published event Done { m: int }",
  Far: "published valueObject Kind { z: int }  aggregate Row { n: int }",
};

async function model(
  p: { a?: string; b?: string; far?: string; hosts?: string; platform?: string } = {},
) {
  const { model: ast, errors } = await parseString(`system S {
    subdomain D {
      context Far { ${p.far ?? KIND.Far} }
      context A has handlers { ${p.a ?? KIND.A} }
      context B has handlers { ${p.b ?? KIND.B} }
    }
    storage pg { type: postgres }
    resource a { for: A, kind: state, use: pg }
    resource b { for: B, kind: state, use: pg }
    deployable d { platform: ${p.platform ?? "node"} contexts: [${p.hosts ?? "A, B"}] dataSources: [a, b] serves: none port: 4000 }
  }`);
  expect(errors).toEqual([]);
  const loom = toLoomModel(ast);
  const sys = theSystem(loom);
  const names = sharedNames(sys, sys.deployables[0]!);
  return {
    values: Object.fromEntries(names.values),
    ids: Object.fromEntries(names.ids),
    events: Object.fromEntries(names.events),
    view: withSharedNames(sys, sys.deployables[0]!),
    refused: validateLoomModel(loom).filter((d) => d.severity === "error"),
  };
}

describe("the names a deployable gives", () => {
  it("the first context listed keeps the bare name; both events take their context", async () => {
    const m = await model();
    expect(m.values).toEqual({ "B.Kind": "BKind" });
    expect(m.events).toEqual({ "A.Done": "A.Done", "B.Done": "B.Done" });
    expect(m.refused).toEqual([]);
    expect((await model({ hosts: "B, A" })).values).toEqual({ "A.Kind": "AKind" });
  });

  it("what a context reaches elsewhere comes last, an id beside an own aggregate included", async () => {
    const m = await model({ b: "aggregate Row { k: Far.Kind  far: Far.Row id  own: Row id }" });
    expect(m.values).toEqual({ "Far.Kind": "FarKind" });
    expect(m.ids).toEqual({ "Far.Row": "FarRow" });
  });

  it("names nothing where no name is shared", async () => {
    const m = await model({ b: "published enum Sort { y }" });
    expect([m.values, m.ids, m.events]).toEqual([{}, {}, {}]);
  });

  it("refuses a prefixed name that is declared too, naming both", async () => {
    const m = await model({ a: `${KIND.A}  enum BKind { q }` });
    expect(m.refused.map((d) => d.code)).toEqual(["loom.foreign-name-clash"]);
    expect(m.refused[0]!.message).toContain("'B.Kind' as 'BKind', and 'A.BKind' has that name");
  });

  it("refuses one that an event has which is only heard here", async () => {
    const far = `${KIND.Far}  published event ADone { row: Row id }`;
    const a = `${KIND.A}  projection Rows key: row { row: Far.Row id  n: int  on(e: Far.ADone) by e.row { n += 1 } }`;
    const clash = async (p: Parameters<typeof model>[0]) =>
      (await model(p)).refused
        .filter((d) => d.code === "loom.foreign-name-clash")
        .map((d) => d.message);
    const [said, ...rest] = await clash({ far, a });
    expect(rest).toEqual([]);
    expect(said).toContain("'A.Done' as 'ADone', and 'Far.ADone' has that name");
    expect(await clash({ far })).toEqual([]);
  });
});

describe("a union of namesakes", () => {
  const UNION = {
    far: "published valueObject Total { cents: int }",
    a: "valueObject Total { net: int }",
    b: `enum Sort { y }  aggregate Row is optimisticallyConcurrent {
      n: int
      operation theirs(s: Far.Total): Far.Total or string { return match { s.cents > 0 => s, else => "no" } }
    }`,
  };

  it("tags a variant with its declared name, whichever context comes first", async () => {
    for (const hosts of ["A, B", "B, A"]) {
      const m = await model({ ...UNION, hosts });
      expect(m.values).toEqual({ "Far.Total": "FarTotal" });
      const theirs = m.view.subdomains[0]!.contexts.find(
        (c) => c.name === "B",
      )!.aggregates[0]!.operations.find((o) => o.name === "theirs")!;
      const { name, variants } = unionReturn(theirs.returnType!)!;
      expect(name).toBe("FarTotalOrstring");
      expect(variants.map(variantTag)).toEqual(["Total", "string"]);
    }
  });

  it("gives two unions that differ only in a namesake a name each", async () => {
    const answer = (name: string, id: string) =>
      `operation ${name}(r: ${id}): ${id} or string { return match { n > 0 => r, else => "no" } }`;
    const m = await model({
      far: "aggregate Row { n: int }",
      a: "enum Sort { y }",
      b: `aggregate Row is optimisticallyConcurrent {
        n: int
        ${answer("mine", "Row id")}
        ${answer("theirs", "Far.Row id")}
      }`,
    });
    const b = m.view.subdomains[0]!.contexts.find((c) => c.name === "B")!;
    const names = b.aggregates[0]!.operations.flatMap(
      (o) => unionReturn(o.returnType!)?.name ?? [],
    );
    expect(names).toEqual(["RowIdOrstring", "FarRowIdOrstring"]);
  });

  it.each([
    ["value objects", "Total or Far.Total", "'C.Total' and 'Far.Total'"],
    ["ids", "Row id or Far.Row id", "'C.Row' and 'Far.Row'"],
  ])("refuses two %s of one name, naming both", async (_, answer, both) => {
    const { errors } = await parseString(`
      context Far { published valueObject Total { cents: int }  aggregate Row { n: int } }
      context C {
        valueObject Total { net: int }
        aggregate Row { n: int }
        payload Answer = ${answer}
      }`);
    expect(errors).toEqual([expect.stringContaining(`holds both ${both}`)]);
  });
});

describe("a listener of two events of one name", () => {
  const both = (second: string) => ({
    a: "aggregate Row { n: int }  published event Done { row: Row id }",
    b: `published event Done { row: A.Row id }
      projection Seen key: row {
        row: A.Row id  mine: int  theirs: int
        on(e: Done) by e.row { mine += 1 }
        on(e: ${second}) by e.row { theirs += 1 }
      }`,
  });

  it("hears each, and one of them only once", async () => {
    expect((await model(both("A.Done"))).refused).toEqual([]);
    expect((await model(both("Done"))).refused.map((d) => d.code)).toEqual([
      "loom.projection-duplicate-on",
    ]);
  });
});

describe("a frozen target holds one declaration of a name", () => {
  it.each([
    ["two hosted enums and events", {}, ["A.Done", "B.Done", "B.Kind"]],
    [
      "a foreign value object",
      { a: "enum Kind { x }  aggregate U { k: Far.Kind }", b: "enum Sort { y }" },
      ["Far.Kind"],
    ],
    [
      "a foreign id beside an own aggregate",
      { b: "aggregate Row { far: Far.Row id unchecked }", a: "enum Sort { y }" },
      ["Far.Row"],
    ],
  ])("%s", async (_, p, keys) => {
    const frozen = (await model({ ...p, platform: "java" })).refused;
    const said = frozen.filter(
      (d) =>
        d.code === "loom.target-frozen-unsupported" && d.message.includes("in the same deployable"),
    );
    expect(said.map((d) => /'(\w+\.\w+)'/.exec(d.message)?.[1]).sort()).toEqual(keys);
    expect((await model(p)).refused).toEqual([]);
  });
});

describe("a row stored under the other name of its event", () => {
  const context = (name: string, event: string) => ({ name, events: [{ name: event }] }) as never;
  const two = [context("Sales", "Sales.Placed"), context("Billing", "Billing.Placed")];
  const tables = { ref: () => "_outbox" } as never;
  const row = (event: string, owner: string) => ({
    event,
    destination: `Sales/fold/${owner}.Placed`,
  });

  it("is what its listener hears, where that is one event of the name", () => {
    const names = storedNames([row("Sales.Placed", "Deals"), row("Billing.Placed", "Bills")], two);
    expect(names).toEqual([
      { event: "Placed", destination: "Sales/fold/Deals.Placed", to: ["Sales.Placed"] },
      { event: "Placed", destination: "Sales/fold/Bills.Placed", to: ["Billing.Placed"] },
    ]);
    const sql = renameStoredSql(names, tables);
    expect(parkAmbiguousSql(names, tables)).toBeUndefined();
    expect(sql).toContain(
      "when d.type = 'Placed' and d.destination = 'Sales/fold/Deals.Placed' then 'Sales.Placed'",
    );
    expect(sql).not.toContain("dead_at");
  });

  it("is parked where the listener hears two", () => {
    const heard = ["Sales.Placed", "Billing.Placed"];
    const names = storedNames(
      heard.map((e) => row(e, "All")),
      two,
    );
    expect(names.map((n) => n.to)).toEqual([heard]);
    expect(renameStoredSql(names, tables)).toBeUndefined();
    const sql = parkAmbiguousSql(names, tables);
    expect(sql).toContain("set dead_at = now()");
    expect(sql).not.toContain("set type");
  });

  it("waits for its name before a pick", () => {
    const names = storedNames([row("Sales.Placed", "Deals")], two);
    expect(deliveryPickSql(tables, new Map(), names)).toContain(
      "and not (d.type = 'Placed' and d.destination = 'Sales/fold/Deals.Placed')",
    );
  });

  it("is the event again when the other one is gone, whatever its listener", () => {
    const names = storedNames(
      [row("Placed", "Deals"), row("Placed", "All")],
      [context("Sales", "Placed")],
    );
    expect(names).toEqual([{ event: "Sales.Placed", to: ["Placed"] }]);
    expect(renameStoredSql(names, tables)).toContain("when d.type = 'Sales.Placed' then 'Placed'");
  });

  it("is never of an event no context declares", () => {
    expect(() => storedNames([row("Lost", "Deals")], two)).toThrow("no context declares");
  });

  it("keeps the key of its listener, which names the event as declared", () => {
    const key = (event: string) => inboxConsumerKey("Sales", "fold", "Deals", event);
    expect(key("Sales.Placed")).toBe(key("Placed"));
  });
});

describe("the tenant a listener of two namesakes works in", () => {
  const events = ["Sales.Placed", "Billing.Placed"];
  const bound = (members: readonly (string | undefined)[]) => {
    const on = events.map((event, i) => ({
      event,
      param: "e",
      statements: [
        members[i] === undefined
          ? { kind: "emit" }
          : {
              kind: "with-tenant",
              org: { kind: "member", member: members[i], receiver: { kind: "ref", name: "e" } },
            },
      ],
    }));
    const contexts = [{ workflows: [{ name: "Books", subscriptions: on }] }] as never;
    const rows = events.map((event) => {
      const subscription = { workflow: "Books", trigger: "on", event, param: "e" };
      const destination = "Sales/on/Books.Placed";
      return [event, [{ kind: "listener", destination, event, subscription }]] as const;
    });
    return [...tenantBoundDestinations(new Map(rows) as never, contexts)];
  };

  it("is named by a field both events have, or by none", () => {
    expect(bound(["org", "org"])).toEqual([["Sales/on/Books.Placed", "org"]]);
    expect(bound(["org", "owner"])).toEqual([]);
    expect(bound(["org", undefined])).toEqual([]);
    expect(bound([undefined, "org"])).toEqual([]);
  });
});
