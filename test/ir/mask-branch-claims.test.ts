// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md).
// A branch holds a field's mask only when it rules out a missing claim
// (`src/ir/enrich/mask-held.ts`): a mask is not true for a caller without the claim it
// compares, and a condition in a body means what it says.  A refused model emits nothing, so
// no booted tier can carry the refusals; the accepted half runs in
// `test/fixtures/corpus/mask-branch-claims.ddd`.

import { describe, expect, it } from "vitest";
import { claimAwareView } from "../../src/ir/plan/absent-claims.js";
import type { ExprIR } from "../../src/ir/types/loom-ir.js";
import { deployableView } from "../../src/ir/util/tenancy-view.js";
import { walkExprDeep } from "../../src/ir/util/walk.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const NOT_X = 'currentUser.email != "x"';
const HAS = "currentUser.email != null";

interface Model {
  mask?: string;
  members?: string;
  context?: string;
}

const model = ({ mask = NOT_X, members = "", context = "" }: Model) =>
  `system S {
  roles { hr staff }
  user { id: guid  role: string  email: string?  region: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core { context Work has handlers {
    aggregate Obs has crud {
      note: string
      hist: int mask unless ${mask}
      ${members}
    }
    payload R { h: int? }
    ${context}
  } }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  resource state { for: Work, kind: state, use: pg }
  deployable d { platform: node contexts: [Work] resources: [state] serves: WorkApi port: 4000 auth: required }
}`;

async function loomOf(m: Model) {
  const { model: ast, errors } = await parseString(model(m));
  expect(errors).toEqual([]);
  return toLoomModel(ast);
}

