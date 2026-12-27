// Gate for D-HEADER-MODIFIER-PLACEMENT (docs/decisions): a header setting is written
// `key: value`, in any order, and the codemod turns every older form into it.

import { EmptyFileSystem } from "langium";
import { describe, expect, it } from "vitest";
import { rewrite } from "../../../scripts/codemod-header-settings.mjs";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { allContexts } from "../../../src/ir/types/loom-ir.js";
import { createDddServices } from "../../../src/language/ddd-module.js";
import { parseString } from "../../_helpers/index.js";
import { parseHelper } from "../../_helpers/versioned.js";

const inContext = (body: string) =>
  `context C has handlers {
    aggregate A { n: int }  event Made { a: A id }  command Go { id: A id }
    ${body}
  }`;
const HANDLER_BODY = "{ let a = A.get(cmd.id) }";

const FORMS: readonly (readonly [older: string, now: string])[] = [
  ["workflow W transactional(serializable) { }", "workflow W transactional: serializable { }"],
  ["workflow W transactional { }", "workflow W transactional: default { }"],
  [
    "workflow W persistedAs: eventLog transactional requires true { }",
    "workflow W persistedAs: eventLog transactional: default requires true { }",
  ],
  [
    `commandHandler Go(cmd: Go): int isolation(serializable) requires true ${HANDLER_BODY}`,
    `commandHandler Go(cmd: Go): int isolationLevel: serializable requires true ${HANDLER_BODY}`,
  ],
  [
    "projection P keyed by a requires true { a: A id  on(e: Made) { } }",
    "projection P key: a requires true { a: A id  on(e: Made) { } }",
  ],
];

const TRACE_FORMS: readonly (readonly [older: string, now: string])[] = [
  ["testCase T verifies R { covers [ C.A ] }", "testCase T verifies R { covers: [ C.A ] }"],
  ["solution S for R { entitles [C.A, C] }", "solution S for R { entitles: [C.A, C] }"],
];

describe("header settings", () => {
  it.each([
    ...FORMS.map(([older, now]) => [older, now, inContext] as const),
    ...TRACE_FORMS.map(
      ([older, now]) => [older, now, (s: string) => `requirement R { }  ${s}`] as const,
    ),
  ])("%s", async (older, now, wrap) => {
    expect(rewrite(older)).toBe(now);
    expect(rewrite(now)).toBe(now);
    const parse = parseHelper(createDddServices(EmptyFileSystem).Ddd);
    const syntax = async (src: string) =>
      (await parse(wrap(src))).parseResult.parserErrors.map((e) => e.message);
    expect(await syntax(now)).toEqual([]);
    expect(await syntax(older)).not.toEqual([]);
  });

  it("stand in any order, and `default` names no level", async () => {
    const levels = async (header: string) => {
      const { model } = await parseString(inContext(`workflow W ${header} { }`), {
        validate: false,
      });
      const [wf] = allContexts(lowerModel(model)).flatMap((c) => c.workflows);
      return [wf?.eventSourced, wf?.transactional, wf?.isolation];
    };
    expect(await levels("transactional: serializable persistedAs: eventLog")).toEqual([
      true,
      true,
      "serializable",
    ]);
    expect(await levels("transactional: default")).toEqual([false, true, undefined]);
    expect(await levels("")).toEqual([false, false, undefined]);
  });

  it("the codemod leaves prose, calls and the resource's own setting alone", () => {
    for (const text of [
      "rows are keyed by a stable id",
      "await em.transactional(async (em) => work(em))",
      "a workflow is transactional by itself",
      "resource s { for: C, kind: state, use: pg, isolationLevel: serializable }",
      "expect(tc.covers[0]).toBe(tc.entitles[1])",
      "chapter 3 covers [the rest](03.md)",
      "| `workflow W transactional[(level)] { … }` |",
    ])
      expect(rewrite(text)).toBe(text);
  });
});
