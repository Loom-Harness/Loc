// The census catch-rate harvester's pure half.
//
// `scripts/census-audit/ci-catches.mjs` reads failed `test.yml` job logs and
// decides, per gate-layer test file, whether the branch answered the failure
// with a code change or a test-only change.  The network half runs only in
// flake-budget.yml; the judgements it makes are pinned here.  The log lines are
// real vitest output, ANSI colour included, as GitHub serves it.

import { describe, expect, it } from "vitest";
import {
  failedFiles,
  GATE_FILE,
  isCode,
  isSyncMerge,
  markdown,
} from "../../scripts/census-audit/ci-catches.mjs";

const LOG = [
  "2026-12-10T19:46:07.4167194Z \u001b[31m     \u001b[31m×\u001b[31m no generated module binds a name twice\u001b[39m",
  "2026-12-10T19:49:15.9293175Z \u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m \u001b[30m\u001b[42m unit \u001b[49m\u001b[39m test/generator/typescript/reserved-names-alias.test.ts\u001b[2m > \u001b[22ma domain type",
  "2026-12-10T19:49:16.0000000Z \u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m \u001b[30m\u001b[42m corpus \u001b[49m\u001b[39m test/system/name-slot-census.test.ts\u001b[2m > \u001b[22mevery slot",
  "2026-12-10T19:49:17.0000000Z  FAIL  test/system/name-slot-census.test.ts > a second case of the same file",
  "2026-12-10T19:49:18.0000000Z  ✓ test/system/string-tier-ratchet.test.ts (3 tests)",
].join("\n");

describe("ci-catches", () => {
  it("reads each failed test file once, through ANSI colour and the project badge", () => {
    expect([...failedFiles(LOG)]).toEqual([
      "test/generator/typescript/reserved-names-alias.test.ts",
      "test/system/name-slot-census.test.ts",
    ]);
  });

  it("counts censuses, ratchets and registers as the gate layer, and nothing else", () => {
    for (const f of [
      "test/system/name-slot-census.test.ts",
      "test/system/string-tier-ratchet.test.ts",
      "test/system/live-fences.test.ts",
      "test/system/typing-differential.test.ts",
      "test/platform/allowlist-ratchet.test.ts",
    ])
      expect(GATE_FILE.test(f), f).toBe(true);
    for (const f of [
      "test/generator/typescript/reserved-names-alias.test.ts",
      "test/system/census-reach.ts",
    ])
      expect(GATE_FILE.test(f), f).toBe(false);
  });

  it("calls a follow-up a code change only when it touches non-test source", () => {
    expect(isCode("src/generator/node/index.ts")).toBe(true);
    expect(isCode("designs/shadcn/v1/pack.json")).toBe(true);
    expect(isCode("test/system/name-slot-census.rows-a.ts")).toBe(false);
    expect(isCode("docs/testing.md")).toBe(false);
  });

  it("skips a merge of main, which moves the branch without answering the failure", () => {
    const merge = (message: string) => ({ parents: [{}, {}], commit: { message } });
    expect(isSyncMerge(merge("Merge remote-tracking branch 'origin/main' into claude/x"))).toBe(
      true,
    );
    expect(isSyncMerge(merge("Merge branch 'main' into claude/x"))).toBe(true);
    expect(isSyncMerge(merge("Merge branch 'claude/y' into claude/x"))).toBe(false);
    expect(isSyncMerge({ parents: [{}], commit: { message: "Merge branch 'main' notes" } })).toBe(
      false,
    );
  });

  it("tallies per census across runs", () => {
    const row = (census: string[], verdict: string, pr: number) => ({ census, verdict, pr });
    const md = markdown({
      since: "2026-12-07",
      scannedThrough: "2026-12-10T12:00:00Z",
      runs: 3,
      jobs: 4,
      logsMissing: 0,
      rows: [
        row(["test/system/a-census.test.ts"], "code", 1),
        row(["test/system/a-census.test.ts", "test/system/b-ratchet.test.ts"], "gate", 2),
        row(["test/system/a-census.test.ts"], "pending", 2),
      ],
    });
    expect(md).toContain("| `system/a-census.test.ts` | 3 | 2 | 1 | 1 | 1 |");
    expect(md).toContain("| `system/b-ratchet.test.ts` | 1 | 1 | 0 | 1 | 0 |");
  });
});
