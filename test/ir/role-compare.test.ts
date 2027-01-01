// A compare of the caller's role with anything but a role of the catalogue shows no known
// role, and a string outside the catalogue is refused wherever it reaches such a compare.
// A refused model emits nothing, so no booted tier can carry the refusals; the role a caller
// sends runs in `test/fixtures/corpus/mask-branch-claims.ddd`.

import { describe, expect, it } from "vitest";
import { claimAwareView } from "../../src/ir/plan/absent-claims.js";
import { deployableView } from "../../src/ir/util/tenancy-view.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const model = (members: string, context = "") => `system S {
  roles { staff hr }
  user { id: string  role: string  roles: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core { context Work has handlers {
    policy Is(r: string): bool = currentUser.role == r
    policy Among(r: string): bool = ["hr", r].contains(currentUser.role)
    domainService Roles { operation same(a: string, b: string): bool { return a == b } }
    aggregate Obs has crud {
      note: string
      hist: int
      function same(a: string, b: string): bool = a == b
      ${members}
    }
    ${context}
  } }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  resource state { for: Work, kind: state, use: pg }
  deployable d { platform: node contexts: [Work] resources: [state] serves: WorkApi port: 4000 auth: required }
}`;

async function loomOf(members: string, context?: string) {
  const { model: ast, errors } = await parseString(model(members, context));
  expect(errors).toEqual([]);
  return toLoomModel(ast);
}

const refusals = async (members: string, context?: string): Promise<string[]> =>
  validateLoomModel(await loomOf(members, context))
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code} ${d.source}: ${d.message}`);

const gated = (gate: string) => `operation a(): int requires ${gate} { return hist }`;

describe("a string outside the catalogue that reaches a compare with the role", () => {
  it.each<[string, (role: string) => [members: string, context?: string]]>([
    ["a policy's parameter", (r) => [gated(`Is("${r}")`)]],
    ["a list a policy asks", (r) => [gated(`Among("${r}")`)]],
    ["a list", (r) => [gated(`["${r}"].contains(currentUser.role)`)]],
    ["a function", (r) => [gated(`same(currentUser.role, "${r}")`)]],
    ["a domain service", (r) => [gated(`Roles.same(currentUser.role, "${r}")`)]],
    [
      "a called operation, two calls deep",
      (r) => [
        `private operation q(r: string) { precondition currentUser.role != r  note := "q" }
         private operation p(r: string) { q(r) }
         operation a() { p("${r}") }`,
      ],
    ],
    [
      "a local",
      (r) => [`operation a() { let b = "${r}"  precondition currentUser.role == b  note := "x" }`],
    ],
    [
      "a workflow's local",
      (r) => [
        "",
        `workflow W { create a(n: int) { let b = "${r}"  precondition currentUser.role == b and n > 0 } }`,
      ],
    ],
  ])("is refused through %s", async (_, of) => {
    const refused = await refusals(...of("boss"));
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatch(/^loom\.role-unknown Work\/.*a\)?: 'boss' is not a role/);
    expect(await refusals(...of("hr"))).toEqual([]);
  });

  it.each([
    [
      "a local of the same name in another branch",
      `operation a(x: bool) {
         if x { let b = "hr"  precondition currentUser.role == b  note := "h" }
         else { let b = "boss"  note := b }
       }`,
    ],
    [
      "a local of the same name in another branch of a handler",
      `operation touch() { note := "t" }`,
      `command K { obs: Obs id  x: bool }
       commandHandler K(c: K) {
         let o = Obs.get(c.obs)
         if c.x { let b = "hr"  precondition currentUser.role == b  o.touch() }
         else { let b = "boss"  precondition o.note != b  o.touch() }
       }`,
    ],
    [
      "a parameter a lambda's own shadows",
      `private operation p(r: string) {
         precondition ["hr"].any(r => currentUser.role == r)  note := r
       }
       operation a() { p("boss") }`,
    ],
  ])("is no string of %s", async (_, members: string, context?: string) => {
    expect(await refusals(members, context)).toEqual([]);
  });

  it("leaves a string that meets no role alone", async () => {
    expect(await refusals(gated('same(note, "boss") and Roles.same(note, "boss")'))).toEqual([]);
  });
});

describe("what shows that the caller has a role of the catalogue", () => {
  /** The gate of `a` as a live deployable reads it. */
  const gate = async (members: string) => {
    const [sys] = (await loomOf(members)).systems;
    const [ctx] = claimAwareView(deployableView(sys!, sys!.deployables[0]!)).subdomains[0]!
      .contexts;
    return JSON.stringify(ctx!.aggregates[0]!.operations.find((o) => o.name === "a")!.statements);
  };
  const namesTheRoles = '"value":"hr"';

  it.each([
    ["a field", gated("currentUser.role == note")],
    ["a field through a policy", gated("Is(note)")],
    [
      "a parameter",
      "operation a(r: string): int { precondition currentUser.role == r  return hist }",
    ],
    ["another string", gated('Is("boss") and currentUser.role != staff')],
  ])("not a compare with %s", async (_, members) => {
    expect(await gate(members)).toContain(namesTheRoles);
  });

  it("a compare with one of its names", async () => {
    expect(
      await gate(gated("currentUser.role == staff and note != currentUser.role")),
    ).not.toContain(namesTheRoles);
  });
});
