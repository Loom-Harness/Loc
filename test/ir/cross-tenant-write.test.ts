// `loom.cross-tenant-write` (`plan/cross-tenant-writes.ts`): a row read with
// `ignoring tenantOwned` is written only inside a tenant block, whatever kind
// of body reads it, and a block writes a row bound outside it only when it is of
// the block's tenant.  The refusal is an absence claim, so no booted tier carries
// it; the run-time half is `test/fixtures/corpus/cross-tenant-write.ddd` and
// `tenant-with-role.ddd`.

import { describe, expect, it } from "vitest";
import { crossTenantWrites } from "../../src/ir/plan/cross-tenant-writes.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked } from "../_helpers/ir.js";

const model = (body: string, read = "Job.all(ByCode(cmd.c)) ignoring tenantOwned") => `
language Domain { term Job { plural: Jobs } term Org { plural: Orgs } }
system S {
  user { id: string  tenantId: Org id }
  subdomain Sub {
    tenancy using Org
    context C has handlers {
      aggregate Org { name: string }
      aggregate Job is tenantOwned {
        code: string
        operation close() { code := "closed" }
        destroy { }
      }
      criterion ByCode(c: string) of Job = this.code == c
      error Nope { why: string }
      domainService Picker {
        operation back(j: Job): Job { return j }
      }
      domainService Reader {
        operation one(c: string): Job? { return Job.find(ByCode(c)) ignoring tenantOwned }
        operation deep(c: string): Job? { return Reader.one(c) }
        operation union(c: string): Job or Nope {
          let r = Job.find(ByCode(c)) ignoring tenantOwned
          return r ?? Nope { why: "none" }
        }
      }
      command H { c: string }
      commandHandler H(cmd: H): int {
        let js = ${read}
        ${body}
        return 1
      }
    }
  }
}`;

async function refusals(src: string): Promise<number> {
  const loom = await buildLoomModelUnchecked(src, "the refused writes are this test's subject");
  return validateLoomModel(loom).filter((d) => d.code === "loom.cross-tenant-write").length;
}

/** Every error of a body whose first read is one optional widened row, `x`. */
async function errorsOver(body: string, read = ONE): Promise<(string | undefined)[]> {
  const loom = await buildLoomModelUnchecked(
    model(body, read).replace("let js =", "let x ="),
    "the refused writes are this test's subject",
  );
  return validateLoomModel(loom)
    .filter((d) => d.severity === "error")
    .map((d) => d.code);
}

const ONE = "Job.find(ByCode(cmd.c)) ignoring tenantOwned";

const BLOCK = "with currentTenant = j.tenantId { j.close() }";

describe("loom.cross-tenant-write", () => {
  it("refuses an operation call and a removal", async () => {
    expect(await refusals(model("for j in js { j.close() }"))).toBe(1);
    expect(await refusals(model("for j in js { Jobs.remove(j) }"))).toBe(1);
  });

  it("refuses the same under `ignoring *`", async () => {
    expect(
      await refusals(model("for j in js { j.close() }", "Job.all(ByCode(cmd.c)) ignoring *")),
    ).toBe(1);
  });

  it("admits the write inside a tenant block, and any write of a scoped read", async () => {
    expect(await refusals(model(`for j in js { ${BLOCK} }`))).toBe(0);
    expect(await refusals(model("for j in js { j.close() }", "Job.all(ByCode(cmd.c))"))).toBe(0);
  });

  it("saves a row the block changes at the block's end, not after it", async () => {
    const loom = await buildLoomModelUnchecked(
      model(`for j in js { ${BLOCK} }`),
      "only the lowered save placement is read here",
    );
    const handler = loom.systems[0]!.subdomains[0]!.contexts[0]!.commandHandlers[0]!;
    const loop = handler.statements.find((s) => s.kind === "for-each")!;
    if (loop.kind !== "for-each") throw new Error("not a loop");
    const block = loop.body[0]!;
    if (block.kind !== "with-tenant") throw new Error("not a tenant block");
    expect(block.savesInScope.map((s) => s.name)).toEqual(["j"]);
    expect(loop.savesPerIteration).toEqual([]);
  });

  it.each([
    ["`if let` over the local", "if let j = x { j.close() }"],
    ["`if let` over an alias of it", "let y = x if let j = y { j.close() }"],
    ["an alias of the narrowed row", "if let y = x { let j = y j.close() }"],
    ["a `match` arm", "match x { Job j => { j.close() } else => { } }"],
    ["what a service gives back", "if let j = x { let k = Picker.back(j) k.close() }"],
    [
      "a block that changes only the principal",
      "if let j = x { with currentUser = cause { j.close() } }",
    ],
  ])("follows the row through %s", async (_name, body) => {
    expect(await errorsOver(body)).toContain("loom.cross-tenant-write");
  });

  it.each([
    ["a service that reads it", "Reader.one(cmd.c)", "if let j = x { j.close() }"],
    ["a service that calls that service", "Reader.deep(cmd.c)", "if let j = x { j.close() }"],
    [
      "a service that answers a union",
      "Reader.union(cmd.c)",
      "match x { Job j => { j.close() } Nope n => { } }",
    ],
  ])("follows the row out of %s", async (_name, read, body) => {
    expect(await errorsOver(body, read)).toEqual(["loom.cross-tenant-write"]);
  });

  it("refuses to remove a row no name holds, inside a block too", async () => {
    expect(await refusals(model("Jobs.remove(js.first)"))).toBe(1);
    expect(await refusals(model("with currentTenant = c { Jobs.remove(js.first) }"))).toBe(1);
  });

  it("clears the mark of a name bound again, but not of the row an outer block holds", async () => {
    const again = `for j in js { let n = j.code }
        let ks = Job.all(ByCode(cmd.c))
        for j in ks { j.close() }`;
    expect(await refusals(model(again))).toBe(0);
    const branches = `for j in js { if c == "a" { let j = Job.get(j.id) } else { j.close() } }`;
    expect(await refusals(model(branches))).toBe(1);
  });

  it("admits `if let` over a local that a scoped read bound", async () => {
    expect(await errorsOver("if let j = x { j.close() }", "Job.find(ByCode(cmd.c))")).toEqual([]);
  });

  it("checks the tenant of a row narrowed from a local, inside a block", async () => {
    const body = "if let j = x { with currentTenant = c { j.close() } }";
    const loom = await buildLoomModelUnchecked(
      model(body, ONE).replace("let js =", "let x ="),
      "only the plan is read here",
    );
    const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    const plan = crossTenantWrites(ctx.commandHandlers[0]!.statements, ctx);
    expect(plan.outside).toEqual([]);
    expect([...plan.guarded.values()].map((g) => g.rows.map((r) => r.name))).toEqual([["j"]]);
  });
});

