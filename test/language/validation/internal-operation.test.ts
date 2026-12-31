// `internal operation x()`: what refuses it, and that nothing the scaffolds and
// the contract write names it.  What it does at run time is
// `test/fixtures/corpus/internal-operation.ddd`.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { isOperation, isProperty } from "../../../src/language/generated/ast.js";
import { printStructural } from "../../../src/language/print/index.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

interface Parts {
  operation?: string;
  route?: string;
  page?: string;
  platform?: string;
  test?: string;
}

const shop = ({
  operation,
  route = "",
  page,
  platform = "node",
  test = "",
}: Parts = {}) => `system Shop {
  roles { hr staff }
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sales { context Orders has handlers {
    aggregate Order is optimisticallyConcurrent {
      code: string
      paidAt: string = ""
      create(code: string) { code := code }
      operation update(code: string) { patch(code) }
      destroy {}
      operation close() { }
      ${operation ?? 'internal operation markPaid(at: string) when paidAt == "" { paidAt := at }'}
    }
  } }
  api SalesApi has routes(of: Sales) { ${route} }
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable api { platform: ${platformSource(platform)} contexts: [Orders] resources: [st] serves: SalesApi port: 3000 auth: required }
  ${test}
  ${
    page === undefined
      ? ""
      : `ui Web has pages(of: [SalesApi]), home { framework: react  ${page} }
  deployable web { platform: web design: shadcn targets: api ui: Web { SalesApi: api } port: 3001 auth: ui }`
  }
}`;

async function errors(src: string): Promise<{ code: string; message: string }[]> {
  const { model, diagnostics } = await parseString(src);
  const own = diagnostics.filter((d) => d.severity === 1);
  if (own.length > 0) return own.map((d) => ({ code: String(d.code), message: String(d.message) }));
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => ({ code: String(d.code), message: String(d.message) }));
}

