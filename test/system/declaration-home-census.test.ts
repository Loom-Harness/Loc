// Declaration-home census: nobody searches the contexts of a system for a
// declaration by its bare name.
//
// Two contexts may declare one name.  A reference carries the context it names
// (`FromContext`), and `src/ir/plan/declaration-home.ts` turns the reference and
// the context it is written in into the declaration.  A search such as
// `contexts.find((c) => c.aggregates.some((a) => a.name === target))` answers
// with whichever namesake is declared first.  So does a Map or Set over several
// contexts keyed by a bare name (`name-keyed-collections.ts`): an event is keyed by
// `eventKey` (`src/ir/util/event-key.ts`).
//
// The files below still search or key by name; the count of each only shrinks.  A
// frozen emitter's are left out: it takes no new rendering.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";
import { nameKeyedLines } from "../_helpers/name-keyed-collections.js";

const ROOT = path.resolve(__dirname, "../..");
const FACT = "src/ir/plan/declaration-home.ts";
const FROZEN = /^src\/generator\/(dotnet|java|python|elixir|vue|svelte|angular|feliz|flutter)\//;

/** `(c) => c.<declarations> … .name ===`, inside a search over contexts. */
const SEARCH =
  /\.(?:find|some|filter|flatMap)\(\s*\(?(\w+)(?::[^)=]*)?\)?\s*=>\s*\1\.(?:aggregates|events|enums|valueObjects|payloads|projections|workflows)\b[^;{}]{0,120}?\.name\s*===/g;

const KNOWN: Readonly<Record<string, number>> = {
  "src/generator/_walker/walker-model-enriched.ts": 2,
  "src/ir/enrich/enrichments.ts": 1,
  "src/ir/plan/delivery.ts": 4,
  "src/ir/plan/entry-surface.ts": 1,
  "src/ir/plan/mask-stores.ts": 1,
  "src/ir/plan/projection-fill.ts": 1,
  "src/ir/plan/route-scope.ts": 1,
  "src/ir/plan/unique-conflict.ts": 1,
  "src/ir/plan/version-conflict.ts": 1,
  // `hostedDeclarers`: a timer names its event by a bare name, and two answers are refused.
  "src/ir/util/event-key.ts": 1,
  "src/ir/util/foreign-event-types.ts": 1,
  "src/ir/validate/checks/e2e-call-checks.ts": 2,
  "src/ir/validate/checks/exists-checks.ts": 1,
  "src/ir/validate/checks/hosted-shared-record-checks.ts": 1,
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

const KEYED: Readonly<Record<string, number>> = {
  "src/generator/_frontend/component-prop-type.ts": 1,
  "src/generator/_walker/walker-model-enriched.ts": 4,
  "src/ir/contract/frontend-contract.ts": 5,
  "src/ir/enrich/default-deny-reads.ts": 2,
  "src/ir/enrich/exists-reads.ts": 1,
  "src/ir/enrich/hosting-facts.ts": 1,
  "src/ir/lower/walker-primitive-expander.ts": 3,
  "src/ir/plan/channel-plan.ts": 1,
  "src/ir/plan/code-layout.ts": 1,
  "src/ir/plan/long-widening.ts": 4,
  "src/ir/plan/ref-scope.ts": 1,
  "src/ir/util/foreign-event-types.ts": 4,
  "src/ir/util/projection-read.ts": 4,
  "src/ir/util/tenancy-view.ts": 1,
  "src/ir/util/workflow-form-params.ts": 2,
  "src/ir/validate/checks/api-checks.ts": 1,
  "src/ir/validate/checks/base-read-checks.ts": 1,
  "src/ir/validate/checks/can-write-scope-checks.ts": 1,
  "src/ir/validate/checks/create-call-checks.ts": 2,
  "src/ir/validate/checks/create-position-checks.ts": 1,
  "src/ir/validate/checks/exists-checks.ts": 1,
  "src/ir/validate/checks/index-suggestion-checks.ts": 1,
  "src/ir/validate/checks/migration-checks.ts": 1,
  "src/ir/validate/checks/observe-checks.ts": 1,
  "src/ir/validate/checks/react-id-reference-checks.ts": 2,
  "src/ir/validate/checks/reserved-field-name-checks.ts": 1,
  "src/ir/validate/checks/resource-capability-checks.ts": 1,
  "src/ir/validate/checks/store-checks.ts": 1,
  "src/ir/validate/checks/system-compose-channel-checks.ts": 2,
  "src/ir/validate/checks/target-capability-checks.ts": 1,
  "src/ir/validate/checks/ui-backend-binding-checks.ts": 2,
  "src/ir/validate/checks/ui-body-vocabulary-checks.ts": 2,
  "src/ir/validate/checks/ui-checks.ts": 7,
  "src/ir/validate/checks/ui-framework-checks.ts": 1,
  "src/ir/validate/checks/workflow-checks.ts": 1,
  "src/ir/verify/verify-lowered.ts": 1,
  "src/platform/hono/shared/context-barrels.ts": 1,
  "src/platform/hono/shared/emit.ts": 1,
  "src/platform/hono/shared/workflow-send-builder.ts": 1,
  "src/platform/hono/shared/workflow/outbox.ts": 1,
  // One context's view, or the names a frozen backend reads bare.
  "src/system/frozen-tenant-view.ts": 1,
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

  it.each([
    ["a list of pairs", "new Map(contexts.flatMap((c) => c.events).map((e) => [e.name, e]))", 1],
    [
      "names, filtered",
      "new Set(sys.contexts.flatMap((c) => c.events.filter(f).map((e) => e.name)))",
      1,
    ],
    ["a loop", "for (const c of contexts) for (const e of c.events) m.set(e.name, e);", 1],
    [
      "a carried name",
      "for (const c of cs) for (const ch of c.channels) for (const e of ch.carries) s.add(e);",
      1,
    ],
    [
      "a heard name",
      "for (const c of cs) for (const p of c.projections) for (const h of p.handlers) s.add(h.event);",
      1,
    ],
    [
      "a key",
      "for (const c of contexts) for (const e of c.events) m.set(eventKey(c.name, e.name), e);",
      0,
    ],
    ["one context's", "new Map(ctx.events.map((e) => [e.name, e]))", 0],
  ])("recognises a collection keyed by name: %s", (_, source, count) => {
    expect(nameKeyedLines(source)).toHaveLength(count);
  });

  it("no file keys a Map or Set over the contexts by a bare name beyond the known count", () => {
    const found = Object.fromEntries(
      files.flatMap((f) => {
        const n = nameKeyedLines(fs.readFileSync(path.join(ROOT, f), "utf8")).length;
        return n > 0 ? [[f, n]] : [];
      }),
    );
    expect(
      found,
      "Key the collection by the declaration's context and name (`src/ir/util/event-key.ts`); " +
        "a count that shrank is lowered here.",
    ).toEqual(KEYED);
  });
});