/** The rows checked against their block's tenant, in a body whose first statement
 *  reads `js` in the caller's own tenant. */
async function checked(body: string): Promise<string[]> {
  const loom = await buildLoomModelUnchecked(
    model(body, "Job.all(ByCode(c))"),
    "only the plan is read here",
  );
  const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
  const { guarded } = crossTenantWrites(ctx.commandHandlers[0]!.statements, ctx);
  return [...guarded.values()].flatMap((g) => g.rows.map((r) => r.name));
}

describe("a row bound outside the tenant block that writes it", () => {
  it.each([
    ["changed", "for j in js { with currentTenant = c { j.close() } }", ["j"]],
    ["removed", "for j in js { with currentTenant = c { Jobs.remove(j) } }", ["j"]],
    ["looped over inside it", "with currentTenant = c { for j in js { j.close() } }", ["j"]],
    [
      "read before a loop over the tenants",
      "for o in Org.all() { with currentTenant = o.id { for j in js { j.close() } } }",
      ["j"],
    ],
    [
      "narrowed inside it",
      "let x = Job.find(ByCode(c)) with currentTenant = c { if let j = x { j.close() } }",
      ["j"],
    ],
    [
      "given back by a service inside it",
      "for j in js { with currentTenant = c { let k = Picker.back(j) k.close() } }",
      ["k"],
    ],
    ["created", 'let n = Job.create(code: "n") with currentTenant = c { n.close() }', ["n"]],
    [
      "bound in the block around it",
      'with currentTenant = c { let n = Job.create(code: "n") with currentTenant = "b" { n.close() } }',
      ["n"],
    ],
    [
      "bound again by one branch only",
      'for j in js { with currentTenant = c { if c == "a" { let j = Job.get(j.id) } else { j.close() } } }',
      ["j"],
    ],
  ])("is checked when %s", async (_name, body, rows) => {
    expect(await checked(body)).toEqual(rows);
  });

  it.each([
    [
      "the block reads itself",
      "with currentTenant = c { for j in Job.all(ByCode(c)) { j.close() } }",
    ],
    ["the block creates", 'with currentTenant = c { let n = Job.create(code: "n") n.close() }'],
    ["no tenant block writes", "for j in js { j.close() with currentUser = cause { j.close() } }"],
  ])("leaves alone a row %s", async (_name, body) => {
    expect(await checked(body)).toEqual([]);
  });

  it("is refused when the block removes it by an expression", async () => {
    const own = "Job.all(ByCode(c))";
    const inBlock = (b: string) => model(`with currentTenant = c { ${b} }`, own);
    expect(await refusals(inBlock("Jobs.remove(js.first)"))).toBe(1);
    expect(await refusals(inBlock("let ks = Job.all(ByCode(c)) Jobs.remove(ks.first)"))).toBe(0);
  });

  it("cannot be written the other way round: the block's names end with it", async () => {
    const loom = await buildLoomModelUnchecked(
      model("with currentTenant = c { let n = Job.get(js.first.id) } n.close()"),
      "the unknown name is this test's subject",
    );
    expect(validateLoomModel(loom).map((d) => d.code)).toContain("loom.workflow-unknown-binding");
  });
});
