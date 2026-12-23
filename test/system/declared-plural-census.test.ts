// No exposed name is inflected by rule: an aggregate is exposed under the
// plural its `language` dictionary declares, and otherwise under its name as
// written.  `plural()` is the one place that answers, so two things keep the
// rule: `plural()` itself inflects nothing, and no emitter appends an English
// suffix to a name on its own.
//
// The waived sites build identifiers only generated code sees (a private field,
// a context-module function), never a route, a wire key, a table or a type.

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { plural, repositoryName, setDeclaredPlurals } from "../../src/util/naming.js";
import { expectReach } from "../_helpers/census-reach.js";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");

/** `${…name}s` / `${agg…}s` — a template that pluralises a name by hand — and
 *  the rule's own two spellings. */
const HAND_PLURAL = [
  /\$\{[^}]*(?:[Nn]ame|[Aa]gg|snake\(|camel\(|pascal\()[^}]*\}s(?![A-Za-z])/g,
  /\+\s*["'](?:ies|es|s)["']/g,
  /\}(?:ies|es)`/g,
];

/** file → number of hand-pluralised names it is allowed.  Only shrinks. */
const INTERNAL_ONLY: Record<string, number> = {
  // Phoenix context functions, `list_<agg>s`: called only by generated modules.
  "generator/elixir/heex-query.ts": 2,
  "generator/elixir/liveview-emit.ts": 2,
  "generator/elixir/vanilla/api-emit.ts": 2,
  "generator/elixir/vanilla/context-emit.ts": 2,
  "generator/elixir/vanilla/eventsourced-emit.ts": 2,
  "generator/elixir/vanilla/explicit-handlers-emit.ts": 1,
  "generator/elixir/vanilla/integration-tests-emit.ts": 1,
  // A private repository field of one Java read class.
  "generator/java/emit/base-read.ts": 1,
  // Locating a table recorded before plurals were declared; names nothing.
  "util/naming.ts": 2,
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "generated" ? [] : sources(p);
    return e.name.endsWith(".ts") ? [p] : [];
  });
}

describe("declared plurals", () => {
  it("plural() inflects nothing the dictionary does not declare", () => {
    setDeclaredPlurals(new Map([["Person", "People"]]));
    expect(["Order", "Category", "Box", "Person"].map(plural)).toEqual([
      "Order",
      "Category",
      "Box",
      "People",
    ]);
    expect(repositoryName("Order")).toBe("OrderRepository");
    expect(repositoryName("Person")).toBe("People");
    setDeclaredPlurals(new Map());
  });

  it("no emitter pluralises a name by hand", () => {
    const found: Record<string, number> = {};
    const files = sources(src);
    expectReach("source files scanned", files.length, 500);
    for (const file of files) {
      const rel = path.relative(src, file).split(path.sep).join("/");
      if (rel.startsWith("diagnostics/")) continue;
      const code = readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .join("\n");
      const hits = HAND_PLURAL.reduce((n, re) => n + [...code.matchAll(re)].length, 0);
      if (hits > 0) found[rel] = hits;
    }
    expect(found).toEqual(INTERNAL_ONLY);
  });
});