describe("an internal operation", () => {
  it("is accepted", async () => {
    expect(await errors(shop())).toEqual([]);
  });

  const refused: Record<string, [Parts, code: string]> = {
    "a hand-written route": [
      { route: 'route POST "/pay" send Orders.MarkPaid' },
      "loom.route-send-record",
    ],
    "a hand-written route that spells the name out": [
      { route: 'route POST "/pay" send Orders.MarkPaidOrder' },
      "loom.route-send-record",
    ],
    "a route of another api": [
      {
        test: 'api PublicApi { route POST "/pay" send Orders.MarkPaid }',
      },
      "loom.route-send-record",
    ],
    "an api test": [
      { test: 'test e2e "t" against api { SalesApi.markPaidOrder(id: "x", at: "y") }' },
      "loom.e2e-unknown-operation",
    ],
    "a page's form": [
      {
        page: 'page X(id: Order id) { route: "/x/:id" body: OperationForm { SalesApi.markPaid(id: id) } }',
      },
      "loom.api-call-unknown-operation",
    ],
  };
  for (const [what, [parts, code]] of Object.entries(refused)) {
    it(`cannot be reached by ${what}, which is told why`, async () => {
      const found = await errors(shop(parts));
      expect(found.map((e) => e.code)).toEqual([code]);
      expect(found[0]!.message).toMatch(/'Order\.markPaid'(,| is) an internal operation/);
    });
  }

  it("takes no request limit", async () => {
    const limited = await errors(
      shop({ operation: "internal operation markPaid() rateLimited(5, per: hours(1)) { }" }),
    );
    expect(limited[0]).toMatchObject({ code: "loom.rate-limit-placement" });
    expect(limited[0]!.message).toContain("an internal operation");
  });

  it("needs no comma after a field, and stands on the operation's own line", async () => {
    const found = async (members: string) => {
      const { model, diagnostics } = await parseString(
        `system S { subdomain D { context C { aggregate A is optimisticallyConcurrent { ${members} } } } }`,
      );
      return {
        codes: diagnostics.filter((d) => d.severity === 1).map((d) => String(d.code)),
        internal: [...AstUtils.streamAllContents(model)].filter(isOperation).map((o) => o.internal),
        access: [...AstUtils.streamAllContents(model)]
          .filter(isProperty)
          .filter((p) => p.name === "note")
          .map((p) => p.access),
      };
    };
    expect(await found("note: string\n internal operation go() { }")).toEqual({
      codes: [],
      internal: [true],
      access: [undefined],
    });
    expect(await found("internal note: string\n operation go() { }")).toEqual({
      codes: [],
      internal: [false],
      access: ["internal"],
    });
    const behind = "internal";
    expect((await found(`note: string ${behind}\n operation go() { }`)).codes).toEqual([
      "loom.field-access-line",
    ]);
  });

  const lifecycle = (member: string): string =>
    shop({
      operation: "",
    }).replace(
      "aggregate Order",
      `aggregate Receipt is optimisticallyConcurrent { code: string  ${member} }
    aggregate Order`,
    );
  const both = "internal create(code: string)  internal destroy { }";

  it("may be a create or a destroy", async () => {
    expect(await errors(lifecycle(both))).toEqual([]);
  });

  it.each([
    ["a route to the create", 'route POST "/r" send Orders.CreateReceipt', "Receipt.create"],
    ["a route to the destroy", 'route POST "/r" send Orders.DestroyReceipt', "Receipt.destroy"],
  ])("refuses %s", async (_, route, named) => {
    const src = lifecycle(both).replace(
      "has routes(of: Sales) {",
      `has routes(of: Sales) { ${route}`,
    );
    const found = await errors(src);
    expect(found.map((e) => e.code)).toEqual(["loom.route-send-record"]);
    expect(found[0]!.message).toContain(`'${named}' is an internal operation`);
  });

  it("refuses an api test that calls the create or the destroy", async () => {
    for (const call of ['createReceipt(code: "x")', 'destroyReceipt(id: "x")']) {
      const src = `${lifecycle(both).slice(0, -1)} test e2e "t" against api { SalesApi.${call} } }`;
      expect((await errors(src)).map((e) => e.code)).toEqual(["loom.e2e-unknown-operation"]);
    }
  });

  it("says that a page form and a ui test name an internal one", async () => {
    const page = (body: string) =>
      shop({
        operation: "",
        page: `page X(id: Receipt id) { route: "/x/:id" body: ${body} }`,
      }).replace(
        "aggregate Order",
        `aggregate Receipt is optimisticallyConcurrent {
        code: string  derived display: string = code  ${both} }
    aggregate Order`,
      );
    const uiTest = (call: string) =>
      shop({ page: "", test: `test e2e "t" against web { ui.${call} }` });
    const cases: [src: string, code: string, named: string][] = [
      [page("CreateForm { of: Receipt }"), "loom.create-form-no-create", "Receipt.create"],
      [page("DestroyForm { of: Receipt }"), "loom.destroy-form-of-unresolved", "Receipt.destroy"],
      [uiTest('order.markPaid("x")'), "loom.e2e-unrouted-verb", "Order.markPaid"],
    ];
    for (const [src, code, named] of cases) {
      const found = await errors(src);
      const mine = found.filter((e) => e.code === code);
      expect(mine, JSON.stringify(found)).toHaveLength(1);
      expect(mine[0]!.message).toContain(`'${named}'`);
      expect(mine[0]!.message).toContain("an internal operation");
    }
  });

  it("writes no page control, route or contract entry for an internal create or destroy", async () => {
    const src = shop({ operation: "", page: "" }).replace(
      "aggregate Order",
      `aggregate Receipt is optimisticallyConcurrent {
        code: string  derived display: string = code  ${both} }
    aggregate Order`,
    );
    expect(await errors(src)).toEqual([]);
    // The context's own folder holds its command, handler and domain code.
    const naming = [...(await generateSystemFiles(src))]
      .filter(([, text]) => /(create|destroy|delete|new)[_-]?receipt|receipts\/new/i.test(text))
      .map(([p]) => p);
    expect(naming).toContain("api/orders/dispatch.ts");
    expect(naming.filter((p) => !p.startsWith("api/orders/"))).toEqual([]);
  });

  // Absence: no booted test can show that nothing was written.
  it("appears in no route, permission query, contract, client or page", async () => {
    const files = await generateSystemFiles(shop({ page: "" }));
    const naming = [...files]
      .filter(([, text]) => /mark_?-?paid/i.test(text))
      .map(([p]) => p)
      .sort();
    expect(naming).toEqual([
      "api/orders/bus.ts",
      "api/orders/dispatch.ts",
      "api/orders/order.gates.ts",
      "api/orders/order.ts",
      "docs/diagrams/domain.mmd",
    ]);
  });

  // A routed handler of the author's own may call one and answer with its
  // result or its refusal, so what a field asks of an operation holds here too.
  describe("a field's rules", () => {
    const secretive = (member: string) =>
      errors(
        shop({ operation: member }).replace(
          "code: string",
          "code: string  cost: int mask unless currentUser.role == hr  serial: string mask unless currentUser.role == hr  unique (code, serial)  contains lines: Line[]  entity Line { qty: int }",
        ),
      );
    const cases: Record<string, [body: string, code: string]> = {
      "its answer": ["operation x(): int { return cost }", "loom.mask-flow"],
      "its refusal": ["operation x() { precondition cost > 1 }", "loom.mask-flow"],
      "its `when`": ["operation x() when cost > 1 { }", "loom.mask-flow"],
      "its write to a key a masked field is in": [
        "operation x(v: string) { code := v }",
        "loom.field-mask-unique-oracle",
      ],
      "a part it is handed": [
        "operation x(l: Line) { lines += l }",
        "loom.entity-part-param-unsupported",
      ],
    };
    it.each(Object.entries(cases))("hold for %s", async (_, [body, code]) => {
      const asPublic = await secretive(body);
      expect(asPublic.map((e) => e.code)).toContain(code);
      // The permission query is a route's, so only a public one has it.
      const ofQuery = (e: { message: string }) => e.message.startsWith("'canXOrder'");
      expect(await secretive(`internal ${body}`)).toEqual(asPublic.filter((e) => !ofQuery(e)));
    });
  });

  it("says to choose where both words stand in front", async () => {
    for (const [member, says] of [
      ["internal private operation x() { }", "takes one of 'private' and 'internal'"],
      ["private internal operation x() { }", "takes one of 'private' and 'internal'"],
      ["note: string  private internal create() { }", "'create' takes 'internal' alone"],
    ] as const) {
      const { diagnostics } = await parseString(
        `system S { subdomain D { context C { aggregate A is optimisticallyConcurrent { ${member} } } } }`,
      );
      const found = diagnostics.filter((d) => d.severity === 1).map((d) => String(d.message));
      expect(found).toHaveLength(1);
      expect(found[0]).toContain(says);
    }
  });

  it("is not the word for an operation of a part", async () => {
    const found = await errors(
      shop({
        operation: `contains lines: Line[]  entity Line { qty: int  internal operation set(q: int) { qty := q } }
      operation go(q: int) { for l in lines { l.set(q) } }`,
      }),
    );
    expect(found.map((e) => e.code)).toEqual(["loom.callable-modifier-not-allowed-here"]);
    expect(found[0]!.message).toContain("Only a body of its aggregate calls one");
  });

  it("stands on the line of the create or destroy it marks", async () => {
    for (const member of ["create(note: string)", "destroy { }"]) {
      const { diagnostics } = await parseString(
        `system S { subdomain D { context C { aggregate A is optimisticallyConcurrent { note: string ${"internal"}\n ${member} } } } }`,
      );
      expect(diagnostics.filter((d) => d.severity === 1).map((d) => String(d.code))).toEqual([
        "loom.field-access-line",
      ]);
    }
  });

  it("prints back as written", async () => {
    const { model } = await parseString(
      `system S { subdomain D { context C { aggregate A is optimisticallyConcurrent { n: int,
        internal operation go(): int requires true when n == 0 { return n } } } } }`,
    );
    expect(printStructural(model.members[0]!)).toContain(
      "internal operation go(): int requires true when n == 0",
    );
  });

  it("is refused on a frozen backend as a create or destroy too", async () => {
    const found = await errors(lifecycle(both).replace("platform: node", "platform: java"));
    expect(
      found.filter((e) => /^(create|destroy) 'Receipt/.test(e.message)).length,
    ).toBeGreaterThan(0);
    expect(new Set(found.map((e) => e.code))).toEqual(new Set(["loom.target-frozen-unsupported"]));
  });

  it("is refused on a frozen backend", async () => {
    for (const platform of ["dotnet", "java", "python", "elixir"]) {
      const found = await errors(shop({ platform }));
      const mine = found.filter((e) => e.message.includes("an `internal` operation"));
      expect(
        mine.map((e) => e.code),
        platform,
      ).toEqual(["loom.target-frozen-unsupported"]);
    }
  });
});
