// Hand-written capability declarations produce identical IR to
// macro-emitted ones.  This is the "macros are sugar" proof: every
// macro contribution can be replaced by direct source.  If this
// equivalence ever breaks, the macro system has stopped being sugar
// and has become a privileged channel — exactly what we're trying
// to prevent.

import { describe, expect, it } from "vitest";
import type { AggregateIR, EnrichedLoomModel } from "../../../src/ir/types/loom-ir.js";
import { loweredAggregate } from "../../../src/ir/types/lowered.js";
import { buildHostedModel, buildLoomModel, responseRows } from "../../_helpers/ir.js";

function findAgg(ir: EnrichedLoomModel, name: string): AggregateIR {
  for (const s of ir.systems) {
    for (const m of s.subdomains) {
      for (const c of m.contexts) {
        for (const a of c.aggregates) if (a.name === name) return a;
      }
    }
  }
  throw new Error(`aggregate ${name} not found in IR`);
}

/** Deep-clone `value` with every `origin` key stripped.  A prelude/macro
 *  capability's spliced members carry no `$cstNode` of their own, so
 *  `lowerExpr`'s M14 origin wrapper (src/ir/lower/lower-expr.ts) leaves
 *  them `origin: undefined` — while the hand-written equivalent, lowered
 *  straight from real `.ddd` text, gets a real `source` origin.  The
 *  equivalence this test asserts is structural, not "same origin" — see
 *  the matching helper in typed-capability-equivalence.test.ts. */
function stripOrigin<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => stripOrigin(v)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "origin") continue;
      out[k] = stripOrigin(v);
    }
    return out as T;
  }
  return value;
}

describe("source-level capabilities (hand-written, no macro)", () => {
  it("`filter !this.isDeleted` produces contextFilters[0]", async () => {
    const ir = await buildLoomModel(`
      system Demo {
        subdomain M { context C {
          aggregate Doc is optimisticallyConcurrent {
            subject: string
            isDeleted: bool
            filter not this.isDeleted
          }
        }}
      }
    `);
    const agg = findAgg(ir, "Doc");
    expect(loweredAggregate(agg).contextFilters?.length).toBe(1);
    const pred = loweredAggregate(agg).contextFilters![0]!;
    expect(pred.kind).toBe("unary");
    if (pred.kind === "unary") {
      expect(pred.op).toBe("!");
      expect(pred.operand.kind).toBe("member");
    }
  });

  it("`stamp onCreate { ... }` produces contextStamps[0]", async () => {
    const ir = await buildLoomModel(`
      system Demo {
        subdomain M { context C {
          aggregate Doc is optimisticallyConcurrent {
            stamped createdAt: datetime
            subject: string
            stamp onCreate {
              createdAt := now()
            }
          }
        }}
      }
    `);
    const agg = findAgg(ir, "Doc");
    expect(agg.contextStamps?.length).toBe(1);
    const rule = agg.contextStamps![0]!;
    expect(rule.event).toBe("create");
    expect(rule.assignments[0]!.field).toBe("createdAt");
  });

  it("the `softDeletable` capability == hand-written state + filter", async () => {
    // The built-in capability co-locates state + filter on the aggregate;
    // hand-writing the same fields + `filter` yields matching IR.
    const handIR = await buildHostedModel(`
      system Demo {
        subdomain M { context C {
          aggregate Order is optimisticallyConcurrent {
            subject: string
            internal isDeleted: bool
            protected deletedAt: datetime?
            filter not this.isDeleted
          }
        }}
      }
    `);
    const capIR = await buildHostedModel(`
      system Demo {
        subdomain M { context C {
          aggregate Order is softDeletable, optimisticallyConcurrent {
            subject: string
          }
        }}
      }
    `);
    const hand = findAgg(handIR, "Order");
    const cap = findAgg(capIR, "Order");
    expect(JSON.stringify(stripOrigin(loweredAggregate(hand).contextFilters))).toEqual(
      JSON.stringify(stripOrigin(loweredAggregate(cap).contextFilters)),
    );
    expect(responseRows(handIR, hand).map((f) => f.name)).toEqual(
      responseRows(capIR, cap).map((f) => f.name),
    );
  });
});

