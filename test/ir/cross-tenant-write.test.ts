// `loom.cross-tenant-write` (`plan/cross-tenant-writes.ts`): a row read with
// `ignoring tenantOwned` is written only inside a tenant block, whatever kind
// of body reads it.  The refusal is an absence claim, so no booted tier carries
// it; the run-time half is `test/fixtures/corpus/cross-tenant-write.ddd`.

import { describe, expect, it } from "vitest";
import { crossTenantWrites } from "../../src/ir/plan/cross-tenant-writes.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked } from "../_helpers/ir.js";

const model = (body: string, read = "Job.all(ByCode(c)) ignoring tenantOwned") => `
language Domain { term Job { plural: Jobs } term Org { plural: Orgs } }
system S {
  user { id: string  tenantId: string }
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
      domainService Closer {
        operation run(j: Job) { j.close() }
        operation back(j: Job): Job { j.close() return j }
      }
      domainService Reader {
        operation one(c: string): Job? { return Job.find(ByCode(c)) ignoring tenantOwned }
        operation deep(c: string): Job? { return Reader.one(c) }
        operation union(c: string): Job or Nope {
          let r = Job.find(ByCode(c)) ignoring tenantOwned
          return r ?? Nope { why: "none" }
        }
      }
      commandHandler H(c: string): int {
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

const ONE = "Job.find(ByCode(c)) ignoring tenantOwned";

const BLOCK = "with organizationContext.org = j.tenantId { j.close() }";

describe("loom.cross-tenant-write", () => {
  it("refuses an operation call, a service write and a removal", async () => {
    expect(await refusals(model("for j in js { j.close() }"))).toBe(1);
    expect(await refusals(model("for j in js { Closer.run(j) }"))).toBe(1);
    expect(await refusals(model("for j in js { Jobs.remove(j) }"))).toBe(1);
  });

  it("refuses the same under `ignoring *`", async () => {
    expect(
      await refusals(model("for j in js { j.close() }", "Job.all(ByCode(c)) ignoring *")),
    ).toBe(1);
  });

  it("admits the write inside a tenant block, and any write of a scoped read", async () => {
    expect(await refusals(model(`for j in js { ${BLOCK} }`))).toBe(0);
    expect(await refusals(model("for j in js { j.close() }", "Job.all(ByCode(c))"))).toBe(0);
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
    if (block.kind !== "with-org") throw new Error("not a tenant block");
    expect(block.savesInScope.map((s) => s.name)).toEqual(["j"]);
    expect(loop.savesPerIteration).toEqual([]);
  });

  it.each([
    ["`if let` over the local", "if let j = x { j.close() }"],
    ["`if let` over an alias of it", "let y = x if let j = y { j.close() }"],
    ["an alias of the narrowed row", "if let y = x { let j = y j.close() }"],
    ["a `match` arm", "match x { Job j => { j.close() } else => { } }"],
    ["what a service gives back", "if let j = x { let k = Closer.back(j) }"],
    [
      "a block that changes only the principal",
      "if let j = x { with currentUser = cause { j.close() } }",
    ],
  ])("follows the row through %s", async (_name, body) => {
    expect(await errorsOver(body)).toEqual(["loom.cross-tenant-write"]);
  });

  it.each([
    ["a service that reads it", "Reader.one(c)", "if let j = x { j.close() }"],
    ["a service that calls that service", "Reader.deep(c)", "if let j = x { j.close() }"],
    [
      "a service that answers a union",
      "Reader.union(c)",
      "match x { Job j => { j.close() } Nope n => { } }",
    ],
  ])("follows the row out of %s", async (_name, read, body) => {
    expect(await errorsOver(body, read)).toEqual(["loom.cross-tenant-write"]);
  });

  it("refuses to remove a row no name holds, inside a block too", async () => {
    expect(await refusals(model("Jobs.remove(js.first)"))).toBe(1);
    expect(
      await refusals(model("with organizationContext.org = c { Jobs.remove(js.first) }")),
    ).toBe(1);
  });

  it("clears the mark of a name bound again, but not of the row an outer block holds", async () => {
    const again = `for j in js { let n = j.code }
        let ks = Job.all(ByCode(c))
        for j in ks { j.close() }`;
    expect(await refusals(model(again))).toBe(0);
    const branches = `for j in js { if c == "a" { let j = Job.get(j.id) } else { j.close() } }`;
    expect(await refusals(model(branches))).toBe(1);
  });

  it("admits `if let` over a local that a scoped read bound", async () => {
    expect(await errorsOver("if let j = x { j.close() }", "Job.find(ByCode(c))")).toEqual([]);
  });

  it("checks the org of a row narrowed from a local, inside a block", async () => {
    const body = "if let j = x { with organizationContext.org = c { j.close() } }";
    const loom = await buildLoomModelUnchecked(
      model(body, ONE).replace("let js =", "let x ="),
      "only the plan is read here",
    );
    const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    const plan = crossTenantWrites(ctx.commandHandlers[0]!.statements, ctx);
    expect(plan.outside).toEqual([]);
    expect([...plan.guarded.values()].map((g) => g.rows)).toEqual([["j"]]);
  });
});