const refusals = async (m: Model): Promise<string[]> =>
  validateLoomModel(await loomOf(m))
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code}: ${d.message}`);

const query = (body: string): string =>
  `query Q { obs: Obs id }  queryHandler Q(q: Q): R { let o = Obs.get(q.obs)  ${body} }`;

const HINT = "write `currentUser.email != null and …`";

/** `body` with the condition as the mask says it is refused with the hint, and with the
 *  question whether the claim is there it is accepted. */
async function expectClaimNeeded(of: (cond: string) => Model): Promise<void> {
  const refused = await refusals(of(NOT_X));
  expect(refused.length).toBeGreaterThan(0);
  for (const r of refused) {
    expect(r).toContain("loom.mask-flow: ");
    expect(r).toContain(HINT);
  }
  expect(await refusals(of(`${HAS} and ${NOT_X}`))).toEqual([]);
}

describe("a branch on a mask that compares an optional claim", () => {
  it.each<[string, (cond: string) => Model]>([
    ["a ternary", (c) => ({ context: query(`return R { h: (${c}) ? o.hist : null }`) })],
    [
      "a match",
      (c) => ({ context: query(`return R { h: match { ${c} => o.hist  else => null } }`) }),
    ],
    [
      "an operation's if",
      (c) => ({ members: `operation peek(): int { if ${c} { return hist }  return 0 }` }),
    ],
    [
      "the right side of an and",
      (c) => ({ members: `operation low(): bool { return ${c} and hist < 5 }` }),
    ],
  ])("%s holds it only with the claim asked for", async (_, of) => {
    await expectClaimNeeded(of);
  });

  it("reads a `not` as the comparison it is about, on either side", async () => {
    const mask = 'not (currentUser.email == "x")';
    const of = (cond: string, m = mask): Model => ({
      mask: m,
      context: query(`return R { h: (${cond}) ? o.hist : null }`),
    });
    expect(await refusals(of(mask))).toEqual([expect.stringContaining(HINT)]);
    expect(await refusals(of(mask, NOT_X))).toEqual([expect.stringContaining(HINT)]);
    expect(await refusals(of(`${HAS} and ${mask}`))).toEqual([]);
    expect(
      await refusals(of(`not (currentUser.email == null or currentUser.email == "x")`)),
    ).toEqual([]);
    expect(await refusals(of(`${HAS} and ${NOT_X}`))).toEqual([]);
  });

  it("does not count an early return, whatever it asks", async () => {
    for (const out of [
      'currentUser.email == "x"',
      'currentUser.email == null or currentUser.email == "x"',
    ])
      expect(
        await refusals({
          members: `operation peek(): int { if ${out} { return 0 }  return hist }`,
        }),
      ).toContainEqual(expect.stringContaining("loom.mask-flow: "));
  });

  it("holds a `derived` computed from the field by the same terms", async () => {
    await expectClaimNeeded((c) => ({
      members: 'derived band: string = "b" + string(hist)',
      context: `payload B { b: string? }  query P { obs: Obs id }
        queryHandler P(q: P): B { let o = Obs.get(q.obs)  return B { b: (${c}) ? o.band : null } }`,
    }));
  });

  it("takes the claim asked for by a branch around it, or by a gate", async () => {
    const nested = (outer: string, inner: string): Model => ({
      members: `operation peek(): int { if ${outer} { if ${inner} { return hist } }  return 0 }`,
    });
    expect(await refusals(nested(HAS, NOT_X))).toEqual([]);
    expect(await refusals(nested(NOT_X, "1 == 1"))).not.toEqual([]);
    expect(
      await refusals({
        members: `operation peek(): int requires ${HAS} { if ${NOT_X} { return hist }  return 0 }`,
      }),
    ).toEqual([]);
  });

  it("holds a mask with an `or` by the claim asked for in the same place", async () => {
    const of = (cond: string): Model => ({
      mask: `${NOT_X} or currentUser.role == hr`,
      context: query(`return R { h: (${cond}) ? o.hist : null }`),
    });
    expect(await refusals(of(`${NOT_X} or currentUser.role == hr`))).toEqual([
      expect.stringContaining(HINT),
    ]);
    expect(await refusals(of(`(${HAS} and ${NOT_X}) or currentUser.role == hr`))).toEqual([]);
  });
});

describe("what stays as it is", () => {
  it("a gate holds the mask by its own text", async () => {
    expect(
      await refusals({ members: `operation peek(): int requires ${NOT_X} { return hist }` }),
    ).toEqual([]);
    expect(
      await refusals({ members: `operation low() requires ${NOT_X} and hist < 5 { note := "l" }` }),
    ).toEqual([]);
  });

  it("a precondition on the caller is a gate, and holds it by its own text", async () => {
    for (const c of [NOT_X, 'not (currentUser.email == "x")', `${HAS} and ${NOT_X}`])
      expect(
        await refusals({
          members: `operation peek(): int { precondition ${c}  return hist }
            operation low() { precondition ${c} and hist < 5  note := "l" }`,
          context: `command C { obs: Obs id }  commandHandler C(cmd: C): R {
              precondition ${c}  let o = Obs.get(cmd.obs)  return R { h: o.hist } }
            ${query("return R { h: o.hist }").replace("let o", `precondition ${c}  let o`)}`,
        }),
      ).toEqual([]);
    const [refused] = await refusals({
      members: `operation low() { precondition not (${NOT_X} and hist < 5)  note := "l" }`,
    });
    expect(refused).toContain("loom.mask-flow: ");
  });

  it.each([
    'currentUser.region != "x"',
    'not (currentUser.region == "x")',
    'currentUser.email == "x"',
    "currentUser.role == hr",
    "currentUser.role == hr or currentUser.role == staff",
  ])("a branch on `%s`, which a missing claim never passes, holds it", async (mask) => {
    expect(
      await refusals({ mask, context: query(`return R { h: (${mask}) ? o.hist : null }`) }),
    ).toEqual([]);
  });
});

describe("a role outside the catalogue", () => {
  const mask = "currentUser.role != staff";
  const of = (cond: string): Model => ({
    mask,
    context: query(`return R { h: (${cond}) ? o.hist : null }`),
  });

  it("is ruled out by naming the roles", async () => {
    for (const cond of [mask, `currentUser.role != null and ${mask}`])
      expect(await refusals(of(cond))).toEqual([
        expect.stringContaining("name the roles it admits"),
      ]);
    expect(await refusals(of(`currentUser.role == hr and ${mask}`))).toEqual([]);
    expect(
      await refusals(of(`(currentUser.role == staff or currentUser.role == hr) and ${mask}`)),
    ).toEqual([]);
  });
});

describe("a gate on a role outside the catalogue", () => {
  const mask = "currentUser.role != staff";
  const written = "currentUser.role != null and currentUser.role != staff";
  const names = '"value":"hr"';

  it("names the roles, though it asks for null itself", async () => {
    const loom = await loomOf({
      mask: written,
      members: `operation peek(): int requires ${written} { return hist }`,
      context: query("return R { h: null }").replace("let o", `precondition ${written}  let o`),
    });
    const [sys] = loom.systems;
    const [ctx] = claimAwareView(deployableView(sys!, sys!.deployables[0]!)).subdomains[0]!
      .contexts;
    const [agg] = ctx!.aggregates;
    const slots = {
      requires: agg!.operations.find((o) => o.name === "peek")!.statements[0],
      precondition: ctx!.queryHandlers.find((h) => h.name === "Q")!.statements[0],
      mask: agg!.fields.find((f) => f.name === "hist"),
    };
    for (const [slot, at] of Object.entries(slots))
      expect(JSON.stringify(at), slot).toContain(names);
  });

  it("answers `can` over the field by the gate that leads the operation", async () => {
    for (const m of [mask, NOT_X])
      expect(
        await refusals({
          mask: m,
          members: `operation close() requires ${m} when hist > 3 { note := "c" }`,
        }),
      ).toEqual([]);
  });
});

describe("a write under a branch", () => {
  const gates = async (cond: string): Promise<number> => {
    const loom = await loomOf({
      members: "private operation put(v: int) { hist := v }",
      context: `command C { obs: Obs id  v: int }  commandHandler C(cmd: C) {
        let o = Obs.get(cmd.obs)  if ${cond} { o.put(cmd.v) } }`,
    });
    const handler = loom.systems[0]!.subdomains[0]!.contexts[0]!.commandHandlers.find(
      (h) => h.name === "C",
    )!;
    return handler.statements.filter((s) => s.kind === "requires" && s.maskWriteOf).length;
  };

  it("takes the mask's gate unless the branch asks for the claim", async () => {
    expect(await gates(NOT_X)).toBe(1);
    expect(await gates(`${HAS} and ${NOT_X}`)).toBe(0);
  });
});

describe("`can`", () => {
  const permission = async (gate: string) => {
    const loom = await loomOf({
      mask: "currentUser.role == hr",
      members: `operation close() ${gate} when note != "c" { note := "c" }`,
    });
    const [sys] = loom.systems;
    const answers: ExprIR[] = [];
    for (const h of claimAwareView(deployableView(sys!, sys!.deployables[0]!)).subdomains[0]!
      .contexts[0]!.queryHandlers)
      if (h.returnValue)
        walkExprDeep(h.returnValue, (e) => {
          if (e.kind === "paren" && e.can?.op === "close") answers.push(e.inner);
        });
    expect(answers).toHaveLength(1);
    return JSON.stringify(answers[0]);
  };

  it("asks for the claim as the operation's gate does", async () => {
    const asks = '"member":"email"';
    expect((await permission(`requires ${NOT_X}`)).split(asks)).toHaveLength(3);
    expect((await permission(`requires ${HAS} and ${NOT_X}`)).split(asks)).toHaveLength(3);
  });

  it("holds a mask as that gate does", async () => {
    expect(
      await refusals({
        members: `operation close() requires ${NOT_X} { note := "c" }`,
        context: query("return R { h: (can o.close()) ? o.hist : null }"),
      }),
    ).toEqual([]);
  });
});
