// `loom.cross-tenant-write` (`plan/cross-tenant-writes.ts`): a row read with
// `ignoring tenantOwned` is written only inside a tenant block, whatever kind
// of body reads it.  The refusal is an absence claim, so no booted tier carries
// it; the run-time half is `test/fixtures/corpus/cross-tenant-write.ddd`.

import { describe, expect, it } from "vitest";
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
      }
      criterion ByCode(c: string) of Job = this.code == c
      domainService Closer { operation run(j: Job) { j.close() } }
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
});
