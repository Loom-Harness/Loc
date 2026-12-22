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
import { headerCalls } from "../../src/language/decl-header.js";
import { type Aggregate, isAggregate, type MacroCall } from "../../src/language/generated/ast.js";
import type { MacroFacts, OriginToken } from "../../src/macros/api/define.js";
import { _withOrigin } from "../../src/macros/api/factories.js";
import { resolveMacroArgs } from "../../src/macros/expander.js";
import { allMacros } from "../../src/macros/registry.js";
import { loadStdlibMacros } from "../../src/macros/stdlib/index.js";
import { expectReach } from "../_helpers/census-reach.js";
import { parseString } from "../_helpers/parse.js";

loadStdlibMacros();

/** Two hosts of one context, both carrying `has <macro>`, in a system whose
 *  facts every stdlib aggregate macro can expand under. */
const probe = (macro: string): string => `
system S {
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C {
      aggregate Org is optimisticallyConcurrent { name: string }
      aggregate Alpha is tenantOwned, softDeletable, optimisticallyConcurrent has ${macro} { title: string }
      aggregate Beta is tenantOwned, softDeletable, optimisticallyConcurrent has ${macro} { title: string }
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

/** Every name two expansions in `source`'s context both emit, and how many
 *  sibling names the expansions emitted in all. */
async function collisions(
  source: string,
  macro: string,
): Promise<{ collisions: string[]; emitted: number }> {
  const { model } = await parseString(source);
  const facts: MacroFacts = { tenancyRegistry: "Org" };
  const byName = new Map<string, string[]>();
  let emitted = 0;
  for (const host of AstUtils.streamAllContents(model).filter(isAggregate)) {
    for (const call of headerCalls(host.header)) {
      if (call.name !== macro) continue;
      const names = new Set(siblingNames(host, call, facts));
      emitted += names.size;
      for (const name of names) {
        byName.set(name, [...(byName.get(name) ?? []), host.name]);
      }
    }
  }
  return {
    collisions: [...byName].filter(([, hosts]) => hosts.length > 1).map(([n, h]) => `${n} (${h})`),
    emitted,
  };
}

describe("sibling-name census — no two expansions in one context emit the same name", () => {
  const aggregateMacros = allMacros().filter((m) => m.target === "aggregate");

  it("probes a non-trivial set, including a sibling-emitting macro", async () => {
    expectReach("aggregate macros", aggregateMacros.length, 3);
    expect(aggregateMacros.map((m) => m.name)).toContain("sharing");
    // Both `sharing` expansions reach the recorder: six siblings each (the
    // share aggregate, two events, two policy functions, the rules).
    const { emitted } = await collisions(probe("sharing"), "sharing");
    expectReach("siblings two `sharing` expansions emit", emitted, 12);
  });

  for (const macro of aggregateMacros) {
    it(`\`with ${macro.name}\` on two aggregates of one context`, async () => {
      expect((await collisions(probe(macro.name), macro.name)).collisions).toEqual([]);
    });
  }
});
