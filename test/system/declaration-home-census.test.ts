// Declaration-home census: nobody searches the contexts of a system for a
// declaration by its bare name.
//
// Two contexts may declare one name.  A reference carries the context it names
// (`FromContext`), and `src/ir/plan/declaration-home.ts` turns the reference and
// the context it is written in into the declaration.  A search such as
// `contexts.find((c) => c.aggregates.some((a) => a.name === target))` answers
// with whichever namesake is declared first.
//
// The files below still search; the count of each only shrinks.  A frozen
// emitter's searches are left out: it takes no new rendering.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

const ROOT = path.resolve(__dirname, "../..");
const FACT = "src/ir/plan/declaration-home.ts";
const FROZEN = /^src\/generator\/(dotnet|java|python|elixir|vue|svelte|angular|feliz|flutter)\//;

/** `(c) => c.<declarations> … .name ===`, inside a search over contexts. */
const SEARCH =
  /\.(?:find|some|filter|flatMap)\(\s*\(?(\w+)(?::[^)=]*)?\)?\s*=>\s*\1\.(?:aggregates|events|enums|valueObjects|payloads|projections|workflows)\b[^;{}]{0,120}?\.name\s*===/g;

const KNOWN: Readonly<Record<string, number>> = {
  "src/generator/_walker/walker-model-enriched.ts": 1,
  "src/ir/enrich/enrichments.ts": 1,
  "src/ir/plan/delivery.ts": 4,
  "src/ir/plan/entry-surface.ts": 1,
  "src/ir/plan/mask-stores.ts": 1,
  "src/ir/plan/projection-fill.ts": 1,
  "src/ir/plan/route-scope.ts": 1,
  "src/ir/plan/unique-conflict.ts": 1,
  "src/ir/plan/version-conflict.ts": 1,
  "src/ir/util/foreign-event-types.ts": 1,
  "src/ir/validate/checks/e2e-call-checks.ts": 2,
  "src/ir/validate/checks/exists-checks.ts": 1,
  "src/ir/validate/checks/hosted-shared-record-checks.ts": 1,
  "src/ir/validate/checks/projection-checks.ts": 1,
  "src/ir/validate/checks/row-ruled-event-checks.ts": 1,
  "src/ir/validate/checks/several-tenancies-checks.ts": 1,
  "src/ir/validate/checks/tenancy-checks.ts": 1,
  "src/ir/validate/checks/ui-backend-binding-checks.ts": 2,
  "src/platform/hono/shared/adapters/drizzle-persistence.ts": 1,
  "src/platform/hono/shared/adapters/layered-style.ts": 1,
  "src/platform/hono/shared/adapters/mikroorm-persistence.ts": 1,
  "src/platform/hono/shared/context-barrels.ts": 1,
  "src/platform/hono/shared/emit.ts": 5,
  "src/platform/hono/shared/handler-reads.ts": 1,
  "src/platform/hono/shared/json-revive.ts": 3,
  "src/platform/hono/shared/workflow/outbox.ts": 2,
  "src/platform/hono/shared/workflow/shared.ts": 1,
};

/** The file's text with line and block comments blanked. */
function code(rel: string): string {
  return fs
    .readFileSync(path.join(ROOT, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const searches = (text: string): number => [...text.matchAll(SEARCH)].length;

describe("declaration-home census", () => {
  const files = liveSourceFiles("src").filter((f) => f !== FACT && !FROZEN.test(f));

  it("recognises a search by name, and not a lookup in one context", () => {
    expectReach("source files", files.length, 900);
    expect(searches("contexts.find((c) => c.aggregates.some((a) => a.name === n))")).toBe(1);
    expect(searches("contexts.flatMap((c) => c.events).find((e) => e.name === n)")).toBe(1);
    expect(searches("home.aggregates.find((a) => a.name === n)")).toBe(0);
  });

  it("no file searches the contexts for a declaration by name beyond the known count", () => {
    const found = Object.fromEntries(
      files.flatMap((f) => {
        const n = searches(code(f));
        return n > 0 ? [[f, n]] : [];
      }),
    );
    expect(
      found,
      "Look the declaration up from its reference (`src/ir/plan/declaration-home.ts`); " +
        "a count that shrank is lowered here.",
    ).toEqual(KNOWN);
  });
});
