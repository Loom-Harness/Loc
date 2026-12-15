// Save-time preconditions (`precondition onUpdate|onDelete <expr> [else
// <Error>]`): the grammar, the printer, the typing of `persisted`, the
// lowering onto `AggregateIR.savePreconditions`, the plan facts and the
// validators.  Node renders the guarded write of a relational or embedded
// aggregate; every other backend, and node's document / event-stream shapes,
// refuse it as `loom.target-unsupported#save-precondition-unrendered`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import {
  hasSavePreconditions,
  savePreconditionsOf,
  savePreconditionTokenField,
} from "../../../src/ir/plan/index.js";
import type { EnrichedAggregateIR, ExprIR } from "../../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { isCapability, type Model } from "../../../src/language/generated/ast.js";
import { printStructural } from "../../../src/language/print/index.js";
import { defaultErrorStatus } from "../../../src/util/error-defaults.js";
import { parseErrorsOf, parseRawResult, parseString } from "../../_helpers/parse.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

/** The owner's motivating capability, verbatim. */
const CAPABILITY = `capability optimisticallyConcurrent {
    rowVersion: int token = 1
    stamp onUpdate { rowVersion := rowVersion + 1 }
    precondition onUpdate persisted.rowVersion == rowVersion else ConcurrencyConflict
    precondition onDelete persisted.rowVersion == rowVersion else ConcurrencyConflict
  }`;

/** A one-context system hosting `Order` on `platform`.  `ctxExtra` lands in
 *  the context, `aggExtra` in the aggregate. */
const model = (
  opts: {
    aggExtra?: string;
    aggHeader?: string;
    ctxExtra?: string;
    with?: string;
    platform?: string;
  } = {},
) => `
system S {
  ${CAPABILITY}
  subdomain Shop {
    context Sales${opts.with ? ` with ${opts.with}` : ""} {
      enum Status { Draft, Submitted }
      error AlreadySubmitted { }
      ${opts.ctxExtra ?? ""}
      aggregate Order ${opts.aggHeader ?? ""} {
        status: Status = Draft
        lockVersion: int token = 1
        etag: int token = 1
        n: int = 0
        tags: string[]
        ${opts.aggExtra ?? ""}
        create() { }
        operation submit() { status := Submitted }
      }
      repository Orders for Order
    }
  }
  storage pg { type: postgres }
  resource sr { for: Sales, kind: state, use: pg }
  deployable api { platform: ${platformSource(opts.platform ?? "node")}, contexts: [Sales], dataSources: [sr], port: 3000, serves: none }
}`;

async function load(opts: Parameters<typeof model>[0] = {}) {
  const parsed = await parseString(model(opts));
  const loom = enrichLoomModel(lowerModel(parsed.model));
  const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
  const agg = ctx.aggregates.find((a) => a.name === "Order") as EnrichedAggregateIR;
  const ir = validateLoomModel(loom);
  return { parsed, agg, ir, codes: ir.map((d) => d.code) };
}

/** `persisted.<field>` as the lowering spells it. */
const persistedRead = (e: ExprIR): string | undefined =>
  e.kind === "member" && e.receiver.kind === "ref" && e.receiver.refKind === "persisted"
    ? e.member
    : undefined;

