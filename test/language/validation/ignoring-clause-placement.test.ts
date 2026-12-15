// M-T5.25 — `ignoring` written where nothing reads it back.
//
// `PostfixExpr` admits a trailing `IgnoringClause` so an inline
// `let xs = Repo.findAll(…) ignoring softDeletable` parses.  A postfix chain is
// admissible ANYWHERE an expression is, so the same clause also parses on a
// `group by` operand, a `select` body, a `join`'s `on`, a `where`
// sub-expression and a page-body read — and every one of those positions drops
// it during lowering.  Before this gate:
//
//   group by o.status ignoring softDeletable   → .where(and(eq(status,…), not(eq(isDeleted,true))))
//   ignoring softDeletable / group by o.status → .where(eq(status,…))
//
// Same model, same intent, opposite data — decided by where in the clause list
// the word sits, with no diagnostic either way.  These pin BOTH directions: the
// three legal homes stay clean, every dropping position errors.

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

const CODE = "loom.ignoring-clause-placement";

const codesOf = (diags: { code?: unknown }[]): string[] =>
  diags.map((d) => String(d.code ?? "")).filter(Boolean);

/** A soft-deletable `Order` + a projection whose query clauses the caller
 *  supplies — the exact shape the finding was reproduced from
 *  (`test/fixtures/corpus/projection-groupby.ddd` + `softDeletable`). */
const withProjection = (clauses: string) => `
  system S {
    subdomain Sales {
      context Orders {
        enum OrderStatus { Draft Confirmed Cancelled }
        aggregate Customer with crudish { name: string  derived display: string = name }
        aggregate Order with crudish, softDeletable {
          code: string
          total: money
          status: OrderStatus
          customerId: Customer id
          derived display: string = code
        }
        repository Orders for Order
        repository Customers for Customer
        projection SalesByStatus {
          status: OrderStatus
          orders: int
          ${clauses}
        }
      }
    }
  }`;

/** The three legal homes in one model — a repository `find … ignoring`, and two
 *  inline `let`-bound reads.  Shape lifted from
 *  `test/generator/dotnet/filter-bypass.test.ts`, the suite that pins the
 *  emission of exactly these spellings. */
const LEGAL_READS = `
  system S {
    capability softDeletable { isDeleted: bool  filter this.isDeleted == false }
    subdomain D { context C {
      criterion BigOrders() of Order = this.total > 0
      aggregate Order with softDeletable { total: int }
      repository OrderRepo for Order
      criterion OrdersRecent of Order = this.total > 0
      workflow Sweep {
        create(x: int) {
          let xs = OrderRepo.all(BigOrders()) ignoring softDeletable
          let ys = OrderRepo.all(BigOrders()) ignoring *
          for o1 in xs { }
          for o2 in ys { }
        }
      }
    }}
    storage pg { type: postgres }
    resource cState { for: C, kind: state, use: pg }
    deployable api { platform: dotnet  contexts: [C]  dataSources: [cState]  port: 3000   serves: none
}
  }`;

