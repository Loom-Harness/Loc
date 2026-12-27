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
  user { id: guid  role: string }
  subdomain Sales { context Orders has handlers {
    aggregate Order is optimisticallyConcurrent has crud {
      code: string
      paidAt: string immutable = ""
      operation close() { }
      ${operation ?? 'internal operation markPaid(at: string) when paidAt == "" { paidAt := at }'}
    }
  } }
  api SalesApi has routes(of: Sales) { ${route} }
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable api { platform: ${platformSource(platform)} contexts: [Orders] dataSources: [st] serves: SalesApi port: 3000 auth: required }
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
      { page: 'page X { route: "/x" body: OperationForm { SalesApi.markPaid } }' },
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

  // `note: string` + `internal operation …`: line breaks carry no meaning, and
  // the word is a field's modifier too.
  describe("right after a field", () => {
    const parsed = async (members: string) => {
      const src = `system S { subdomain D { context C { aggregate A is optimisticallyConcurrent { ${members} } } } }`;
      const { model, diagnostics } = await parseString(src);
      const ops = [...AstUtils.streamAllContents(model)].filter(isOperation);
      const fields = [...AstUtils.streamAllContents(model)].filter(isProperty);
      return {
        model,
        found: diagnostics.map((d) => String(d.code)).filter((c) => /comma/.test(c)),
        messages: diagnostics.map((d) => String(d.message)).join("\n"),
        internal: ops.map((o) => o.internal),
        access: fields.filter((f) => f.name === "note").map((f) => f.access),
      };
    };

    for (const members of [
      "note: string\n internal operation go() { }",
      "note: string internal\n operation go() { }",
      "note: string sensitive(pii)\n // why\n internal operation go() { }",
      "note: string internal internal operation go() { }",
    ]) {
      it(`is an error without the comma: ${JSON.stringify(members)}`, async () => {
        const r = await parsed(members);
        expect(r.found).toEqual(["loom.operation-internal-comma"]);
        expect(r.messages).toContain("internal operation go(…)' makes the operation internal");
        expect(r.messages).toContain("internal, operation go(…)' hides the field");
      });
    }

    it("belongs to the operation or to the field, as the comma says", async () => {
      expect(await parsed("note: string, internal operation go() { }")).toMatchObject({
        found: [],
        internal: [true],
        access: [undefined],
      });
      expect(await parsed("note: string internal, operation go() { }")).toMatchObject({
        found: [],
        internal: [false],
        access: ["internal"],
      });
    });

    it("needs none after a default, a private operation or another member", async () => {
      for (const members of [
        'note: string = ""\n internal operation go() { }',
        "note: string internal\n private operation go() { }",
        "note: string\n derived n: string = note\n internal operation go() { }",
        "note: string\n operation a() { }\n internal operation go() { }",
      ])
        expect((await parsed(members)).found, members).toEqual([]);
    });

    it("is no mixed-comma warning, and prints back with its comma", async () => {
      for (const members of [
        "a: string\n b: string,\n internal operation go() { }",
        "a: string\n b: string internal,\n operation go() { }",
      ]) {
        const r = await parsed(members);
        expect(r.found, members).toEqual([]);
        const printed = printStructural(r.model.members[0]!);
        expect(printed).toMatch(/b: string( internal)?,\n/);
        expect(printStructural((await parseString(printed)).model.members[0]!)).toBe(printed);
      }
    });
  });

  it("is refused on a `create`", async () => {
    const found = await errors(shop({ operation: "internal create(code: string) { }" }));
    expect(found.map((e) => e.code)).toContain("loom.callable-modifier-not-allowed-here");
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

  it("prints back as written", async () => {
    const { model } = await parseString(
      `system S { subdomain D { context C { aggregate A is optimisticallyConcurrent { n: int,
        internal operation go(): int requires true when n == 0 { return n } } } } }`,
    );
    expect(printStructural(model.members[0]!)).toContain(
      "internal operation go(): int requires true when n == 0",
    );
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
