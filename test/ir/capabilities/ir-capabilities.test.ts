// Verifies macro-contributed capabilities propagate through lowering
// onto AggregateIR.contextFilters / contextStamps.  Replaces the
// previous `ir-flags.test.ts` which asserted against the old
// `flags.isAuditable` / `flags.softDelete` shape.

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

describe("macro capabilities propagate to AggregateIR", () => {
  it("audit + auditable trio populates contextStamps with onCreate + onUpdate rules", async () => {
    // Typed-capabilities Phase 3: the built-in `auditable` capability
    // co-locates fields + stamps, so a single `is timestamped, attributed` populates the
    // aggregate's contextStamps directly.
    const ir = await buildLoomModel(`
      system Demo {
        user { id: string  role: string }
        subdomain M { context C {
          aggregate Order is timestamped, attributed, optimisticallyConcurrent {
            subject: string
          }
        }}
      }
    `);
    const agg = findAgg(ir, "Order");
    expect(agg.contextStamps).toBeDefined();
    const events = (agg.contextStamps ?? []).map((s) => s.event).sort();
    expect(events).toEqual(["create", "update"]);
    const createRule = agg.contextStamps!.find((s) => s.event === "create")!;
    const createFields = createRule.assignments.map((a) => a.field).sort();
    expect(createFields).toEqual(["createdAt", "createdBy", "updatedAt", "updatedBy"]);
    const updateRule = agg.contextStamps!.find((s) => s.event === "update")!;
    const updateFields = updateRule.assignments.map((a) => a.field).sort();
    expect(updateFields).toEqual(["updatedAt", "updatedBy"]);
  });

  it("the `softDeletable` capability populates contextFilters with one predicate", async () => {
    const ir = await buildLoomModel(`
      system Demo {
        subdomain M { context C {
          aggregate Doc is softDeletable, optimisticallyConcurrent {
            subject: string
          }
        }}
      }
    `);
    const agg = findAgg(ir, "Doc");
    expect(loweredAggregate(agg).contextFilters).toBeDefined();
    expect(loweredAggregate(agg).contextFilters!.length).toBe(1);
    const pred = loweredAggregate(agg).contextFilters![0]!;
    expect(pred.kind).toBe("unary");
    if (pred.kind === "unary") {
      expect(pred.op).toBe("!");
      expect(pred.operand.kind).toBe("member");
      if (pred.operand.kind === "member") {
        expect(pred.operand.member).toBe("isDeleted");
        expect(pred.operand.receiver.kind).toBe("this");
      }
    }
  });

  it("contextFilterOrigins records the capability a filter came from (Slice 0 provenance seam)", async () => {
    // A capability filter carries its origin; a hand-written aggregate-local
    // filter carries `undefined` — index-aligned with contextFilters.  This is
    // the provenance the `ignoring <Cap>` bypass surface resolves against.
    const ir = await buildLoomModel(`
      system Demo {
        subdomain M { context C {
          aggregate Doc is softDeletable, optimisticallyConcurrent {
            archived: bool
            filter not this.archived
          }
        }}
      }
    `);
    const agg = findAgg(ir, "Doc");
    // Two filters: softDeletable's `!this.isDeleted` + the local `!this.archived`.
    expect(loweredAggregate(agg).contextFilters!.length).toBe(2);
    expect(loweredAggregate(agg).contextFilterOrigins).toBeDefined();
    expect(loweredAggregate(agg).contextFilterOrigins!.length).toBe(
      loweredAggregate(agg).contextFilters!.length,
    );
    // The capability filter is tagged; the hand-written one is not.
    expect(loweredAggregate(agg).contextFilterOrigins).toContain("softDeletable");
    expect(loweredAggregate(agg).contextFilterOrigins).toContain(undefined);
  });

  it("contextFilterOrigins holds an undefined slot per filter when none came from a capability", async () => {
    const ir = await buildLoomModel(`
      system Demo {
        subdomain M { context C {
          aggregate Doc is optimisticallyConcurrent {
            archived: bool
            filter not this.archived
          }
        }}
      }
    `);
    const agg = findAgg(ir, "Doc");
    expect(loweredAggregate(agg).contextFilters!.length).toBe(1);
    // Only a hand-written filter → one `undefined` origin and ref, index-aligned.
    expect(loweredAggregate(agg).contextFilterOrigins).toEqual([undefined]);
    expect(loweredAggregate(agg).contextFilterRefs).toEqual([undefined]);
  });

  it("composed trios yield both capability kinds, independently", async () => {
    const ir = await buildLoomModel(`
      system Demo {
        user { id: string  role: string }
        subdomain M { context C {
          aggregate Order is timestamped, attributed, softDeletable, optimisticallyConcurrent {
            subject: string
          }
        }}
      }
    `);
    const agg = findAgg(ir, "Order");
    expect(agg.contextStamps?.length).toBe(2);
    expect(loweredAggregate(agg).contextFilters?.length).toBe(1);
  });

  it("the `auditable` capability co-locates fields AND stamps in one `with`", async () => {
    // Typed-capabilities Phase 3: unlike the old state/behavior macro split,
    // the built-in `auditable` capability bundles both — `is timestamped, attributed` alone
    // contributes the four audit fields and the create/update stamps.  As a
    // typed application (not a string group), it does NOT register
    // `implementsCapabilities`.
    const ir = await buildHostedModel(`
      system Demo {
        user { id: string  role: string }
        subdomain M { context C {
          aggregate Order is timestamped, attributed, optimisticallyConcurrent {
            subject: string
          }
        }}
      }
    `);
    const agg = findAgg(ir, "Order");
    expect(agg.contextStamps?.length).toBe(2);
    expect(responseRows(ir, agg).map((f) => f.name)).toEqual(
      expect.arrayContaining(["createdAt", "updatedAt", "createdBy", "updatedBy"]),
    );
  });

  it("`auditable`'s `createdBy/updatedBy: User id` lower to the principal's id scalar", async () => {
    // `User id` names the auth PRINCIPAL (no `aggregate User`), so it must NOT
    // become a strong-id (`{ kind: "id", targetName: "User" }`) — that emits a
    // dangling `UserId`/`UserId` class on every backend.  It lowers to the
    // scalar declared by `user { id: <type> }`, and tracks that type.
    for (const idType of ["string", "guid"] as const) {
      const ir = await buildHostedModel(`
        system Demo {
          user { id: ${idType}  role: string }
          subdomain M { context C {
            aggregate Order is timestamped, attributed, optimisticallyConcurrent {
              subject: string
            }
          }}
        }
      `);
      const agg = findAgg(ir, "Order");
      for (const name of ["createdBy", "updatedBy"]) {
        const wf = responseRows(ir, agg).find((f) => f.name === name)!;
        expect(wf, `${name} present in wireShape`).toBeDefined();
        expect(wf.type, `${name} is a plain ${idType} scalar, not a UserId strong-id`).toEqual({
          kind: "primitive",
          name: idType,
        });
      }
    }
  });

  it("aggregates without macros have empty capability filters and stamps", async () => {
    const ir = await buildLoomModel(`
      system Demo {
        subdomain M { context C {
          aggregate Plain is optimisticallyConcurrent {
            subject: string
          }
        }}
      }
    `);
    const agg = findAgg(ir, "Plain");
    expect(loweredAggregate(agg).contextFilters).toEqual([]);
    expect(agg.contextStamps).toEqual([]);
  });
});
