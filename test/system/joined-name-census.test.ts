// A name joined with a dot is never taken apart to learn its parts.
//
// While a model is judged, two events of one name are `Billing.Placed` and
// `Sales.Placed` (`withUniqueNames`), and so are they in the code of a deployable
// that holds both.  `<owner>.<field>` split at a dot is then another owner and
// another field: a lookup finds nothing, and a rule that asks about "every one of
// them" is satisfied by none.  So an owner and a field travel as two values
// (`HiddenMember`, `FieldRef`), and the lookup of an unknown event throws.

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { BoundedContextIR } from "../../src/ir/types/loom-ir.js";
import { eventsNamed } from "../../src/ir/util/events-named.js";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** The layers that see such a name, on the targets that render one. */
const DIRS = ["src/ir", "src/system", "src/platform/hono", "src/generator/typescript"];

const SPLIT = /\.split\(\s*(["'`])\.\1|\b(?:lastI|i)ndexOf\(\s*(["'`])\.\2|\.split\(\/\\\./g;

/** What each file splits, and why no event name can be in it. */
const ALLOWED: Record<string, { n: number; why: string }> = {
  "src/ir/util/view-names.ts": {
    n: 1,
    why: "the one place that says what an event is declared as",
  },
  // An event's name reaches the second split only where no scope knows it, and then a match
  // can only hide more.
  "src/ir/enrich/mask-flow.ts": {
    n: 2,
    why: "`<resource>.<operation>`, a call outside the model; `<Context>.<Name>` of an owner",
  },
  "src/ir/lower/lower-types.ts": { n: 1, why: "a macro's reference, as it is written" },
  "src/ir/plan/called-operations.ts": { n: 1, why: "`<part>.<operation>` of one aggregate" },
  "src/ir/plan/long-surface.ts": { n: 1, why: "a place in a message, by its last segment" },
  "src/ir/plan/page-calls.ts": { n: 1, why: "`can <api>.<operation>`, as a page spells it" },
  "src/ir/plan/probe-requirements.ts": { n: 1, why: "an entitled name, as its author spelled it" },
  "src/ir/util/projection-column.ts": { n: 1, why: "a path of members, for an advice" },
  "src/ir/util/wire-policy.ts": { n: 1, why: "a text key, whose dots are its own" },
  "src/ir/validate/checks/shared-name-checks.ts": { n: 1, why: "`keyOf` of an id's declared name" },
  "src/ir/validate/checks/system-compose-channel-checks.ts": {
    n: 2,
    why: "an event key, whose context comes first whichever name the event has",
  },
  "src/ir/validate/checks/target-capability-checks.ts": { n: 1, why: "a channel's reference" },
  "src/ir/validate/checks/ui-unresolved-ref-checks.ts": { n: 1, why: "`can <api>.<operation>`" },
  "src/system/i18n-catalog.ts": { n: 2, why: "a text key; no event has a text" },
  "src/system/migrations-builder.ts": { n: 2, why: "an aggregate's field, and an SQL name" },
  "src/platform/hono/shared/auth-emit.ts": { n: 1, why: "generated code: a claim's path" },
  "src/platform/hono/shared/emit.ts": { n: 1, why: "generated code: a decimal's digits" },
  "src/platform/hono/shared/hatch-wrapper.ts": { n: 2, why: "`<Context>.<handler>`" },
  "src/platform/hono/shared/skeleton-shell/index.ts": { n: 1, why: "generated code: a path" },
  "src/generator/typescript/prov-names.ts": { n: 1, why: "a TypeScript expression" },
  "src/generator/typescript/read-record.ts": { n: 2, why: "a path of a row's members" },
  "src/generator/typescript/repository-eventsourced-builder.ts": {
    n: 1,
    why: "generated code: the declared name of a raised event, as a stream stores it",
  },
};

const code = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

const files = DIRS.flatMap((dir) =>
  readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts"))
    .map((f) => `${dir}/${f.split(path.sep).join("/")}`),
);

const splits = (text: string): number => [...code(text).matchAll(SPLIT)].length;

describe("a name joined with a dot", () => {
  it("is split only where no event can be in it", () => {
    expectReach("source files", files.length, 700);
    const found = Object.fromEntries(
      files.flatMap((f) => {
        const n = splits(readFileSync(path.join(ROOT, f), "utf8"));
        return n > 0 ? [[f, n]] : [];
      }),
    );
    expect(
      found,
      "pass the owner and the member as two values (`HiddenMember`, `FieldRef`)",
    ).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([f, { n }]) => [f, n])));
  });

  it("is found however it is split", () => {
    for (const line of [
      'const [owner, field] = key.split(".");',
      "const at = key.indexOf('.');",
      'key.slice(key.lastIndexOf(".") + 1)',
      "key.split(/\\./)",
    ])
      expect(splits(line), line).toBe(1);
    expect(splits('// key.split(".")')).toBe(0);
  });
});

describe("an event no context reaches", () => {
  it("is no event without hidden fields: it throws", () => {
    const ctx = { name: "Sales", events: [{ name: "Sales.Placed", fields: [] }] };
    const named = (name: string) => eventsNamed(ctx as unknown as BoundedContextIR, name);
    expect(named("Sales.Placed")).toHaveLength(1);
    expect(() => named("Placed")).toThrow("reaches no event 'Placed'");
  });
});
