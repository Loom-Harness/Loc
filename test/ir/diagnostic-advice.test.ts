// A refusal names the real cause and a fix that validates.  Each case pins the
// message and then parses the model the message advises, expecting no error.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

/** Every error and warning, AST phase first (IR validation runs only on a
 *  model the AST phases accept, as in the CLI). */
async function diagnose(source: string, severity: "error" | "warning" = "error") {
  const { model, errors } = await parseString(source);
  if (errors.length > 0) return errors.map((message) => ({ code: "", message, source: "" }));
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === severity)
    .map((d) => ({
      code: d.code ?? "",
      message: d.message,
      source: d.source,
      origin: d.origin,
    }));
}

const only = async (source: string) => {
  const found = await diagnose(source);
  expect(found).toHaveLength(1);
  return found[0]!;
};

describe("a `create` parameter naming a containment", () => {
  const model = (create: string, ops = "") => `
    context Ops {
      aggregate Order { ref: string  lines: Line[]
        entity Line { sku: string }
        ${create}
        ${ops}
      }
    }`;

  it("says it is a containment, and the advised form validates", async () => {
    const d = await only(model("create(ref: string, lines: Line[]) { this.ref := ref }"));
    expect(d.message).toContain("'lines' names a containment");
    expect(d.message).not.toContain("names no field");
    expect(
      await diagnose(
        model(
          "create(ref: string) { this.ref := ref }",
          "operation addLine(sku: string) { lines += Line { sku: sku } }",
        ),
      ),
    ).toEqual([]);
  });
});

describe("a read condition that cannot run in the database", () => {
  const parts = `
    context Ops {
      aggregate Order { ref: string  lines: Line[]
        entity Line { sku: string } }
      criterion HasLine(s: string) of Order = lines.any(l => l.sku == s)
      queryHandler Q(s: string): Order paged { let r = Order.all(HasLine(s))  return r }
    }`;

  it("names the criterion the author wrote, once, where it is written", async () => {
    const d = await only(parts);
    expect(d.code).toBe("loom.retrieval-where-not-queryable");
    expect(d.message).toContain("criterion 'HasLine'");
    expect(d.message).not.toContain("findAllBy");
    expect(d.source).toBe("Ops/criterion HasLine");
    expect("origin" in d && d.origin).toBeTruthy();
  });

  it("blames the part rows, and the advised `exists` validates", async () => {
    const d = await only(parts);
    expect(d.message).toContain("over the 'Line' part rows");
    expect(d.message).toContain("'exists Line as x where x.<ownerId> == this.id && …'");
    expect(
      await diagnose(`
    context Ops {
      aggregate Order { ref: string }
      aggregate Line { order: Order id  sku: string }
      criterion HasLine(s: string) of Order = exists Line as l where l.order == this.id && l.sku == s
      queryHandler Q(s: string): Order paged { let r = Order.all(HasLine(s))  return r }
    }`),
    ).toEqual([]);
  });
});

describe("a declared `find`", () => {
  const find = "find byRef(r: string): Order? where this.ref == r";

  it.each([
    ["in an aggregate", `context Ops { aggregate Order { ref: string\n ${find}\n } }`],
    [
      "in a repository block",
      `context Ops { aggregate Order { ref: string }\n repository Orders for Order {\n ${find}\n } }`,
    ],
  ])("%s says there is none and what reads instead", async (_label, source) => {
    const [d] = await diagnose(source);
    expect(d!.message).toContain("There is no `find` declaration");
  });

  it("the advised reads validate", async () => {
    expect(
      await diagnose(`
    context Ops {
      aggregate Order { ref: string }
      criterion ByRef(r: string) of Order = ref == r
      queryHandler One(r: string): Order? { let o = Order.find(ByRef(r))  return o }
      queryHandler Many(r: string): Order[] { let xs = Order.all(ByRef(r))  return xs }
    }`),
    ).toEqual([]);
  });
});

