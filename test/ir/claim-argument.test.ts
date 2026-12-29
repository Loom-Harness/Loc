// A read handed a claim the caller may lack is refused, however the claim gets there
// (docs/auth.md → "A caller without an optional claim").  The model has no tenants.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked } from "../_helpers/ir.js";

const model = (body: string, service: string): string => `
system S {
  user { id: string  team: Team id?  desk: string? }
  subdomain M {
    context C has handlers {
      aggregate Team { name: string }
      aggregate Card { team: Team id?  desk: string? }
      criterion In(t: Team id?) of Card = this.team == t
      criterion Mine of Card = this.team == currentUser.team
      criterion Desk(d: string?) of Card = this.desk == d
      domainService Pick {
        operation of(a: string?): string? { return a }
        operation named(a: string?): string { return a ?? "none" }
      }
      domainService Reads { operation many(a: string?): int { ${service} } }
      query Q { flag: bool }
      queryHandler Q(q: Q): int ${body}
    }
  }
}`;

const READS = "let rows = Card.all(Desk(a))  return rows.count()";

async function refusals(body: string, service = "return 0"): Promise<string[]> {
  const loom = await buildLoomModelUnchecked(
    model(body, service),
    "the refusals are what is tested",
  );
  return validateLoomModel(loom)
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code} ${d.message}`);
}

describe("loom.current-user-claim-argument", () => {
  it.each([
    ["a claim", "{ return Card.all(In(currentUser.team)).count() }"],
    ["a local", "{ let t = currentUser.desk  return Card.all(Desk(t)).count() }"],
    ["a service's answer", "{ return Card.all(Desk(Pick.of(currentUser.desk))).count() }"],
    ["a local of one", "{ let t = Pick.of(currentUser.desk)  return Card.all(Desk(t)).count() }"],
    [
      "a default that can be null",
      "{ let x: string? = null  return Card.all(Desk(currentUser.desk ?? x)).count() }",
    ],
    ["a branch", '{ return Card.all(Desk(q.flag ? currentUser.desk : "none")).count() }'],
    [
      "a `match`",
      '{ return Card.all(Desk(match { q.flag => currentUser.desk  else => "none" })).count() }',
    ],
    [
      "the other claim",
      "requires currentUser.team != null { return Card.all(Desk(currentUser.desk)).count() }",
    ],
    ["the argument of a service that reads", "{ return Reads.many(currentUser.desk) }", READS],
    [
      "through a local of that service",
      "{ return Reads.many(currentUser.desk) }",
      READS.replace("let rows", "let b = a  let rows").replace("Desk(a)", "Desk(b)"),
    ],
  ])("refuses %s, and does not speak of tenants", async (_name, body, service?: string) => {
    const found = await refusals(body, service);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("loom.current-user-claim-argument ");
    expect(found[0]).toContain("Read the claim in the criterion itself");
    expect(found[0]).not.toMatch(/tenant/i);
  });

  it.each([
    ["the claim in the criterion", "{ return Card.all(Mine).count() }"],
    [
      "a gate that asks for it",
      "requires currentUser.team != null { return Card.all(In(currentUser.team)).count() }",
    ],
    [
      "a `requires` before it",
      "{ requires currentUser.desk != null  return Card.all(Desk(currentUser.desk)).count() }",
    ],
    [
      "a `requires` over the local",
      "{ let t = currentUser.desk  requires t != null  return Card.all(Desk(t)).count() }",
    ],
    [
      "a branch that asks for it",
      '{ return Card.all(Desk(currentUser.desk != null ? currentUser.desk : "none")).count() }',
    ],
    ["a default", '{ return Card.all(Desk(currentUser.desk ?? "none")).count() }'],
    [
      "a service that always answers",
      "{ return Card.all(Desk(Pick.named(currentUser.desk))).count() }",
    ],
    ["a service that reads nothing with it", "{ return Reads.many(currentUser.desk) }"],
    [
      "a service that asks first",
      "{ return Reads.many(currentUser.desk) }",
      `if a == null { return 0 }  ${READS}`,
    ],
  ])("follows %s", async (_name, body, service?: string) => {
    expect(await refusals(body, service)).toEqual([]);
  });
});
