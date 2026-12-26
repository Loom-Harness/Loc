// No tool name in generated output — the whole-corpus census (#5942).
//
// Generated projects carry no tool name (docs/decisions/D-NO-TOOL-NAME.md).
// This generates every tracked `.ddd` (a `__PLATFORM__` fixture on all five
// backends) plus the `ddd new --template crud` starter on every backend × every
// design pack, and extracts every tool-named NAME from the output
// (`test/_helpers/tool-name-scan.ts` says what a name is and what is out of
// scope).  The set is held against the shrink-only allowlist in
// `tool-name-census.allowlist.ts`:
//   - a name the output carries that no row covers fails — a NEW tool-named
//     identifier, which the rule forbids;
//   - a row no generated tree reaches fails as stale — a rename landed, and its
//     row goes in the same change.
// The fast tier carries the cheaper half (`tool-name-census-fast.test.ts`: a
// fixed sample, new names only); stale rows need the whole corpus, so they are
// judged only here.
//
// The same trees are held to the comment rule (`test/_helpers/comment-leak-scan.ts`):
// no comment of a Hono backend or a shadcn React app names something outside the
// generated project.  There is no allowlist for it.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { mapInWorkers } from "../_helpers/census-pool/pool.js";
import { expectReach } from "../_helpers/census-reach.js";
import { COMMENT_LEAK_MESSAGE, leakReport } from "../_helpers/comment-leak-scan.js";
import { REPO_ROOT, trackedDddFiles } from "../_helpers/ddd-corpus.js";
import type { Case, CaseNames } from "../_helpers/tool-name-case.js";
import {
  allowlistRowOf,
  rowLabel,
  starterSources,
  type ToolNameHit,
} from "../_helpers/tool-name-scan.js";
import { BACKENDS, PLATFORM_CLAUSE, platformSource } from "../fixtures/corpus/backends.js";
import { TOOL_NAME_ALLOWLIST } from "./tool-name-census.allowlist.js";

function cases(): Case[] {
  const out: Case[] = [];
  for (const ddd of trackedDddFiles()) {
    const text = readFileSync(resolve(REPO_ROOT, ddd), "utf8");
    if (!text.includes("__PLATFORM__")) {
      out.push({ label: ddd, source: text });
      continue;
    }
    for (const b of BACKENDS) {
      out.push({
        label: `${ddd} [${b}]`,
        source: text.replaceAll("__PLATFORM__", platformSource(PLATFORM_CLAUSE[b])),
      });
    }
  }
  out.push(...starterSources());
  return out;
}

describe("no tool name in generated output (whole corpus)", () => {
  it("every tool-named name is allowlisted, and every allowlist row is still reached", async () => {
    const names = new Map<string, ToolNameHit & { firstCase: string }>();
    let generated = 0;
    let backends = 0;
    let apps = 0;
    const leaks = new Map<string, string>();
    const all = cases();
    const results = await mapInWorkers<Case, CaseNames>(
      new URL("../_helpers/tool-name-case.ts", import.meta.url),
      "toolNamesOfCase",
      all,
    );
    for (const [i, hits] of results.entries()) {
      if (hits === null) continue;
      generated++;
      backends += hits.backends;
      apps += hits.apps;
      for (const l of hits.leaks)
        if (!leaks.has(l.line)) leaks.set(l.line, leakReport(l, all[i]!.label));
      for (const [name, hit] of hits.names) {
        const seen = names.get(name);
        names.set(name, {
          count: (seen?.count ?? 0) + hit.count,
          samples: seen?.samples ?? hit.samples,
          firstCase: seen?.firstCase ?? all[i]!.label,
        });
      }
    }
    // DENOMINATOR FLOOR — a census that stopped generating reads as a pass.
    expectReach("generated trees", generated, 1400);

    expectReach("generated Hono backends", backends, 300);
    expectReach("generated shadcn React apps", apps, 20);

    const unlisted = [...names]
      .filter(([name]) => !allowlistRowOf(name, TOOL_NAME_ALLOWLIST))
      .map(
        ([name, h]) => `  ${name}  (${h.count}×, first in ${h.firstCase})\n      ${h.samples[0]}`,
      );
    // Soft, so that one run reports every half.
    expect
      .soft(
        unlisted.join("\n"),
        "generated output carries a NEW tool-named identifier.  Generated code carries no\n" +
          "tool name (docs/decisions/D-NO-TOOL-NAME.md): give it a neutral name.  Only a name\n" +
          "whose siblings are all still tool-named may follow them — then add its row to\n" +
          "tool-name-census.allowlist.ts and list it on #5942.",
      )
      .toBe("");

    const reached = new Set(
      [...names.keys()].map((n) => allowlistRowOf(n, TOOL_NAME_ALLOWLIST)).filter(Boolean),
    );
    const stale = TOOL_NAME_ALLOWLIST.filter((r) => !reached.has(r)).map(rowLabel);
    expect
      .soft(
        stale,
        "these allowlist rows match nothing the corpus generates any more — the rename\n" +
          "landed; delete the rows in the same change (the list only shrinks).",
      )
      .toEqual([]);
    expect([...leaks.values()].join("\n"), COMMENT_LEAK_MESSAGE).toBe("");
  }, 1_800_000);
});
