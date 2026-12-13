// Gate for the system-table plan fact (`src/ir/plan/system-tables.ts`) and
// D-NO-TOOL-NAME (docs/decisions).
//
// Where a deployable keeps its runtime tables (outbox, inbox, timer claim,
// timer watermark, migration ledger, seed marker, workflow runs, idempotency
// keys) is one decision, `systemTablesOf(deployable)`: a live target keeps
// them in the deployable's own schema, a frozen one under the unqualified
// `RUNTIME_TABLES` spellings.  The migration builder, the migration chains,
// the shared SQL builders and every emitter read the answer from there.  Two
// ways to bypass it, each refused here:
//
//   - a table name spelled out in `src/` outside the modules that state the
//     names (`SOURCES`): the next rename misses it, and two deployables
//     sharing one database disagree on the table;
//   - a read of `RUNTIME_TABLES` outside the fact, the frozen reset list and
//     a frozen emitter: a live emitter reading it names the frozen spelling,
//     not its deployable's table.
//
// A line that is a TypeScript comment is prose about the table, not a
// spelling of it, and is skipped.  `NOT_A_TABLE` lists the generated
// identifiers that share a table's spelling but name something else.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { FROZEN_SOURCES } from "../../scripts/frozen-emitters.mjs";
import { systemTablesOf } from "../../src/ir/plan/system-tables.js";
import { RUNTIME_TABLES } from "../../src/util/runtime-tables.js";
import { expectReach } from "../_helpers/census-reach.js";
import { REPO_ROOT } from "../_helpers/ddd-corpus.js";

/** The modules that state the names: the frozen spellings, the plan fact,
 *  and the reset's list of every backend's ledger. */
const SOURCES = [
  "src/util/runtime-tables.ts",
  "src/ir/plan/system-tables.ts",
  "src/util/test-reset.ts",
] as const;

/** The modules that may read `RUNTIME_TABLES`, besides a frozen emitter. */
const RUNTIME_TABLES_READERS = ["src/ir/plan/system-tables.ts", "src/util/test-reset.ts"];

/** A frozen platform's source roots (`scripts/frozen-emitters.mjs`). */
const FROZEN_ROOTS: readonly string[] = Object.values(FROZEN_SOURCES.platform).flat();

function isFrozen(file: string): boolean {
  return FROZEN_ROOTS.some((r) => file === r || file.startsWith(`${r}/`));
}

/** Generated identifiers spelled like a runtime table that are not one. */
const NOT_A_TABLE: readonly { file: string; text: string; why: string }[] = [
  {
    file: "src/generator/dotnet/workflow-emit.ts",
    text: "_inbox",
    why: "the C# field holding the injected IConsumerInbox (`_inbox = inbox`, `_inbox.ApplyOnceAsync`)",
  },
];

/** Every system table name any target uses: the frozen spellings and a live
 *  target's own (`__outbox`, its ledger). */
const LIVE = systemTablesOf({ name: "census", platform: "node" });
const NAMES = [...new Set([...Object.values(RUNTIME_TABLES), ...Object.values(LIVE.name)])].map(
  (n) => n.replace(/^_+/, ""),
);
const SPELLED = new RegExp(
  // The reserved spellings (`_outbox`, `__outbox`), and the tool-named ones
  // they replaced (`__loom_outbox`, `loom_timer_runs`, `__drizzle_migrations`).
  `(?<![A-Za-z0-9_$])(?:__loom_|loom_(?=timer_runs)|__drizzle_(?=migrations)|__?)(?:${NAMES.join("|")})(?![A-Za-z0-9_])`,
  "g",
);
const READS_RUNTIME_TABLES = /\bRUNTIME_TABLES\b/;

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...tsFiles(p));
    else if (e.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

function isCommentLine(line: string): boolean {
  return /^\s*(\/\/|\*|\/\*)/.test(line);
}

/** `file:line  text` for every spelled-out runtime table name in `src/`. */
function spelledOutSites(files: readonly string[]): string[] {
  const out: string[] = [];
  for (const abs of files) {
    const file = relative(REPO_ROOT, abs).replaceAll("\\", "/");
    if ((SOURCES as readonly string[]).includes(file) || file.startsWith("src/language/generated/"))
      continue;
    const lines = readFileSync(abs, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (isCommentLine(line)) return;
      for (const m of line.matchAll(SPELLED)) {
        const waived = NOT_A_TABLE.some((w) => w.file === file && w.text === m[0]);
        if (!waived) out.push(`${file}:${i + 1}  ${m[0]}  ${line.trim().slice(0, 120)}`);
      }
    });
  }
  return out;
}

/** `file:line  text` for every read of `RUNTIME_TABLES` by a live module. */
function liveReaders(files: readonly string[]): string[] {
  const out: string[] = [];
  for (const abs of files) {
    const file = relative(REPO_ROOT, abs).replaceAll("\\", "/");
    if (file === SOURCES[0] || RUNTIME_TABLES_READERS.includes(file) || isFrozen(file)) continue;
    readFileSync(abs, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (!isCommentLine(line) && READS_RUNTIME_TABLES.test(line)) {
          out.push(`${file}:${i + 1}  ${line.trim().slice(0, 120)}`);
        }
      });
  }
  return out;
}

describe("system table names are decided once", () => {
  const files = tsFiles(join(REPO_ROOT, "src"));

  it("no system table name is spelled out in src/ outside the modules that state them", () => {
    expect(
      spelledOutSites(files),
      "read the name from systemTablesOf(deployable) (src/ir/plan/system-tables.ts) instead of spelling it",
    ).toEqual([]);
  });

  it("no live module reads RUNTIME_TABLES (the frozen spellings)", () => {
    expect(
      liveReaders(files),
      "a live emitter names its deployable's tables through systemTablesOf(deployable)",
    ).toEqual([]);
  });

  it("each NOT_A_TABLE row still matches a line (a stale row fails)", () => {
    for (const w of NOT_A_TABLE) {
      const text = readFileSync(join(REPO_ROOT, w.file), "utf8");
      expect(text.includes(w.text), `${w.file}: ${w.text}`).toBe(true);
    }
  });

  it("the scan reaches the emitters (denominator)", () => {
    expectReach("src/ TypeScript files scanned", files.length, 500);
  });
});
