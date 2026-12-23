// `rowScopeParts` splits the tenancy term of the law into the conjunct
// `ignoring tenantOwned` drops (floor) and the one it keeps (reach).  The
// split is sound only if `floor ∧ reach` is the composed term exactly, so this
// checks it by truth table over every combination of reach arms, levels,
// shares and cross-tenant rules, for the caller and the system principal.

import { describe, expect, it } from "vitest";
import {
  composeRowScope,
  type ReachArm,
  type RowScope,
  rowScopeParts,
} from "../../../src/ir/plan/row-scope.js";
import type { ExprIR } from "../../../src/ir/types/loom-ir.js";

const atom = (name: string): ExprIR => ({ kind: "ref", name }) as unknown as ExprIR;

function evaluate(e: ExprIR, env: Record<string, boolean>): boolean {
  switch (e.kind) {
    case "paren":
      return evaluate(e.inner, env);
    case "literal":
      return e.value === "true";
    case "unary":
      return !evaluate(e.operand, env);
    case "binary":
      return e.op === "&&"
        ? evaluate(e.left, env) && evaluate(e.right, env)
        : evaluate(e.left, env) || evaluate(e.right, env);
    case "ref":
      return env[e.name]!;
    default:
      throw new Error(`unexpected ${e.kind}`);
  }
}

const ATOMS = ["F", "O", "W1", "W2", "S1", "S2", "A1"];

const REACHES: Record<string, ReachArm[]> = {
  everyone: [{ level: "local", when: [], fallback: true }],
  ownForAll: [{ level: "own", when: [], fallback: false }],
  oneWhen: [
    { level: "local", when: [atom("W1")], fallback: false },
    {
      level: "local",
      when: [{ kind: "unary", op: "!", operand: atom("W1") } as ExprIR],
      fallback: true,
    },
  ],
  ownWhen: [
    { level: "own", when: [atom("W1")], fallback: false },
    { level: "local", when: [atom("W2")], fallback: false },
  ],
};

function scopes(): { name: string; scope: RowScope }[] {
  const out: { name: string; scope: RowScope }[] = [];
  for (const [r, reachArms] of Object.entries(REACHES)) {
    for (const own of [false, true]) {
      for (const shares of [[], ["S1"], ["S1", "S2"]]) {
        for (const across of [[], ["A1"]]) {
          out.push({
            name: `${r} own=${own} shares=${shares} across=${across}`,
            scope: {
              target: "X",
              access: "read",
              base: [],
              floor: atom("F"),
              // A cross-tenant rule is a reach arm that carries no floor.
              reachArms: [
                ...reachArms,
                ...across.map(
                  (a): ReachArm => ({ level: "crossTenant", when: [atom(a)], fallback: false }),
                ),
              ],
              ...(own ? { ownCreator: atom("O") } : {}),
              shares: shares.map(atom),
              deny: false,
            },
          });
        }
      }
    }
  }
  return out;
}

describe("rowScopeParts: floor ∧ reach is the composed tenancy term", () => {
  for (const principal of ["caller", "system"] as const) {
    for (const { name, scope } of scopes()) {
      it(`${principal}: ${name}`, () => {
        const whole = composeRowScope(scope, { principal })!;
        const parts = rowScopeParts(scope, { principal })!;
        if (principal === "system") expect(parts.reach).toBeUndefined();
        for (let bits = 0; bits < 1 << ATOMS.length; bits++) {
          const env = Object.fromEntries(ATOMS.map((a, i) => [a, ((bits >> i) & 1) === 1]));
          const split = evaluate(parts.floor, env) && (!parts.reach || evaluate(parts.reach, env));
          expect(split, JSON.stringify(env)).toBe(evaluate(whole, env));
        }
      });
    }
  }

  it("is undefined outside tenancy", () => {
    const { floor: _f, ...rest } = scopes()[0]!.scope;
    expect(rowScopeParts(rest as RowScope)).toBeUndefined();
  });
});