describe("save-time precondition — grammar and printer", () => {
  it("parses as an aggregate, context and capability member", () => {
    expect(
      parseErrorsOf(
        model({
          aggExtra: "precondition onUpdate persisted.status == Draft else AlreadySubmitted",
          ctxExtra: "precondition onDelete persisted.n == n",
          with: "optimisticallyConcurrent",
        }),
      ),
    ).toEqual([]);
  });

  it("keeps `stamp` on onCreate / onUpdate: a `stamp onDelete` does not parse", () => {
    expect(parseErrorsOf(model({ aggExtra: "stamp onDelete { n := 1 }" }))).not.toEqual([]);
  });

  it("keeps `onDelete` usable as an identifier", () => {
    expect(parseErrorsOf(model({ aggExtra: "onDelete: int = 0" }))).toEqual([]);
  });

  it("prints the motivating capability back to source that re-parses to the same AST", () => {
    const text = `${CAPABILITY}\n`;
    const original = parseRawResult(text);
    expect(original.parserErrors).toEqual([]);
    const cap = (original.value as Model).members.find(isCapability)!;
    const printed = printStructural(cap);
    expect(printed).toContain(
      "precondition onUpdate persisted.rowVersion == rowVersion else ConcurrencyConflict",
    );
    expect(printed).toContain(
      "precondition onDelete persisted.rowVersion == rowVersion else ConcurrencyConflict",
    );
    const reparsed = parseRawResult(printed);
    expect(reparsed.parserErrors).toEqual([]);
    expect(printStructural((reparsed.value as Model).members.find(isCapability)!)).toBe(printed);
  });

  it("prints a precondition with no `else` without one", () => {
    const parsed = parseRawResult(
      "capability c {\n  v: int\n  precondition onDelete persisted.v == v\n}\n",
    );
    const printed = printStructural((parsed.value as Model).members.find(isCapability)!);
    expect(printed).toContain("precondition onDelete persisted.v == v\n");
    expect(printed).not.toContain("else");
  });
});

describe("save-time precondition — typing", () => {
  it("validates the motivating capability and an enum-literal transition guard clean", async () => {
    const { parsed, codes } = await load({
      aggExtra: "precondition onUpdate persisted.status == Draft else AlreadySubmitted",
      with: "optimisticallyConcurrent",
    });
    expect(parsed.diagnostics.filter((d) => d.severity === 1)).toEqual([]);
    expect(codes.filter((c) => c !== "loom.target-unsupported")).toEqual([]);
  });

  it("requires the predicate to be a bool, per host for a context-level one", async () => {
    for (const opts of [
      { aggExtra: "precondition onUpdate persisted.n + 1" },
      { ctxExtra: "precondition onDelete persisted.n + 1" },
    ]) {
      const parsed = await parseString(model(opts), { validate: true });
      expect(
        parsed.diagnostics.map((d) => d.code),
        JSON.stringify(opts),
      ).toContain("loom.precondition-not-bool");
    }
  });

  it("leaves `persisted` an unknown name outside a save-time precondition", async () => {
    const parsed = await parseString(model({ aggExtra: "invariant persisted.n == 0" }), {
      validate: true,
    });
    expect(parsed.diagnostics.map((d) => d.code)).toContain("loom.unknown-name");
  });
});

