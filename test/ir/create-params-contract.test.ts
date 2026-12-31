// A declared `create(…)`'s parameter list IS the create input
// (`declaredCreateParamNames` / `buildCreateInput`,
// src/ir/enrich/wire-projection.ts), and the two shapes with no honest
// emission are refused at phase ⑦ (src/ir/validate/checks/create-params-checks.ts).

import { describe, expect, it } from "vitest";
import {
  createInputFields,
  declaredCreateParamNames,
} from "../../src/ir/enrich/wire-projection.js";
import { inputOnlyCreateParams } from "../../src/ir/plan/input-only-create.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked, enrichedAggregates, toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const sys = (members: string, extra = "") => `system T {
  subdomain S { context C {
    enum St { Requested, Done }
    valueObject Fee { amount: money }
    ${extra}
    aggregate A {
      ${members}
    }
  } }
  storage p { type: postgres }  resource r { for: C, kind: state, use: p }
  deployable api { platform: node, contexts: [C], resources: [r], port: 3000, serves: none }
}`;

async function codes(src: string): Promise<{ code: string; message: string }[]> {
  const { model } = await parseString(src, { validate: false });
  return validateLoomModel(toLoomModel(model))
    .filter((d) => /create-param/.test(d.code ?? ""))
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

async function inputOf(src: string): Promise<string[]> {
  const loom = await buildLoomModelUnchecked(src, "reads the create input only");
  const agg = enrichedAggregates(loom).find((a) => a.name === "A")!;
  return createInputFields(agg).map((f) => f.name);
}

const FIELDS = `
      who: string
      minutes: int
      status: St = Requested
      notes: string?
      room: string = "A1"
      urgent: bool
      tags: string[]
      fee: Fee`;

describe("a declared create's params are the create input", () => {
  it("narrows the create input to exactly the listed fields, in field order", async () => {
    const src = sys(`${FIELDS}\n      create(minutes: int, who: string, fee: Fee) { }`);
    expect(await inputOf(src)).toEqual(["who", "minutes", "fee"]);
    expect(await codes(src)).toEqual([]);
  });

  it("`create()` keeps the full field-derived input", async () => {
    const src = sys(`${FIELDS}\n      create() { }`);
    expect(await inputOf(src)).toEqual([
      "who",
      "minutes",
      "status",
      "notes",
      "room",
      "urgent",
      "tags",
      "fee",
    ]);
  });

  it("a `has crud` create is not a narrowing", async () => {
    const loom = await buildLoomModelUnchecked(
      sys("who: string\n      status: St = Requested").replace(
        "aggregate A {",
        "aggregate A has crud {",
      ),
      "reads the create input only",
    );
    const agg = enrichedAggregates(loom).find((a) => a.name === "A")!;
    expect(declaredCreateParamNames(agg)).toBeUndefined();
    expect(createInputFields(agg).map((f) => f.name)).toEqual(["who", "status"]);
  });

  it("an event-sourced create is not a narrowing", async () => {
    const src = `system T {
  subdomain S { context C {
    event Opened { a: A id, who: string }
    aggregate A persistedAs: eventLog {
      who: string
      create open(who: string) { emit Opened { a: id, who: who } }
      apply(e: Opened) { who := e.who }
    }
  } }
}`;
    const loom = await buildLoomModelUnchecked(src, "reads the create input only");
    const agg = enrichedAggregates(loom).find((a) => a.name === "A")!;
    expect(declaredCreateParamNames(agg)).toBeUndefined();
  });
});

describe("the shapes with no honest emission are refused", () => {
  it("a param naming no field", async () => {
    const ds = await codes(sys(`who: string?\n      create(n: string) { }`));
    expect(ds.map((d) => d.code)).toEqual(["loom.create-param-not-a-field"]);
    expect(ds[0]!.message).toContain("'n' names no field");
    expect(ds[0]!.message).toContain("`who`");
  });

  it("a param naming a server-owned field", async () => {
    const ds = await codes(
      sys(`who: string\n      protected tier: int = 7\n      create(who: string, tier: int) { }`),
    );
    expect(ds.map((d) => d.code)).toEqual(["loom.create-param-not-a-field"]);
    expect(ds[0]!.message).toContain("`protected` field");
  });

  it("a param whose type differs from its field's (incl. `?`)", async () => {
    const ds = await codes(sys(`who: string?\n      create(who: string) { }`));
    expect(ds.map((d) => d.code)).toEqual(["loom.create-param-not-a-field"]);
    expect(ds[0]!.message).toContain("does not have the type");
  });

  it("a sensitivity tag is not a type difference", async () => {
    expect(await codes(sys(`who: string sensitive(pii)\n      create(who: string) { }`))).toEqual(
      [],
    );
  });

  it("a left-out required field", async () => {
    const ds = await codes(sys(`who: string\n      minutes: int\n      create(who: string) { }`));
    expect(ds.map((d) => d.code)).toEqual(["loom.create-param-required-omitted"]);
    expect(ds[0]!.message).toContain("'minutes'");
  });

  it("a left-out field whose default is not a constant", async () => {
    const ds = await codes(
      sys(`who: string\n      at: datetime = now()\n      create(who: string) { }`),
    );
    expect(ds.map((d) => d.code)).toEqual(["loom.create-param-required-omitted"]);
    expect(ds[0]!.message).toContain("not a compile-time constant");
  });

  it("left-out optional / bool / collection / constant-default fields are fine", async () => {
    expect(
      await codes(sys(`${FIELDS}\n      create(who: string, minutes: int, fee: Fee) { }`)),
    ).toEqual([]);
  });

  it("a call site passing a narrowed-out field", async () => {
    const { diagnostics } = await parseString(
      sys(`${FIELDS}
      create(who: string, minutes: int, fee: Fee) { }
      test "t" { let a = A.create(who: "w", minutes: 10, fee: Fee { amount: 1 }, status: Done) }`),
      { validate: true },
    );
    const ds = diagnostics.filter((d) => d.code === "loom.create-args");
    expect(ds).toHaveLength(1);
    expect(ds[0]!.message).toContain(
      "passes 'status', which the declared 'create(…)' does not list",
    );
  });
});

// A required field the parameters leave out is the body's to set, on every path
// and before anything reads it (`createBodyEffect`, src/ir/plan/create-body.ts).
describe("a required field only the create body sets", () => {
  const over = (body: string): string =>
    sys(`who: string
      code: string
      derived label: string = code + "!"
      function tag(): string = code
      private operation bump() { code := code + "1" }
      private operation fill(c: string) { code := c }
      private operation greet() { who := who + "!" }
      private operation maybe(c: string) { if c == "a" { code := c } }
      private operation set(): int { code := "s"  return 1 }
      create(who: string, rush: bool, pick: string?) { let fast = rush  let picked = pick  ${body} }`);

  it.each([
    ["at the top level", `code := "a"`],
    ["in both branches", `if rush { code := "a" } else { code := "b" }`],
    ["after an early branch", `if rush { code := "a" }  code := "b"`],
    ["before a read", `code := who  let l = label  precondition ok: tag().length > 0`],
    ["before a call", `code := who  bump()`],
    ["by an operation it calls", `fill(who)  let l = label`],
    [
      "in every arm of a match",
      `match pick { string p => { code := p }  none => { code := "n" } }`,
    ],
    ["after a call that does not read it", `greet()  code := "a"`],
    ["in both parts of a ternary", `let n = rush ? set() : set() + 1`],
    ["in the condition of a ternary", `let n = set() == 1 ? 2 : 3`],
    ["on the left of an `and`", `if set() == 1 and rush { }`],
    ["in every arm of a match value", `let n = match { rush => set(), else => set() }`],
  ])("is set %s", async (_at, body) => {
    expect(await codes(over(body))).toEqual([]);
  });

  it.each([
    ["never", `precondition ok: rush`],
    ["in one branch", `if rush { code := "a" }`],
    ["on some path of an operation it calls", `maybe(who)`],
    ["in one arm", `if rush { code := "a" } else { let x = 1 }`],
    ["in one part of a ternary", `let n = rush ? 2 : set()`],
    ["on the right of an `and`", `if rush and set() == 1 { }`],
    ["on the right of an `or`", `if rush or set() == 1 { }`],
    ["on the right of a `??`", `let n = pick ?? (set() == 1 ? "a" : "b")`],
    ["in one arm of a match value", `let n = match { rush => 1, else => set() }`],
  ])("is refused when it is set %s", async (_at, body) => {
    const ds = await codes(over(body));
    expect(ds.map((d) => d.code)).toEqual(["loom.create-param-required-omitted"]);
    expect(ds[0]!.message).toContain("does not assign it on every path");
  });

  it.each([
    ["itself", `code := code + "a"`],
    ["a derived value", `let l = label  code := "a"`],
    ["a function", `let l = tag()  code := "a"`],
    ["a private operation", `bump()  code := "a"`],
    ["a condition", `if code == "a" { code := "b" } else { code := "c" }`],
  ])("is refused when %s reads it first", async (_what, body) => {
    const ds = await codes(over(body));
    expect(ds.map((d) => d.code)).toEqual(["loom.create-param-required-omitted"]);
    expect(ds[0]!.message).toContain("before it assigns it");
  });
});

// What the caller sends for a field is used, or refused as a parameter
// (`overwrittenInputs`, src/ir/plan/create-body.ts).
describe("a request value the create body replaces", () => {
  const over = (create: string): string =>
    sys(`who: string
      status: St = Requested
      ${create}`);

  it.each([
    ["a listed parameter", "create(who: string, status: St) { status := Done }", "Remove the par"],
    ["a field an empty list lets in", "create() { status := Done }", "List the fields"],
    ["its own default", "create() { status := Requested }", "List the fields"],
    [
      "a value set in both branches",
      'create(who: string, status: St) { if who == "a" { status := Done } else { status := Requested } }',
      "Remove the par",
    ],
  ])("is refused for %s", async (_what, create, fix) => {
    const ds = await codes(over(create));
    expect(ds.map((d) => d.code)).toEqual(["loom.create-param-overwritten"]);
    expect(ds[0]!.message).toContain(fix);
  });

  it.each([
    [
      "the body reads the parameter",
      "create(who: string, status: St) { status := status == Done ? Done : Requested }",
    ],
    [
      "it reads the field of an empty list",
      "create() { status := this.status == Done ? Done : Requested }",
    ],
    [
      "it assigns only on some paths",
      'create(who: string, status: St) { if who == "a" { status := Done } }',
    ],
    [
      "the gate reads it",
      "create(who: string, status: St) requires status == Done { status := Requested }",
    ],
    ["it restates it", "create(who: string, status: St) { status := status }"],
  ])("is accepted when %s", async (_when, create) => {
    expect(await codes(over(create))).toEqual([]);
  });

  it.each([
    ["directly", "who := `n={total}`  total := 5"],
    ["through a local", `let t = total  total := t + 1`],
    ["through a function", `let t = twice()  total := 5`],
  ])("a protected field read %s before the body sets it is refused", async (_how, body) => {
    const src = sys(`who: string
      protected total: int
      function twice(): int = total * 2
      create(title: string) { let t0 = title  ${body.startsWith("who") ? "" : 'who := "w"'}  ${body} }`);
    expect((await codes(src)).map((d) => d.code)).toEqual(["loom.create-param-required-omitted"]);
  });

  it("a protected field with a default may be read before anything sets it", async () => {
    const src = sys(`who: string
      protected total: int = 0
      create(title: string) { let t = title  who := \`n={total}\` }`);
    expect(await codes(src)).toEqual([]);
  });

  it("a field a stamp writes at the save is not the body's to set", async () => {
    const src = sys(`who: string
      stamped at: string
      stamp onCreate { at := "s" }
      create(who: string) { if who == "a" { at := "b" } }`);
    const ds = await codes(src);
    expect(ds.map((d) => d.code)).toEqual(["loom.create-param-overwritten"]);
    expect(ds[0]!.message).toContain("stamp onCreate");
  });

  it("nor is the row version", async () => {
    const src = sys(`who: string
      create(who: string) { rowVersion := 9 }`).replace(
      "aggregate A {",
      "aggregate A is optimisticallyConcurrent {",
    );
    const ds = await codes(src);
    expect(ds.map((d) => d.code)).toEqual(["loom.create-param-overwritten"]);
    expect(ds[0]!.message).toContain("the row's version");
  });

  it("a parameter only the gate reads is on the request", async () => {
    const src = sys(`who: string
      create(who: string, key: string) requires key == "k" { }`);
    expect(await codes(src)).toEqual([]);
    const loom = await buildLoomModelUnchecked(src, "reads the create's params only");
    const agg = enrichedAggregates(loom).find((a) => a.name === "A")!;
    expect(inputOnlyCreateParams(agg).map((p) => p.name)).toEqual(["key"]);
  });
});

