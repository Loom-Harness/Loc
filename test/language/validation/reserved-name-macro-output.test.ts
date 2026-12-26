// A rule about which names a declaration may take covers macro output as well
// as written source: the author can `unfold` it into the file.

import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MacroDefinition } from "../../../src/macros/api/define.js";
import { aggregate, create, eventDecl, payload } from "../../../src/macros/api/factories.js";
import { _unregisterMacroForTests, registerMacro } from "../../../src/macros/registry.js";
import { loadStdlibMacros } from "../../../src/macros/stdlib/index.js";
import { parseString } from "../../_helpers/parse.js";

// The registry is process-global: boot the stdlib first so it stays at the head.
loadStdlibMacros();

/** This file's macros are in the registry only while the file runs. */
const MINE: MacroDefinition[] = [];
beforeAll(() => {
  for (const def of MINE) registerMacro(def);
});
afterAll(() => {
  for (const def of MINE) _unregisterMacroForTests(def.name);
});

function macro(name: string, target: "aggregate" | "context", emit: () => unknown): string {
  MINE.push({ name, target, apiVersion: 1, expand: () => [emit()] } as MacroDefinition);
  return name;
}

const VERB_CREATE = macro("loomTestVerbCreate", "aggregate", () => create([], [], { name: "get" }));
const BUILTIN_NAME = macro("loomTestBuiltinName", "context", () => aggregate("DeadLetter", []));
const STREAM_NAME = macro("loomTestStreamName", "context", () => eventDecl("LedgerEvent", []));
const STATS_NAME = macro("loomTestStatsName", "context", () => payload("QueueStats", []));

const context = (header: string, members: string): string => `
  system S {
    subdomain D { context C ${header} { ${members} } }
    storage mq { type: rabbitmq }
    resource jobs { for: C, kind: queue, use: mq }
  }
`;

const cases: [string, string, string][] = [
  [
    "a contract verb on a create",
    "loom.reserved-aggregate-verb",
    context("", `aggregate Order has ${VERB_CREATE} { n: int }`),
  ],
  ["a built-in type name", "loom.parse-error", context(`has ${BUILTIN_NAME}`, "")],
  [
    "an event-stream union name",
    "loom.event-stream-name-reserved",
    context(
      `has ${STREAM_NAME}`,
      `event Opened { n: int }
       aggregate Ledger persistedAs: eventLog { n: int
         create open() { emit Opened { n: 1 } }
         apply(e: Opened) { n := e.n } }`,
    ),
  ],
  [
    "the queue-stats record name",
    "loom.queue-stats-name-reserved",
    context(
      `has ${STATS_NAME}`,
      "query Depth { }  queryHandler Depth(q: Depth): int { let s = jobs.stats()  return 1 }",
    ),
  ],
];

describe("reserved names on macro output", () => {
  it.each(cases)("refuses %s", async (_what, code, source) => {
    const { diagnostics } = await parseString(source);
    const hit = diagnostics.filter((d) => d.code === code);
    expect(hit).toHaveLength(1);
    expect(hit[0]!.message).toContain("in code synthesised by 'loomTest");
  });

  it("no name rule tells authored from toolchain nodes by itself", () => {
    const dir = path.resolve("src/language/validators");
    const own = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".ts"))
      .filter((f) => {
        const src = fs.readFileSync(path.join(dir, f), "utf8");
        const namesRule = /code: "loom\.(parse-error|reserved-[\w-]+|[\w-]+-name-reserved)"/;
        return namesRule.test(src) && /\$cstNode\b|\boriginOf\(/.test(src);
      });
    expect(own).toEqual([]);
  });
});
