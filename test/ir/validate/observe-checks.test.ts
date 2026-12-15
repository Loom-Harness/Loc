// `observe` members: the phase-⑦ body rules, the event-log and mikroorm
// refusals, the frozen-target refusal, and the `append` statement an observer
// writes an append-only row with.

import { describe, expect, it } from "vitest";
import { diagMessage } from "../../../src/diagnostics/messages.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { observerAppends } from "../../../src/ir/plan/observers.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/parse.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

const VALID = `observe onCreate, onUpdate when qty > 2 {
          let d = qty - qty
          emit Bumped { by: d }
        }`;

const model = (
  opts: { observe?: string; aggHeader?: string; platform?: string; persistence?: string } = {},
) => `
system Shop {
  subdomain Sales {
    context Orders {
      event Bumped { by: int }
      aggregate Audit { note: string }
      aggregate Ledger with appendOnly {
        note: string
        qty: int
        create(note: string, qty: int) { }
      }
      aggregate Watched with appendOnly {
        note: string
        observe onCreate { emit Bumped { by: 1 } }
      }
      aggregate Order ${opts.aggHeader ?? ""} {
        name: string
        qty: int
        ${opts.observe ?? VALID}
        create(name: string, qty: int) { }
        operation bump() { qty := qty + 1 }
      }
      repository Orders for Order
      repository Audits for Audit
      repository Ledgers for Ledger
      repository Watcheds for Watched
    }
  }
  storage pg { type: postgres }
  resource sr { for: Orders, kind: state, use: pg }
  deployable api { platform: ${opts.persistence ? `node { persistence: ${opts.persistence} }` : platformSource(opts.platform ?? "node")}, contexts: [Orders], dataSources: [sr], port: 3000, serves: none }
}`;

async function lowered(opts: Parameters<typeof model>[0] = {}) {
  const parsed = await parseString(model(opts));
  expect(parsed.doc.parseResult.parserErrors.map((e) => e.message)).toEqual([]);
  return { parsed, loom: enrichLoomModel(lowerModel(parsed.model)) };
}

async function codes(opts: Parameters<typeof model>[0] = {}): Promise<string[]> {
  const { loom } = await lowered(opts);
  return validateLoomModel(loom).map((d) => d.code ?? "");
}

/** The phase-⑦ messages of the observer diagnostics. */
async function observeMessages(observe: string): Promise<string[]> {
  const { loom } = await lowered({ observe });
  return validateLoomModel(loom)
    .filter((d) => d.code?.startsWith("loom.observe-"))
    .map((d) => d.message);
}

/** The `Order` aggregate of a lowered model. */
async function order(observe: string) {
  const { parsed, loom } = await lowered({ observe });
  const agg = loom.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find(
    (a) => a.name === "Order",
  )!;
  return { agg, parsed };
}

