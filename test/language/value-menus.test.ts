// Closed value menus: the value after `kind:`, `framework:` and the like is an
// ordinary word the validator checks against one table, so it is not a keyword.

import { describe, expect, it } from "vitest";
import { isGrammarKeyword } from "../../src/language/soft-keywords.js";
import { VALUE_MENUS } from "../../src/language/validators/value-menus.js";
import { parseString } from "../_helpers/index.js";

const system = (clauses: { resource?: string; deployable?: string; channel?: string }) => `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
    event Placed { at: datetime }
    ${clauses.channel ? `channel Feed { carries: Placed, ${clauses.channel} }` : ""}
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg ${clauses.resource ? `, ${clauses.resource}` : ""} }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none ${clauses.deployable ?? ""} }
}`;

async function codes(src: string): Promise<string[]> {
  const { doc } = await parseString(src);
  return (doc.diagnostics ?? [])
    .filter((d) => d.severity === 1)
    .map((d) => `${(d.data as { code?: string })?.code ?? d.code}: ${d.message}`);
}

describe("closed value menus", () => {
  it("an unknown value names the closest match and the known values", async () => {
    const [only, ...rest] = await codes(system({ resource: "isolationLevel: serialisable" }));
    expect(rest).toEqual([]);
    expect(only).toContain("loom.value-unknown");
    expect(only).toContain("'serialisable' is not a known `isolationLevel` value");
    expect(only).toContain("Did you mean 'serializable'?");
    expect(only).toContain("readUncommitted, readCommitted, repeatableRead, serializable");
  });

  it("every value of a menu is accepted where it is written", async () => {
    for (const level of VALUE_MENUS.Resource!.isolationLevel!.values) {
      expect(await codes(system({ resource: `isolationLevel: ${level}` })), level).toEqual([]);
    }
  });

  it("a word that only a menu knows is not a keyword", () => {
    for (const w of [
      "serializable",
      "relational",
      "embedded",
      "broadcast",
      "ephemeral",
      "cookie",
      "denyByDefault",
      "react",
      "cache",
      "required",
      "sharedTable",
    ]) {
      expect(isGrammarKeyword(w), w).toBe(false);
    }
  });

  it("the removed resource kinds keep their own message", async () => {
    const src = system({}).replace("kind: state", "kind: replica");
    expect((await codes(src)).join("\n")).toContain("loom.removed-resource-kind");
  });

  it("an unknown value does not crash or cascade into the checks that dispatch on it", async () => {
    const found = await codes(system({ channel: "delivery: broadcats, retention: wrok" }));
    expect(found.every((f) => f.startsWith("loom.value-unknown"))).toBe(true);
    expect(found).toHaveLength(2);
  });
});