describe("save-time precondition — lowering", () => {
  it("lowers `persisted.f` to a member read on a `persisted` ref typed as the aggregate", async () => {
    const { agg } = await load({
      aggExtra: "precondition onUpdate persisted.status == Draft else AlreadySubmitted",
    });
    const [p] = agg.savePreconditions;
    expect(p).toMatchObject({ event: "update", error: "AlreadySubmitted" });
    expect(p!.predicate.kind).toBe("binary");
    const pred = p!.predicate as Extract<ExprIR, { kind: "binary" }>;
    expect(persistedRead(pred.left)).toBe("status");
    expect((pred.left as Extract<ExprIR, { kind: "member" }>).receiver).toMatchObject({
      kind: "ref",
      refKind: "persisted",
      type: { kind: "entity", name: "Order", declKind: "aggregate" },
    });
    expect(pred.right).toMatchObject({ kind: "ref", refKind: "enum-value", name: "Draft" });
  });

  it("lowers a bare field and `this.f` as the writer's value", async () => {
    const { agg } = await load({
      aggExtra: "precondition onDelete this.lockVersion == persisted.lockVersion && n > 0",
    });
    const [p] = agg.savePreconditions;
    expect(p).toMatchObject({ event: "delete", error: "ConcurrencyConflict" });
    const and = p!.predicate as Extract<ExprIR, { kind: "binary" }>;
    const eq = and.left as Extract<ExprIR, { kind: "binary" }>;
    const gt = and.right as Extract<ExprIR, { kind: "binary" }>;
    // `this.lockVersion` is the writer's value: a column read of the written
    // row, never the stored one.
    const writer = eq.left;
    expect(persistedRead(writer)).toBeUndefined();
    expect(
      (writer.kind === "ref" && writer.refKind === "this-prop" && writer.name) ||
        (writer.kind === "member" && writer.receiver.kind === "this" && writer.member),
    ).toBe("lockVersion");
    expect(persistedRead(eq.right)).toBe("lockVersion");
    expect(gt.left).toMatchObject({ kind: "ref", refKind: "this-prop", name: "n" });
  });

  it("defaults the error to the stdlib ConcurrencyConflict, which answers 409", async () => {
    const { agg } = await load({ aggExtra: "precondition onUpdate persisted.n == n" });
    expect(agg.savePreconditions[0]!.error).toBe("ConcurrencyConflict");
    expect(defaultErrorStatus("ConcurrencyConflict")).toBe(409);
  });

  it("propagates a context-level precondition to every aggregate of the context", async () => {
    const { agg } = await load({ ctxExtra: "precondition onDelete persisted.n == n" });
    expect(agg.savePreconditions).toHaveLength(1);
    expect(agg.savePreconditions[0]).toMatchObject({
      event: "delete",
      error: "ConcurrencyConflict",
    });
    expect(persistedRead((agg.savePreconditions[0]!.predicate as { left: ExprIR }).left)).toBe("n");
  });

  it("splices a capability's preconditions with their capability origin", async () => {
    const { agg } = await load({ with: "optimisticallyConcurrent" });
    const spliced = agg.savePreconditions.filter(
      (p) => p.capabilityOrigin === "optimisticallyConcurrent",
    );
    expect(spliced.map((p) => [p.event, p.error])).toEqual([
      ["update", "ConcurrencyConflict"],
      ["delete", "ConcurrencyConflict"],
    ]);
  });
});

describe("save-time precondition — plan", () => {
  it("answers the preconditions guarding each write, and the token field they compare", async () => {
    const { agg } = await load({
      aggExtra:
        "precondition onUpdate persisted.status == Draft else AlreadySubmitted\n" +
        "precondition onUpdate persisted.lockVersion == lockVersion\n" +
        "precondition onDelete persisted.lockVersion == lockVersion",
    });
    expect(hasSavePreconditions(agg)).toBe(true);
    expect(savePreconditionsOf(agg, "update").map((p) => p.error)).toEqual([
      "AlreadySubmitted",
      "ConcurrencyConflict",
    ]);
    expect(savePreconditionsOf(agg, "delete")).toHaveLength(1);
    expect(savePreconditionTokenField(agg)?.name).toBe("lockVersion");
  });

  it("answers no guard and no token for an aggregate without preconditions", async () => {
    const { agg } = await load();
    expect(hasSavePreconditions(agg)).toBe(false);
    expect(savePreconditionsOf(agg, "update")).toEqual([]);
    expect(savePreconditionTokenField(agg)).toBeUndefined();
  });

  it("does not take a non-token field read through `persisted` as the token", async () => {
    const { agg } = await load({ aggExtra: "precondition onUpdate persisted.n == n" });
    expect(savePreconditionTokenField(agg)).toBeUndefined();
  });
});