describe("observe checks", () => {
  it("accepts a valid observer", async () => {
    const c = await codes({
      observe: `observe onCreate, onUpdate when qty > 2 { emit Bumped { by: qty } }`,
    });
    expect(c.filter((x) => x.startsWith("loom.observe-"))).toEqual([]);
    expect(
      (
        await codes({
          observe: `observe onUpdate when qty > 2 { let d = qty - persisted.qty
 emit Bumped { by: d } }`,
        })
      ).filter((x) => x.startsWith("loom.observe-")),
    ).toEqual([]);
  });

  it("refuses a statement that changes the host", async () => {
    expect(await codes({ observe: `observe onUpdate { qty := 1 }` })).toContain(
      "loom.observe-body-statement",
    );
  });

  it("refuses a statement nested in an if", async () => {
    expect(await codes({ observe: `observe onUpdate { if qty > 1 { qty := 1 } }` })).toContain(
      "loom.observe-body-statement",
    );
  });

  it("refuses an exists in the guard", async () => {
    expect(
      await codes({
        observe: `observe onUpdate when exists Audit as a where a.note == name { emit Bumped { by: 1 } }`,
      }),
    ).toContain("loom.observe-body-effect");
  });

  it("refuses creating a row", async () => {
    expect(
      await codes({
        observe: `observe onUpdate { let a = Audit.create(note: name)
 emit Bumped { by: 1 } }`,
      }),
    ).toContain("loom.observe-body-effect");
  });

  it("lowers a named-argument append to the create input, in the order written", async () => {
    const { agg } = await order(
      `observe onUpdate when qty != persisted.qty { Ledger.create(qty: qty, note: name) }`,
    );
    const appends = observerAppends(agg, "update");
    expect(appends).toHaveLength(1);
    const a = appends[0]!.append;
    expect(a.aggName).toBe("Ledger");
    expect(a.args.map((x) => x.name)).toEqual(["qty", "note"]);
    expect(a.args.map((x) => x.value.kind === "ref" && x.value.name)).toEqual(["qty", "name"]);
    expect(observerAppends(agg, "create")).toEqual([]);
  });

  it("lowers a positional append onto the declared create parameters", async () => {
    const { agg } = await order(`observe onDelete { if qty > 0 { Ledger.create(name, qty) } }`);
    const a = observerAppends(agg, "delete")[0]!.append;
    expect(a.args.map((x) => x.name)).toEqual(["note", "qty"]);
    expect(a.args.map((x) => x.value.kind === "ref" && x.value.name)).toEqual(["name", "qty"]);
  });

  it("accepts an append to an append-only aggregate", async () => {
    expect(
      await observeMessages(`observe onUpdate { Ledger.create(note: name, qty: qty) }`),
    ).toEqual([]);
  });

  it("checks an append's arguments like any create call", async () => {
    const { parsed } = await order(`observe onUpdate { Ledger.create(name, qty, qty) }`);
    expect(parsed.diagnostics.map((d) => d.code)).toContain("loom.create-args");
    const unknown = await order(`observe onUpdate { Ledger.create(note: name, size: qty) }`);
    expect(unknown.parsed.diagnostics.map((d) => d.code)).toContain("loom.create-unknown-field");
  });

  it("refuses an append to an aggregate that accepts updates or deletes", async () => {
    expect(await observeMessages(`observe onUpdate { Audit.create(note: name) }`)).toEqual([
      diagMessage("loom.observe-body-effect#append-mutable", {
        aggregate: "Order",
        target: "Audit",
      }),
    ]);
  });

  it("refuses an append to an aggregate with observers of its own", async () => {
    expect(await observeMessages(`observe onUpdate { Watched.create(note: name) }`)).toEqual([
      diagMessage("loom.observe-body-effect#append-observed", {
        aggregate: "Order",
        target: "Watched",
      }),
    ]);
  });

  it("refuses a created row the body binds, even of an append-only aggregate", async () => {
    expect(
      await observeMessages(`observe onUpdate { let l = Ledger.create(note: name, qty: qty)
 emit Bumped { by: 1 } }`),
    ).toEqual([
      diagMessage("loom.observe-body-effect#create", { aggregate: "Order", target: "Ledger" }),
    ]);
  });

  it("refuses an observer on an event-sourced aggregate", async () => {
    expect(
      await codes({
        aggHeader: "persistedAs: eventLog",
        observe: `observe onUpdate { emit Bumped { by: 1 } }`,
      }),
    ).toContain("loom.observe-event-log");
  });

  it("refuses an audited action on a changeAudited aggregate", async () => {
    const audited = await codes({ aggHeader: "audited with changeAudited", observe: "" });
    expect(audited).toContain("loom.observe-audited");
    expect(await codes({ aggHeader: "with changeAudited", observe: "" })).not.toContain(
      "loom.observe-audited",
    );
  });

  it("refuses persisted in an onCreate observer", async () => {
    expect(
      await codes({ observe: `observe onCreate { emit Bumped { by: persisted.qty } }` }),
    ).toContain("loom.observe-persisted-on-create");
  });

  it("refuses an observer under persistence: mikroorm", async () => {
    expect(await codes({ persistence: "mikroorm" })).toContain(
      "loom.observe-persistence-unsupported",
    );
  });

  it("refuses an observer on a frozen backend", async () => {
    expect(await codes({ platform: "python" })).toContain("loom.target-frozen-unsupported");
    expect(await codes()).not.toContain("loom.target-frozen-unsupported");
  });
});

describe("observe: command and currentUser.copy", () => {
  const OBSERVE = `observe onUpdate when command.isPublic {
          let who = currentUser.copy
          Ledger.create(note: command.name, qty: 1)
        }`;

  it("binds command and the caller copy in an observer body", async () => {
    const { agg, parsed } = await order(OBSERVE);
    expect(parsed.diagnostics.filter((d) => d.severity === 1)).toEqual([]);
    const o = agg.observers![0]!;
    expect(o.guard).toMatchObject({
      kind: "member",
      member: "isPublic",
      receiver: { kind: "ref", refKind: "command" },
      memberType: { kind: "primitive", name: "bool" },
    });
    expect(o.body[0]).toMatchObject({
      kind: "let",
      expr: { kind: "ref", refKind: "principal-copy" },
      type: { kind: "optional", inner: { kind: "primitive", name: "json" } },
    });
    const [{ append }] = observerAppends(agg, "update");
    expect(JSON.stringify(append)).toContain('"refKind":"command"');
    expect(await observeMessages(OBSERVE)).toEqual([]);
  });

  it("refuses command and currentUser.copy outside an observer body", async () => {
    const parsed = await parseString(
      model({}).replace(
        "operation bump() { qty := qty + 1 }",
        "operation bump() { precondition command.isPublic  let who = currentUser.copy  qty := qty + 1 }",
      ),
    );
    const messages = parsed.diagnostics.filter((d) => d.severity === 1).map((d) => d.message);
    expect(messages.some((m) => m.includes("Unknown name 'command'"))).toBe(true);
    expect(messages.some((m) => m.includes("currentUser.copy"))).toBe(true);
  });
});
