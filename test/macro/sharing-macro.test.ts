// `shareable` is an aggregate-targeted marker macro that emits its share
// surface as siblings of the host.  These pin what the expander does with it
// beyond the share rules themselves (`test/ir/share-gates.test.ts`): the host
// keeps the `shareable` tag, the emitted `<X>Share` is expanded exactly once,
// and the forms that cannot reach the macro are refused rather than tagging a
// host with no share surface.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { type Aggregate, isAggregate } from "../../src/language/generated/ast.js";
import { CAPABILITIES_TAG } from "../../src/util/capability-tag.js";
import { parseString } from "../_helpers/parse.js";

const tagsOf = (a: Aggregate): string[] =>
  (a as { [CAPABILITIES_TAG]?: string[] })[CAPABILITIES_TAG] ?? [];

const system = (ctxHead: string, docDecl: string): string => `
system S {
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C${ctxHead} {
      aggregate Org has crud { name: string }
      ${docDecl}
    }
  }
}`;

describe("`has sharing` macro", () => {
  it("tags the host and emits the share surface beside it, expanded once", async () => {
    const { model, errors } = await parseString(
      system("", "aggregate Doc is tenantOwned has sharing, crud { title: string }"),
    );
    expect(errors).toEqual([]);
    const aggs = new Map(
      [...AstUtils.streamAllContents(model)].filter(isAggregate).map((a) => [a.name, a]),
    );
    expect(tagsOf(aggs.get("Doc")!)).toEqual(["tenantOwned", "shareable"]);
    expect(tagsOf(aggs.get("DocShare")!)).toEqual(["tenantOwned"]);
  });

  it("is refused without a `tenancy by`", async () => {
    const { diagnostics } = await parseString(`
context C {
  aggregate Doc is tenantOwned has sharing { title: string }
}`);
    expect(diagnostics.map((d) => d.code)).toContain("loom.shareable-no-tenancy");
  });

  it("takes `is shareable` written beside it, once", async () => {
    const { model, errors } = await parseString(
      system("", "aggregate Doc is tenantOwned, shareable has sharing { title: string }"),
    );
    expect(errors).toEqual([]);
    const doc = [...AstUtils.streamAllContents(model)]
      .filter(isAggregate)
      .find((a) => a.name === "Doc")!;
    expect(tagsOf(doc)).toEqual(["tenantOwned", "shareable"]);
  });

  it("refuses `has sharing` on a context", async () => {
    const { diagnostics } = await parseString(
      system(" has sharing", "aggregate Doc is tenantOwned { title: string }"),
    );
    expect(diagnostics.map((d) => d.code)).toContain("loom.macro-target-mismatch");
  });
});
