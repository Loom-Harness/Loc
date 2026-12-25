// One rule, one pointer: node's wire rung (the request schema's refine) and its
// domain floor (`DomainError`) name the same place for the same rule.  The booted
// half is the `vo-param-invariant` wire golden; this pins that the two rungs of
// one rule cannot drift, which no single request shows.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
language Domain { term Project { plural: Projects } }
system Shop {
  subdomain D {
    context Projects has handlers {
      aggregate Project has crud {
        title: string
        budget: int
        spent: int
        invariant withinBudget: spent <= budget * 2
        invariant evenBudget: budget % 2 == 0
        invariant titled: title.length > 0
        invariant funded: spent > 0 when budget > 0
      }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Projects, kind: state, use: pg }
  deployable d { platform: node contexts: [Projects] dataSources: [st] serves: A port: 3000 }
}
`;

describe("node: the wire rung and the domain floor point a rule at the same place", () => {
  it.each([
    ["withinBudget", ""],
    ["evenBudget", "/budget"],
    ["titled", "/title"],
    ["funded", "/spent"],
  ])("%s → %j", async (rule, pointer) => {
    const all = [...(await generateSystemFiles(SRC)).values()].join("\n");
    const key = `Projects.Project.rule.${rule}`;
    const wire = all
      .split(".refine(")
      .slice(1)
      .filter((r) => r.split("\n")[0]!.includes(`"${key}"`));
    expect(wire.length).toBeGreaterThan(0);
    for (const r of wire) {
      const path = /\{ path: \["(\w+)"\], message: /.exec(r)?.[1];
      expect(path ? `/${path}` : "").toBe(pointer);
    }
    const floor = [...all.matchAll(/"invariant", "([^"]+)", "([^"]*)"/g)].filter(
      (m) => m[1] === key,
    );
    expect(floor.length).toBeGreaterThan(0);
    for (const m of floor) expect(m[2]).toBe(pointer);
  });
});