describe("loom.ignoring-clause-placement — the bypass clause only where it is read back", () => {
  it("errors on `group by <expr> ignoring <Cap>` — the clause binds the GROUPING expression and is dropped", async () => {
    const { diagnostics } = await parseString(
      withProjection(`
          from Order as o
          group by o.status ignoring softDeletable
          select status = o.status, orders = count()`),
    );
    expect(codesOf(diagnostics)).toContain(CODE);
  });

  it("errors on a `select` body's trailing `ignoring`", async () => {
    // On the LAST select entry: an `ignoring` written mid-list would eat the
    // following entry as another capability name (`ignoring softDeletable,
    // orders` — the clause takes a comma-separated list), which is a syntax
    // error, not this gate.
    const { diagnostics } = await parseString(
      withProjection(`
          from Order as o
          group by o.status
          select status = o.status, orders = count() ignoring softDeletable`),
    );
    expect(codesOf(diagnostics)).toContain(CODE);
  });

  it("errors on a `where`-position SUB-expression's `ignoring` (not the clause slot)", async () => {
    const { diagnostics } = await parseString(
      withProjection(`
          from Order as o
          where o.status == OrderStatus.Confirmed ignoring softDeletable
          group by o.status
          select status = o.status, orders = count()`),
    );
    expect(codesOf(diagnostics)).toContain(CODE);
  });

  it("accepts the projection's own `where`-position clause slot — the legal spelling", async () => {
    const { diagnostics } = await parseString(
      withProjection(`
          from Order as o
          ignoring softDeletable
          group by o.status
          select status = o.status, orders = count()`),
    );
    // Error-free, so the verdict below is on a model that actually parsed.
    expect(diagnostics.filter((d) => d.severity === 1).map((d) => d.message)).toEqual([]);
    expect(codesOf(diagnostics)).not.toContain(CODE);
  });

  it("accepts a repository `find … ignoring …` and an inline `let … = Repo.findAll(…) ignoring …`", async () => {
    const { diagnostics } = await parseString(LEGAL_READS);
    // No ERRORS at all — so the "not.toContain" below is a real verdict on a
    // model that actually parsed, not on one the parser gave up on.
    expect(diagnostics.filter((d) => d.severity === 1).map((d) => d.message)).toEqual([]);
    expect(codesOf(diagnostics)).not.toContain(CODE);
  });

  it("errors when a `let` binds something OTHER than a repository read", async () => {
    // `resolveBypass` is spread only by lower-workflow's two `repo-run` arms,
    // so an `ignoring` on any other let-bound chain is dropped just as silently
    // as one on a `group by` operand.
    const { diagnostics } = await parseString(
      LEGAL_READS.replace(
        "let ys = OrderRepo.all(BigOrders()) ignoring *",
        "let n = o1.total.abs() ignoring softDeletable",
      ),
    );
    expect(codesOf(diagnostics)).toContain(CODE);
  });

  describe("single-row reads — `find(<Criterion>)` / `findById`", () => {
    const singleRow = (wfBody: string, svcBody = "return true") => `
      system S {
        capability softDeletable { isDeleted: bool  filter this.isDeleted == false }
        subdomain D { context C {
          criterion Big(min: int) of Order = this.total > min
          aggregate Order with softDeletable {
            total: int
            operation bump() { total := total + 1 }
          }
          repository Orders for Order
          domainService Q {
            operation probe(id: Order id, min: int): bool { ${svcBody} }
          }
          workflow w { create(id: Order id, min: int) { ${wfBody} } }
        }}
        storage pg { type: postgres }
        resource cState { for: C, kind: state, use: pg }
        deployable api { platform: node  contexts: [C]  dataSources: [cState]  port: 3000   serves: none
}
      }`;
    const errorsOf = async (src: string) =>
      (await parseString(src)).diagnostics.filter((d) => d.severity === 1).map((d) => d.message);

    it("accepts `if let o = Repo.find(C) ignoring …` — the if-let source reads it", async () => {
      expect(
        await errorsOf(
          singleRow("if let o = Orders.find(Big(min)) ignoring softDeletable { o.bump() }"),
        ),
      ).toEqual([]);
      expect(
        await errorsOf(singleRow("if let o = Orders.find(Big(min)) ignoring * { o.bump() }")),
      ).toEqual([]);
    });

    it("accepts `find(C)` / `findById` with `ignoring` in a domain-service expression", async () => {
      expect(
        await errorsOf(
          singleRow(
            "",
            "return Orders.find(id) ignoring * != null && Orders.find(Big(min)) ignoring softDeletable == null",
          ),
        ),
      ).toEqual([]);
    });

    it("accepts `find(id) … ignoring` as a workflow `if let` source — it calls its own method", async () => {
      expect(
        await errorsOf(singleRow("if let o = Orders.find(id) ignoring * { o.bump() }")),
      ).toEqual([]);
    });

    it("accepts a `let`-bound `find(C)` / `find(id)` with `ignoring` in a workflow", async () => {
      expect(
        await errorsOf(
          singleRow(
            "let a = Orders.find(Big(min)) ignoring softDeletable\n let b = Orders.find(id) ignoring *\n if let x = a { x.bump() }\n if let y = b { y.bump() }",
          ),
        ),
      ).toEqual([]);
    });

    it("accepts `let o = Agg.find(id) ignoring …` in a context integration test", async () => {
      const src = singleRow("").replace(
        "workflow w {",
        'test "reads a deleted order" {\n let o = Order.find(Order.create(total: 1).id) ignoring softDeletable\n expect(o.total).toBe(1)\n }\n workflow w {',
      );
      expect(codesOf((await parseString(src)).diagnostics)).not.toContain(CODE);
    });

    it("errors on `find(C) … ignoring` in an aggregate unit test — nothing reads it there", async () => {
      const src = singleRow("").replace(
        "operation bump() { total := total + 1 }",
        'operation bump() { total := total + 1 }\n test "t" { let o = Orders.find(Big(1)) ignoring * }',
      );
      expect(codesOf((await parseString(src)).diagnostics)).toContain(CODE);
    });

    it("accepts `all(C) … ignoring` in a domain-service expression and `let` — it runs its own retrieval", async () => {
      expect(
        await errorsOf(
          singleRow("", "return (Orders.all(Big(min)) ignoring softDeletable).count > 0"),
        ),
      ).toEqual([]);
      expect(
        await errorsOf(
          singleRow("", "let xs = Orders.all(Big(min)) ignoring *\n return xs.count > 0"),
        ),
      ).toEqual([]);
    });

    it("errors on a bare `all() … ignoring` in a domain service — the whole-collection read carries no stance", async () => {
      const { diagnostics } = await parseString(
        singleRow("", "return (Orders.all() ignoring softDeletable).count > 0"),
      );
      expect(codesOf(diagnostics)).toContain(CODE);
    });
  });
});