describe("context-level propagation", () => {
  it("`filter` at context level applies to every aggregate inside", async () => {
    const ir = await buildLoomModel(`
      system Demo {
        subdomain M {
          context C {
            filter not this.isDeleted
            aggregate Order is optimisticallyConcurrent {
              subject: string
              isDeleted: bool
            }
            aggregate Customer is optimisticallyConcurrent {
              name: string
              isDeleted: bool
            }
          }
        }
      }
    `);
    const order = findAgg(ir, "Order");
    const customer = findAgg(ir, "Customer");
    expect(loweredAggregate(order).contextFilters?.length).toBe(1);
    expect(loweredAggregate(customer).contextFilters?.length).toBe(1);
  });

  it("context-level + aggregate-level capabilities concatenate", async () => {
    const ir = await buildLoomModel(`
      system Demo {
        subdomain M {
          context C {
            filter not this.isDeleted
            aggregate Order is optimisticallyConcurrent {
              subject: string
              isDeleted: bool
              archived: bool
              filter not this.archived
            }
          }
        }
      }
    `);
    const order = findAgg(ir, "Order");
    // Two filters: one propagated from context, one declared locally.
    expect(loweredAggregate(order).contextFilters?.length).toBe(2);
  });
});

describe("context-level filter propagation", () => {
  it("an unqualified context filter propagates to every aggregate", async () => {
    const ir = await buildLoomModel(`
      system Demo {
        subdomain M {
          context C {
            filter not this.isDeleted
            aggregate Order is optimisticallyConcurrent {
              subject: string
              isDeleted: bool
            }
            aggregate Customer is optimisticallyConcurrent {
              name: string
              isDeleted: bool
            }
          }
        }
      }
    `);
    expect(loweredAggregate(findAgg(ir, "Order")).contextFilters?.length).toBe(1);
    expect(loweredAggregate(findAgg(ir, "Customer")).contextFilters?.length).toBe(1);
  });
});

describe("macro-call composition: `*ByDefault` context macros", () => {
  it("`has softDelete` fans state + filter + ops across every aggregate", async () => {
    const ir = await buildHostedModel(`
      system Demo {
        subdomain M { context C has softDelete {
          aggregate Order is optimisticallyConcurrent { subject: string }
          aggregate Customer is optimisticallyConcurrent { name: string }
        }}
      }
    `);
    for (const name of ["Order", "Customer"]) {
      const agg = findAgg(ir, name);
      expect(loweredAggregate(agg).contextFilters?.length).toBe(1);
      // `isDeleted` is the internal filter flag (a domain member); `deletedAt` is the API-read row.
      expect(agg.fields.map((f) => f.name)).toEqual(
        expect.arrayContaining(["isDeleted", "deletedAt"]),
      );
      expect(responseRows(ir, agg).map((f) => f.name)).toContain("deletedAt");
      expect((agg.operations ?? []).map((o) => o.name)).toEqual(
        expect.arrayContaining(["softDelete", "restore"]),
      );
    }
  });

  it("`softDelete` matches explicit `is softDeletable, has softDelete` per aggregate", async () => {
    const byDefault = await buildHostedModel(`
      system Demo {
        subdomain M { context C has softDelete {
          aggregate Order is optimisticallyConcurrent { subject: string }
        }}
      }
    `);
    const explicit = await buildHostedModel(`
      system Demo {
        subdomain M { context C {
          aggregate Order is softDeletable, optimisticallyConcurrent has softDelete { subject: string }
        }}
      }
    `);
    const orderD = findAgg(byDefault, "Order");
    const orderE = findAgg(explicit, "Order");
    expect(JSON.stringify(loweredAggregate(orderD).contextFilters)).toEqual(
      JSON.stringify(loweredAggregate(orderE).contextFilters),
    );
    expect(responseRows(byDefault, orderD).map((f) => f.name)).toEqual(
      responseRows(explicit, orderE).map((f) => f.name),
    );
    expect((orderD.operations ?? []).map((o) => o.name)).toEqual(
      (orderE.operations ?? []).map((o) => o.name),
    );
  });

  it("context-level `is timestamped, attributed` fans the capability (fields + stamps) to every aggregate", async () => {
    // Typed-capabilities Phase 3: the built-in `auditable` capability applied at
    // context scope replaces the former `auditedByDefault` macro.
    const ir = await buildHostedModel(`
      system Demo {
        user { id: string  role: string }
        subdomain M { context C is timestamped, attributed {
          aggregate Order is optimisticallyConcurrent { subject: string }
          aggregate Customer is optimisticallyConcurrent { name: string }
        }}
      }
    `);
    for (const name of ["Order", "Customer"]) {
      const agg = findAgg(ir, name);
      expect(agg.contextStamps?.length).toBe(2);
      expect(responseRows(ir, agg).map((f) => f.name)).toEqual(
        expect.arrayContaining(["createdAt", "updatedAt", "createdBy", "updatedBy"]),
      );
    }
  });
});
