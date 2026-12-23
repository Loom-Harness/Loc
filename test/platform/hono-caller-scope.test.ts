// Who a body runs for, as its entry spells it (`caller-scope.ts`).  Only the
// projection stores ask yet, always for a principal, so no booted tier reaches
// the other kinds: what is checked here is that the text runs against the kit
// and makes the value the plan says.
import { describe, expect, it } from "vitest";
import * as kit from "../../kit/node/platform/store.js";
import { spellMarkers } from "../../src/generator/_imports/symbol.js";
import { entryScopeKind } from "../../src/ir/plan/entry-scope.js";
import { callerScope, entryCaller } from "../../src/platform/hono/shared/caller-scope.js";

const user = { id: "ana", tenantId: "home", operatingOrg: "visited" };
/** Evaluates generated caller text with `who` bound to the user. */
const run = (text: string): unknown =>
  new Function("who", ...Object.keys(kit), `return ${spellMarkers(text)};`)(
    user,
    ...Object.values(kit),
  );

const claimed = { claim: "tenantId", operatingScope: false };
const switched = { claim: "tenantId", operatingScope: true };
const why = "Paid starts Ship";

describe("the caller", () => {
  it("of a request is its user, in the tenant the token names", () => {
    expect(run(callerScope({ kind: "principal", user: "who", tenant: claimed }))).toEqual({
      kind: "principal",
      user,
      tenant: "home",
    });
  });

  it("works in the tenant it switched to, a header or path tenant without a claim included", () => {
    for (const tenant of [switched, { claim: undefined, operatingScope: true }])
      expect(run(callerScope({ kind: "principal", user: "who", tenant }))).toMatchObject({
        tenant: "visited",
      });
  });

  it("has no tenant on a system without tenancy", () => {
    const tenant = { claim: undefined, operatingScope: false };
    expect(run(callerScope({ kind: "principal", user: "who", tenant }))).toMatchObject({
      tenant: null,
    });
  });

  it("of a reaction says what started it, and is not a principal", () => {
    expect(run(callerScope({ kind: "reaction", user: "who", tenant: switched, why }))).toEqual({
      kind: "reaction",
      user,
      tenant: "visited",
      why,
    });
  });
});

describe("an entry", () => {
  const entries = [
    ["operation", "caller", "principal"],
    ["operation", "anonymous", "anonymous"],
    ["workflowStart", "caller", "principal"],
    ["reactor", "system", "reaction"],
    ["workflowEventStart", "system", "reaction"],
  ] as const;
  it.each(entries)("%s for %s makes a caller of the plan's kind", (kind, principal, expected) => {
    const entry = { kind, principal } as Parameters<typeof entryCaller>[0];
    expect(entryScopeKind(entry)).toBe(expected);
    expect(run(entryCaller(entry, "who", claimed, why))).toMatchObject({ kind: expected });
  });

  it.each(["outboxRelay", "projectionFold", "health"] as const)("%s runs for no caller", (kind) => {
    const entry = { kind, principal: "system" } as Parameters<typeof entryCaller>[0];
    expect(() => entryCaller(entry, "who", claimed, why)).toThrow(/runs for no caller/);
  });
});
