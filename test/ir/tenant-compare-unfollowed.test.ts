// A tenant compare the rule cannot be written into is refused and says what to write
// (docs/tenancy.md → "Comparing tenants").

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked } from "../_helpers/ir.js";

const model = (members: string): string => `
system S {
  user { id: string  tenantId: Org id?  desk: string? }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org { name: string }
      valueObject Place { org: Org id?  floor: int }
      valueObject Room { place: Place?  door: int }
      domainService Pick { operation of(a: Org id?): Org id? { return a } }
      aggregate Card {
        title: string
        org: Org id?
        desk: string?
        orgs: Org id[]
        place: Place?
        room: Room?
        mark: string = ""
        ${members}
      }
      criterion Of(o: Org id?) of Card = this.org == o
      criterion Desk(d: string?) of Card = this.desk == d
      criterion AtDesk(d: string) of Card = this.desk == d
      query Q { }
      queryHandler Q(q: Q): int { return Card.all(QUERY).count() }
    }
  }
}`;

async function refusals(members: string, query = "Of(currentTenant)"): Promise<string[]> {
  const loom = await buildLoomModelUnchecked(
    model(members).replace("QUERY", query),
    "the refusals are what is tested",
  );
  return validateLoomModel(loom)
    .filter((d) => d.code === "loom.tenant-compare-unfollowed")
    .map((d) => d.message);
}

const mark = (test: string, params = "o: Org id?"): string =>
  `operation judge(${params}) { mark := ${test} ? "own" : "other" }`;

describe("loom.tenant-compare-unfollowed", () => {
  it.each([
    ["a parameter", mark("org == o")],
    ["a branch", mark("org == (title == mark ? currentTenant : o)")],
    ["a list", mark("[o].contains(org)")],
    ["a service's result beside a name", mark("Pick.of(org) == o")],
    ["elements of a list", `${mark("orgs.any(x => x == o)")}`],
    ["a gate over a list", "operation judge(o: Org id?) requires orgs.any(x => x != o) { }"],
  ])("follows %s", async (_name, members) => {
    expect(await refusals(members)).toEqual([]);
  });

  it.each([
    ["two calls", mark("Pick.of(org) == Pick.of(o)"), "Bind it first"],
    ["value objects", mark("place == at", "at: Place"), "Compare their fields"],
    ["value objects that hold one", mark("room == at", "at: Room"), "Compare their fields"],
    ["a list of value objects", mark("[at].contains(place)", "at: Place"), "Compare their fields"],
    [
      "a count inside a gate",
      "operation judge(o: Org id?) requires orgs.where(x => x != o).count() > 0 { }",
      "beside the condition",
    ],
  ])("refuses %s", async (_name, members, says) => {
    const found = await refusals(members);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(says);
  });

  it("asks beside the condition what the count cannot", async () => {
    const gate = "requires o != null && orgs.where(x => x == o).count() > 0";
    expect(await refusals(`operation judge(o: Org id?) ${gate} { }`)).toEqual([]);
  });

  it("refuses a claim that can be absent as the argument of a read", async () => {
    expect(await refusals("", "Desk(currentUser.desk)")).toHaveLength(1);
    expect(await refusals("", 'AtDesk(currentUser.desk ?? "none")')).toEqual([]);
  });
});