// `unchecked` says how the field's reference is stored; the parameter is the
// `X id` the client sends, and the grammar gives it no such word.
describe("a create parameter for an `unchecked` reference", () => {
  const over = (field: string, param: string): string => `system T {
  subdomain S {
    context C { aggregate A { x: ${field}  create(x: ${param}) { } } }
    context D { aggregate B { n: int }  aggregate Other { n: int } }
  }
  storage p { type: postgres }
  resource r { for: C, kind: state, use: p }
  resource s { for: D, kind: state, use: p }
  deployable api { platform: node, contexts: [C, D], resources: [r, s], port: 3000, serves: none }
}`;

  it.each([
    ["D.B id unchecked", "D.B id"],
    ["D.B id? unchecked", "D.B id?"],
    ["D.B id[] unchecked", "D.B id[]"],
  ])("takes the field `%s` as `%s`", async (field, param) => {
    expect(await codes(over(field, param))).toEqual([]);
    expect(await inputOf(over(field, param))).toEqual(["x"]);
  });

  it.each([
    ["D.B id unchecked", "D.Other id"],
    ["D.B id unchecked", "D.B id?"],
  ])("still refuses the field `%s` as `%s`", async (field, param) => {
    expect((await codes(over(field, param))).map((d) => d.code)).toEqual([
      "loom.create-param-not-a-field",
    ]);
  });
});
