// Census: no two expansions in one context emit the same name.
//
// A macro writes into the host that carries its `with`, or emits siblings next
// to it (`ExpandContext.sibling`).  Siblings splice override-by-name, so two
// expansions that emitted the same declaration would silently keep the first
// and drop the second, and which one survived would depend on expansion order.
// Every sibling is therefore named per host.  This census runs every
// registered aggregate macro on two hosts of one context and refuses any name
// both expansions emit — so a new sibling-emitting macro is checked the moment
// it is registered, and a shared declaration (like `ShareGranteeKind`) has to
// live in the stdlib (`src/language/builtin-libraries.ts`) instead.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { type Aggregate, isAggregate, type MacroCall } from "../../src/language/generated/ast.js";
import type { MacroFacts, OriginToken } from "../../src/macros/api/define.js";
import { _withOrigin } from "../../src/macros/api/factories.js";
import { resolveMacroArgs } from "../../src/macros/expander.js";
import { allMacros } from "../../src/macros/registry.js";
import { loadStdlibMacros } from "../../src/macros/stdlib/index.js";
import { parseString } from "../_helpers/parse.js";

loadStdlibMacros();

/** Two hosts of one context, both carrying `with <macro>`, in a system whose
 *  facts every stdlib aggregate macro can expand under. */
const probe = (macro: string): string => `
system S {
  user { id: string  tenantId: string  role: string }
  tenancy by user.tenantId of Org
  subdomain M {
    context C {
      aggregate Org { name: string  implements tenantRegistry }
      aggregate Alpha with tenantOwned, softDeletable, ${macro} { title: string }
      aggregate Beta with tenantOwned, softDeletable, ${macro} { title: string }
    }
  }
}`;

/** The names of the siblings `call` on `host` emits. */
function siblingNames(host: Aggregate, call: MacroCall, facts: MacroFacts): string[] {
  const macro = allMacros().find((m) => m.name === call.name)!;
  const model = AstUtils.findRootNode(host) as never;
  const args = resolveMacroArgs(macro, call, model) ?? {};
  const origin: OriginToken = { _kind: "macro-origin", macroName: call.name, callNode: call };
  const names: string[] = [];
  _withOrigin(origin, () =>
    macro.expand({
      target: host as never,
      args: args as never,
      origin,
      invokeMacro: () => [],
      sibling: (node) => {
        const name = (node as { name?: unknown }).name;
        if (typeof name === "string") names.push(name);
        return node;
      },
      facts,
    }),
  );
  return names;
}

/** Every name two expansions in `source`'s context both emit. */
async function collisions(source: string, macro: string): Promise<string[]> {
  const { model } = await parseString(source);
  const facts: MacroFacts = { tenancyRegistry: "Org" };
  const byName = new Map<string, string[]>();
  for (const host of AstUtils.streamAllContents(model).filter(isAggregate)) {
    for (const call of host.withClause?.calls ?? []) {
      if (call.name !== macro) continue;
      for (const name of new Set(siblingNames(host, call, facts))) {
        byName.set(name, [...(byName.get(name) ?? []), host.name]);
      }
    }
  }
  return [...byName].filter(([, hosts]) => hosts.length > 1).map(([n, h]) => `${n} (${h})`);
}

describe("sibling-name census — no two expansions in one context emit the same name", () => {
  const aggregateMacros = allMacros().filter((m) => m.target === "aggregate");

  it("probes a non-trivial set, including a sibling-emitting macro", () => {
    expect(aggregateMacros.map((m) => m.name)).toContain("shareable");
  });

  for (const macro of aggregateMacros) {
    it(`\`with ${macro.name}\` on two aggregates of one context`, async () => {
      expect(await collisions(probe(macro.name), macro.name)).toEqual([]);
    });
  }
});