const workflow = (decl: string) => `
  system S { subdomain D { context Ops {
    aggregate Order has crud { ref: string  operation go() { ref := "x" } }
    payload Res { ref: string }
    error Nope { why: string }
    criterion ByRef(r: string) of Order = ref == r
    ${decl}
  } } }`;

describe("a workflow result type that is supported only inside a union", () => {
  const body = "{ let x = Order.get(o)  return Res { ref: x.ref } }";

  it("says so, and the union form validates", async () => {
    const d = await only(workflow(`workflow W { create(o: Order id): Res ${body} }`));
    expect(d.message).toContain("only as a success variant of a union with an 'error' variant");
    expect(
      await diagnose(
        workflow(`workflow W transactional { create(o: Order id): Res or Nope ${body} }`),
      ),
    ).toEqual([]);
  });

  it("does not warn the required `transactional` has no effect", async () => {
    const source = workflow(
      `workflow W transactional { create(o: Order id): Res or Nope ${body} }`,
    );
    expect((await diagnose(source, "warning")).map((d) => d.code)).not.toContain(
      "loom.transactional-no-effect",
    );
  });

  it("still warns where nothing requires the keyword", async () => {
    const source = workflow(
      "workflow W transactional { create(o: Order id) { let x = Order.get(o) } }",
    );
    expect((await diagnose(source, "warning")).map((d) => d.code)).toContain(
      "loom.transactional-no-effect",
    );
  });
});

describe("`if let` over a source that is no optional read", () => {
  it("lists the forms that validate, an optional binding included", async () => {
    const d = await only(
      workflow("workflow W { create(o: Order id) { if let x = Order.get(o) { x.go() } } }"),
    );
    expect(d.message).toContain("a 'let' binding of one of these");
    expect(
      await diagnose(
        workflow(
          "workflow W { create(r: string) { let c = Order.find(ByRef(r))  if let x = c { x.go() } } }",
        ),
      ),
    ).toEqual([]);
  });
});

describe("an ungated tenant-registry create", () => {
  const registry = (org: string, rest = "") => `
    system S {
      user { id: guid  dept: string }
      subdomain D {
        tenancy using Org
        context Ops {
          ${org}
          ${rest}
        }
      }
    }`;
  const gate = 'currentUser.dept != ""';
  const bare = "aggregate Org { name: string  create(name: string) { this.name := name } }";

  it("advises the header, and each advised gate validates", async () => {
    const d = await only(registry(bare));
    expect(d.code).toBe("loom.tenancy-root-create-ungated");
    expect(d.message).toContain("in the create's header");
    for (const source of [
      registry(
        `aggregate Org { name: string  create(name: string) requires ${gate} { this.name := name } }`,
      ),
      registry(bare, `policy { write Org requires ${gate} }`),
      registry(
        "aggregate Org has crud(requires: Founder) { name: string }",
        `policy Founder(): bool = ${gate}`,
      ),
    ]) {
      expect(await diagnose(source)).toEqual([]);
    }
  });
});

describe("an unprobed reference in a system without tenancy", () => {
  const system = (field: string) => `
    system S {
      subdomain D {
        context Cat has handlers { aggregate Product has crud { sku: string } }
        context Ops has handlers {
          event Opened { note: Note id, product: Cat.Product id }
          aggregate Note persistedAs: eventLog { product: Cat.Product id${field}
            create(product: Cat.Product id) { emit Opened { note: id, product: product } }
            apply(e: Opened) { product := e.product } }
        }
      }
      api Api has routes(of: D)
      storage pg { type: postgres }
      resource cs { for: Cat, kind: state, use: pg }
      resource os { for: Ops, kind: state, use: pg }
      resource ol { for: Ops, kind: eventLog, use: pg }
      deployable d { platform: node, contexts: [Cat, Ops], dataSources: [cs, os, ol], serves: Api, port: 3000 }
    }`;

  it("speaks of existence, not of a tenant, and `unchecked` validates", async () => {
    const d = await only(system(""));
    expect(d.message).toContain("cannot check at write time that the referenced row exists");
    expect(d.message).not.toMatch(/tenant/i);
    expect(await diagnose(system(" unchecked"))).toEqual([]);
  });
});
