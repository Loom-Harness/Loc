// The fold-tenancy fact (`src/ir/enrich/fold-tenancy.ts`): which folded
// projections are tenant-scoped, the read scope of their rows, the refusal of a
// query-time projection over a scoped fold, and how a fold that also takes shared
// events is stored (`src/ir/plan/fold-parts.ts`).

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import {
  foldEventOrgs,
  foldFloorTerms,
  foldTenancyFor,
  foldTenancyVerdict,
} from "../../src/ir/enrich/fold-tenancy.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { foldParts, foldSplitProblems } from "../../src/ir/plan/fold-parts.js";
import type { ProjectionIR } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";
import { theSystem } from "../_helpers/system-view.js";

const FIXTURE = fs.readFileSync(
  path.resolve(__dirname, "../e2e/fixtures/ts-build/fold-tenant-scoped.ddd"),
  "utf8",
);

async function load(src: string) {
  const { model } = await parseString(src, { validate: false });
  const loom = enrichLoomModel(lowerModel(model));
  const sys = theSystem(loom);
  const proj = (name: string): ProjectionIR =>
    sys.subdomains
      .flatMap((s) => s.contexts)
      .flatMap((c) => c.projections)
      .find((p) => p.name === name)!;
  return { loom, sys, proj };
}

/** `Bookings` folds the shared `Booked` and the tenant event `Paid`. */
const mixed = (paid: string, booked = "seats := e.seats"): string =>
  FIXTURE.replace(
    "on(e: Booked) { seats := e.seats }",
    `taken: int\n        on(e: Booked) { ${booked} }\n        on(e: Paid) by e.plan { ${paid} }`,
  )
    .replace(
      "event Paid is tenantOwned { acct: Acct id, amount: int }",
      "event Paid is tenantOwned { acct: Acct id, plan: Plan id, amount: int }",
    )
    .replace(
      "emit Paid { acct: id, amount: amount }",
      "emit Paid { acct: id, plan: plan, amount: amount }",
    )
    .replace("operation pay(amount: int)", "operation pay(plan: Plan id, amount: int)");
const MIXED = mixed("taken += e.amount");

describe("a fold over tenant and shared events", () => {
  const problems = async (src: string) =>
    foldSplitProblems((await load(src)).proj("Bookings")).map((p) =>
      p.kind === "read" ? `${p.handler.event} reads ${p.field}` : `${p.kind} ${p.field}`,
    );

  it("is scoped, and keeps what the shared events write in a part with no tenant", async () => {
    const { sys, proj, loom } = await load(MIXED);
    const p = proj("Bookings");
    expect(foldTenancyVerdict(p, "Main", sys)).toBe("scoped");
    const { own, shared } = foldParts(p);
    const shape = (x: ProjectionIR) => [
      x.name,
      x.stateFields.map((f) => f.name),
      x.handlers.map((h) => h.event),
      foldTenancyFor(x) !== undefined,
    ];
    expect(shape(own)).toEqual(["Bookings", ["plan", "taken"], ["Paid"], true]);
    expect(shape(shared!)).toEqual(["BookingsShared", ["plan", "seats"], ["Booked"], false]);
    expect(validateLoomModel(loom).filter((d) => d.severity === "error")).toEqual([]);
  });

  it("leaves a fold over one kind of event in one table", async () => {
    const { proj } = await load(FIXTURE);
    for (const name of ["Totals", "Bookings"]) {
      expect(foldParts(proj(name))).toEqual({ own: proj(name) });
    }
  });

  it("refuses a field both kinds write", async () => {
    expect(await problems(mixed("seats := e.amount"))).toEqual(["both seats"]);
  });

  it("refuses a handler that reads the other side's field, either way", async () => {
    expect(await problems(mixed("taken := e.amount * seats"))).toEqual(["Paid reads seats"]);
    expect(await problems(mixed("taken += e.amount", "seats := e.seats + taken"))).toEqual([
      "Booked reads taken",
    ]);
  });

  it("refuses a shared field whose default another read would answer differently", async () => {
    const src = MIXED.replace("taken: int\n", "taken: int\n        at: datetime = now()\n").replace(
      "{ seats := e.seats }",
      "{ seats := e.seats  at := now() }",
    );
    expect(await problems(src)).toEqual(["start at"]);
  });

  it("is refused on a frozen backend", async () => {
    const { loom } = await load(MIXED.replace("platform: node", "platform: python"));
    const said = validateLoomModel(loom).filter((d) => d.code === "loom.target-frozen-unsupported");
    expect(said.map((d) => d.message).join()).toContain("Main.Bookings");
  });
});

describe("fold tenancy — verdicts", async () => {
  const { sys, proj } = await load(FIXTURE);

  it("a fold over tenant events (state AND event-sourced producers) is scoped", () => {
    expect(foldEventOrgs(proj("Totals"), "Main", sys)).toEqual({
      org: ["Main.Paid", "Main.Deposited"],
      none: [],
    });
    expect(foldTenancyVerdict(proj("Totals"), "Main", sys)).toBe("scoped");
    expect(proj("Totals").foldTenantClaim).toBe("tenantId");
  });

  it("a fold whose events are all crossTenant is exempt — no tenant column, unscoped", () => {
    expect(foldTenancyVerdict(proj("Bookings"), "Main", sys)).toBe("exempt");
    expect(foldTenancyFor(proj("Bookings"))).toBeUndefined();
  });

  it("the scoped fold's read scope is the tenant floor over the row's tenantId", () => {
    const t = foldTenancyFor(proj("Totals"))!;
    expect(t.scope.restrictions.map((r) => [r.kind, r.tenancy, r.capability])).toEqual([
      ["tenancy", "tenant", "tenantOwned"],
    ]);
    expect(foldFloorTerms(t)).toEqual([
      { field: "tenantId", column: "tenant_id", claim: "tenantId" },
    ]);
  });

  it("without a tenancy a fold is unscoped", async () => {
    const plain = FIXTURE.replace("tenancy using Org", "")
      .replace("tenant: user.tenantId", "")
      .replaceAll("is tenantOwned has crud", "has crud")
      .replace("is tenantOwned {", "{")
      .replaceAll(" crossTenant ", " ");
    const { sys: s2, proj: p2 } = await load(plain);
    expect(foldTenancyVerdict(p2("Totals"), "Main", s2)).toBe("unscoped");
    expect(foldTenancyFor(p2("Totals"))).toBeUndefined();
  });
});

describe("fold tenancy — refusals", () => {
  const codes = async (src: string): Promise<string[]> => {
    const { loom } = await load(src);
    return validateLoomModel(loom)
      .filter((d) => d.severity === "error")
      .map((d) => d.code ?? "");
  };

  it("admits the fixture", async () => {
    expect(await codes(FIXTURE)).toEqual([]);
  });

  it("refuses a query-time projection over a fold that also takes shared events", async () => {
    const over = MIXED.replace(
      "      projection Bookings key: plan {",
      "      projection Q { n: int  from Bookings as t  select n = count() }\n      projection Bookings key: plan {",
    );
    expect(await codes(over)).toEqual(["loom.tenancy-projection-over-scoped-fold"]);
  });

  it("refuses a query-time projection over a scoped fold, not over an exempt one", async () => {
    const over = (src: string) =>
      FIXTURE.replace(
        "      projection Bookings key: plan {",
        `      projection Q { n: int  from ${src} as t  select n = count() }\n      projection Bookings key: plan {`,
      );
    expect(await codes(over("Totals"))).toEqual(["loom.tenancy-projection-over-scoped-fold"]);
    expect(await codes(over("Bookings"))).toEqual([]);
  });
});