describe("save-time precondition — validation", () => {
  it.each([
    ["a method call", "precondition onUpdate persisted.tags.count() == 0"],
    ["a principal read", "precondition onUpdate currentUser.id == currentUser.id"],
    ["a bare `persisted`", "precondition onUpdate persisted == persisted"],
  ])("refuses %s as unrenderable into the guarded write", async (_what, aggExtra) => {
    const { ir } = await load({ aggExtra });
    expect(ir.map((d) => d.code)).toContain("loom.save-precondition-expr-invalid");
  });

  it("refuses two token fields read through `persisted`", async () => {
    const { codes } = await load({
      aggExtra:
        "precondition onUpdate persisted.lockVersion == lockVersion && persisted.etag == etag",
    });
    expect(codes).toContain("loom.save-precondition-token-ambiguous");
  });

  it("refuses an `else` naming no error in scope", async () => {
    const { ir } = await load({ aggExtra: "precondition onUpdate persisted.n == n else Nope" });
    const d = ir.find((x) => x.code === "loom.save-precondition-unknown-error");
    expect(d?.message).toContain("else Nope");
  });

  it("names the capability when a context-level application reaches an event-sourced aggregate", async () => {
    const parsed = await parseString(`
system S {
  capability guarded {
    lockVersion: int token = 0
    precondition onUpdate persisted.lockVersion == lockVersion
  }
  subdomain D { context Ledger with guarded {
    event Opened { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      create open(owner: string) { emit Opened { account: id, owner: owner } }
      apply(e: Opened) { owner := e.owner }
    }
    repository Accounts for Account
  } }
}`);
    const ir = validateLoomModel(enrichLoomModel(lowerModel(parsed.model)));
    const d = ir.find((x) => x.code === "loom.save-precondition-event-sourced");
    expect(d?.message).toContain("capability 'guarded'");
    expect(d?.message).toContain("aggregate 'Account'");
    expect(d?.message).toContain("precondition onUpdate");
  });

  it("refuses an `else` error that declares fields", async () => {
    const { ir, codes } = await load({
      ctxExtra: "error Stale { reason: string }",
      aggExtra: "precondition onUpdate persisted.n == n else Stale",
    });
    const d = ir.find((x) => x.code === "loom.save-precondition-error-has-fields");
    expect(d?.message).toContain("else Stale");
    expect(codes).not.toContain("loom.save-precondition-unknown-error");
  });

  it("refuses a save-time precondition on an event-sourced aggregate, on every target", async () => {
    const parsed = await parseString(`
system S {
  subdomain D { context Ledger {
    event Opened { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      precondition onUpdate persisted.owner == owner
      create open(owner: string) { emit Opened { account: id, owner: owner } }
      apply(e: Opened) { owner := e.owner }
    }
    repository Accounts for Account
  } }
}`);
    const ir = validateLoomModel(enrichLoomModel(lowerModel(parsed.model)));
    const codes = ir.map((d) => d.code);
    expect(codes).toContain("loom.save-precondition-event-sourced");
    // A language error, not a target gap.
    expect(
      ir.some((d) => d.code === "loom.target-unsupported" && /save-time/.test(d.message)),
    ).toBe(false);
  });

  it("accepts a stdlib error and a declared error", async () => {
    const { codes } = await load({
      aggExtra:
        "precondition onUpdate persisted.n == n else Disallowed\n" +
        "precondition onDelete persisted.n == n else AlreadySubmitted",
    });
    expect(codes).not.toContain("loom.save-precondition-unknown-error");
  });

  it("is rendered on node for a relational and an embedded aggregate", async () => {
    const relational = await load({ aggExtra: "precondition onUpdate persisted.n == n" });
    expect(relational.codes).not.toContain("loom.target-unsupported");
    const embedded = await load({
      aggExtra: "precondition onUpdate persisted.n == n",
      aggHeader: "shape: embedded",
    });
    expect(embedded.codes).not.toContain("loom.target-unsupported");
  });

  it("is refused on node for a document-shaped aggregate", async () => {
    const { ir } = await load({
      aggExtra: "precondition onUpdate persisted.n == n",
      aggHeader: "shape: document",
    });
    const refused = ir.filter((x) => x.code === "loom.target-unsupported");
    expect(refused).toHaveLength(1);
    expect(refused[0]?.message).toContain("save-time precondition");
  });

  it.each([
    ["efcore", "dotnet"],
    ["dapper", "dotnet { persistence: dapper }"],
  ])("is rendered on dotnet's %s adapter for a relational and an embedded aggregate", async (_adapter, platform) => {
    const relational = await load({ aggExtra: "precondition onUpdate persisted.n == n", platform });
    expect(relational.codes).not.toContain("loom.target-unsupported");
    const embedded = await load({
      aggExtra: "precondition onUpdate persisted.n == n",
      aggHeader: "shape: embedded",
      platform,
    });
    expect(embedded.codes).not.toContain("loom.target-unsupported");
  });

  it.each([
    ["efcore", "dotnet", "shape: document"],
    ["dapper", "dotnet { persistence: dapper }", "shape: document"],
  ])("is refused on dotnet's %s adapter for a %s aggregate", async (_adapter, platform, aggHeader) => {
    const { ir } = await load({
      aggExtra: "precondition onUpdate persisted.n == n",
      aggHeader,
      platform,
    });
    const refused = ir.filter((x) => x.code === "loom.target-unsupported");
    expect(refused).toHaveLength(1);
    expect(refused[0]?.message).toContain("save-time precondition");
  });

  it("is rendered on java's JPA adapter for a relational and an embedded aggregate", async () => {
    const relational = await load({
      aggExtra: "precondition onUpdate persisted.n == n",
      platform: "java",
    });
    expect(relational.codes).not.toContain("loom.target-unsupported");
    const embedded = await load({
      aggExtra: "precondition onUpdate persisted.n == n",
      aggHeader: "shape: embedded",
      platform: "java",
    });
    expect(embedded.codes).not.toContain("loom.target-unsupported");
  });

  it("is refused on java's JPA adapter for a document-shaped aggregate", async () => {
    const aggHeader = "shape: document";
    const { ir } = await load({
      aggExtra: "precondition onUpdate persisted.n == n",
      aggHeader,
      platform: "java",
    });
    const refused = ir.filter((x) => x.code === "loom.target-unsupported");
    expect(refused).toHaveLength(1);
    expect(refused[0]?.message).toContain("save-time precondition");
  });

  it("is rendered on python's SQLAlchemy adapter for a relational and an embedded aggregate", async () => {
    const relational = await load({
      aggExtra: "precondition onUpdate persisted.n == n",
      platform: "python",
    });
    expect(relational.codes).not.toContain("loom.target-unsupported");
    const embedded = await load({
      aggExtra: "precondition onUpdate persisted.n == n",
      aggHeader: "shape: embedded",
      platform: "python",
    });
    expect(embedded.codes).not.toContain("loom.target-unsupported");
  });

  it("is refused on python's SQLAlchemy adapter for a document-shaped aggregate", async () => {
    const aggHeader = "shape: document";
    const { ir } = await load({
      aggExtra: "precondition onUpdate persisted.n == n",
      aggHeader,
      platform: "python",
    });
    const refused = ir.filter((x) => x.code === "loom.target-unsupported");
    expect(refused).toHaveLength(1);
    expect(refused[0]?.message).toContain("save-time precondition");
  });

  it("is rendered on elixir's Ecto adapter for a relational and an embedded aggregate", async () => {
    const relational = await load({
      aggExtra: "precondition onUpdate persisted.n == n",
      platform: "elixir",
    });
    expect(relational.codes).not.toContain("loom.target-unsupported");
    const embedded = await load({
      aggExtra: "precondition onUpdate persisted.n == n",
      aggHeader: "shape: embedded",
      platform: "elixir",
    });
    expect(embedded.codes).not.toContain("loom.target-unsupported");
  });

  it("is refused on elixir's Ecto adapter for a document-shaped aggregate", async () => {
    const aggHeader = "shape: document";
    const { ir } = await load({
      aggExtra: "precondition onUpdate persisted.n == n",
      aggHeader,
      platform: "elixir",
    });
    const refused = ir.filter((x) => x.code === "loom.target-unsupported");
    expect(refused).toHaveLength(1);
    expect(refused[0]?.message).toContain("save-time precondition");
  });
});
