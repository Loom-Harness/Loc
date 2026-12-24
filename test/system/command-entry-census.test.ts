// Command census: on node, every entry that writes rows in a context whose
// observers read `command` runs in the command the plan names for it, and no
// generated code names a command the plan does not.
//
// `entryCommand` (`src/ir/plan/entry-surface.ts`) decides an entry's command;
// the node emitters only spell it (`src/platform/hono/shared/command-entry.ts`):
// a route's `command("<name>")` middleware, the dispatcher's
// `runCommand("<name>", …)` around a reactor or event-started workflow.  An
// entry a target forgot would run its writes outside any command, so its
// observers would read `isPublic` false and a fresh id per row — which no
// booted fixture sees unless it happens to call that entry.  This census reads
// the node tree of every corpus template, both ways:
//
//   missing  a command the plan names for a write entry, absent from the tree;
//   stray    a command the tree names that no entry of the plan does.
//
// String census over generated output: what it guards is wiring a booted
// fixture reaches only for the entries it calls.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { entryCommand, entrySurface } from "../../src/ir/plan/entry-surface.js";
import { contextReadsCommand } from "../../src/ir/plan/observers.js";
import { serviceSlug } from "../../src/util/service-slug.js";
import { expectReach } from "../_helpers/census-reach.js";
import { REPO_ROOT, trackedDddFiles } from "../_helpers/ddd-corpus.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { deployableFiles } from "../_helpers/mounted-entries.js";
import { systemsOf } from "../_helpers/system-view.js";

const NAMED = /\b(?:command|runCommand)\("([^"]*)"/g;

interface Sweep {
  readonly missing: string[];
  readonly stray: string[];
  /** Deployables with a command reader, and the entry kinds reached. */
  readonly readers: number;
  readonly kinds: Set<string>;
}

async function sweep(): Promise<Sweep> {
  const missing: string[] = [];
  const stray: string[] = [];
  const kinds = new Set<string>();
  let readers = 0;
  for (const ddd of trackedDddFiles()) {
    if (!ddd.startsWith("test/fixtures/corpus/")) continue;
    const template = readFileSync(resolve(REPO_ROOT, ddd), "utf8");
    if (!template.includes("command.")) continue;
    const source = template.replaceAll("__PLATFORM__", "node");
    const loom = await buildLoomModel(source);
    const files = await generateSystemFiles(source);
    for (const sys of systemsOf(loom)) {
      const contexts = sys.subdomains.flatMap((s) => s.contexts);
      for (const d of sys.deployables) {
        if (d.platform !== "node") continue;
        const hosted = contexts.filter((c) => d.contextNames.includes(c.name));
        const reading = new Set(hosted.filter(contextReadsCommand).map((c) => c.name));
        if (reading.size === 0) continue;
        readers++;
        const where = `${ddd} → ${d.name}`;
        const planned = new Set<string>();
        for (const e of entrySurface({ deployable: d, contexts: hosted, sys }).entries) {
          const command = entryCommand(e);
          if (!command || !e.owner.context || !reading.has(e.owner.context)) continue;
          planned.add(command.name);
          kinds.add(e.kind);
        }
        const named = new Set<string>();
        for (const text of deployableFiles(files, serviceSlug(d.name)).values())
          for (const m of text.matchAll(NAMED)) named.add(m[1]!);
        for (const n of planned) if (!named.has(n)) missing.push(`${where}: ${n}`);
        for (const n of named) if (!planned.has(n)) stray.push(`${where}: ${n}`);
      }
    }
  }
  return { missing, stray, readers, kinds };
}

describe("command census (node)", () => {
  it("every write entry of a command-reading context runs in its planned command", async () => {
    const s = await sweep();
    expectReach("deployables with a command reader", s.readers, 1);
    // The fixtures reach a route of each write kind and a reactor.
    for (const k of ["create", "destroy", "operation", "explicitRoute", "workflowStart", "reactor"])
      expect(s.kinds, `no fixture reaches a '${k}' entry`).toContain(k);
    expect(s.missing, "planned commands the node tree does not set").toEqual([]);
    expect(s.stray, "commands the node tree sets that the plan does not name").toEqual([]);
  }, 600_000);
});
