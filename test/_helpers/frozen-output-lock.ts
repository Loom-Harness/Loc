// ---------------------------------------------------------------------------
// The frozen-output lock — the shared core of `test/system/frozen-output-lock-<k>.test.ts`.
//
// A frozen target changes only by a byte-identical refactor, a mechanical
// flow-through of a shared change, or an honest refusal (CLAUDE.md → "Frozen
// targets take no new rendering").  `frozen-emitter-census.test.ts` locks the
// frozen emitters' SOURCE files.  This census locks their OUTPUT: a change in
// a shared seam (`_expr`, `_walker`, `ir/plan`, the lowerer, …) that alters
// what a frozen target emits fails here, though no frozen file changed.
//
// SHARDS.  The inputs are split by a stable hash of their file name into
// FROZEN_OUTPUT_SHARDS files, each with its own lock, so the fast suite's
// shards share the generation work and no two writers race on one lock.
//
// INPUTS.  `test/fixtures/frozen-output/*.ddd` — committed copies, never read
// from the corpus, so editing a corpus fixture cannot trip the lock.  They were
// chosen from the corpus and from every source the frozen targets' generator
// tests parsed, as the smallest set whose generation reaches every frozen-
// emitter code block the whole pool reaches (V8 block coverage, greedy cover).
//
// WHAT IS HASHED.  Per input, every file emitted under a deployable that a
// frozen generator renders: a frozen backend platform, or a web deployable
// whose ui framework is frozen.  A live backend that embeds a frozen ui is
// left out — its directory also holds the live backend's output.  Shared
// artefacts (`contracts/`, `docs/`) are left out; they are not a frozen
// target's output.
//
// WHEN IT FAILS.  Read the changed inputs' output (generate the named file),
// decide whether the change is a mechanical flow-through the freeze allows,
// and if so re-lock with
//     LOOM_FROZEN_OUTPUT_UPDATE=1 npx vitest run test/system/frozen-output-lock
// saying in the PR body what changed and why it is allowed.  New rendering on a
// frozen target is not allowed: refuse the construct instead
// (`src/util/post-freeze-constructs.ts`).
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { mountedUis } from "../../src/ir/validate/checks/ui-framework-checks.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { backendPlatformNames, factsFor } from "../../src/platform/metadata.js";
import { frameworkFacts } from "../../src/platform/target-facts.js";
import { generateSystems, withHatchStubs } from "../../src/system/index.js";
import { serviceSlug } from "../../src/util/service-slug.js";
import { expectReach } from "./census-reach.js";
import { extractErrors, parseString } from "./parse.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const INPUT_DIR = path.join(REPO, "test/fixtures/frozen-output");
const LOCK_DIR = path.join(REPO, "test/system/frozen-output");
const UPDATE = process.env.LOOM_FROZEN_OUTPUT_UPDATE === "1";

export const FROZEN_OUTPUT_SHARDS = 4;

/** The shard an input belongs to — a stable function of its file name. */
export function shardOf(file: string): number {
  return createHash("sha256").update(file).digest().readUInt32BE(0) % FROZEN_OUTPUT_SHARDS;
}

const lockPath = (shard: number): string => path.join(LOCK_DIR, `shard-${shard}.lock.json`);

/** The output directories (`serviceSlug(name)`, as the orchestrator writes
 *  them) of the deployables a frozen generator renders. */
function frozenDeployables(model: Parameters<typeof lowerModel>[0]): string[] {
  const out: string[] = [];
  const backends = new Set(backendPlatformNames());
  for (const sys of enrichLoomModel(lowerModel(model)).systems) {
    for (const d of sys.deployables) {
      if (factsFor(d.platform)?.frozen === true) {
        out.push(serviceSlug(d.name));
        continue;
      }
      // A live backend's directory is live output, even when it embeds a
      // frozen ui; a live web host renders its ui's framework.
      if (backends.has(d.platform)) continue;
      if (mountedUis(sys, d).some(({ fw }) => frameworkFacts(fw)?.frozen === true)) {
        out.push(serviceSlug(d.name));
      }
    }
  }
  return out;
}

/** The output hash of one input, or why it produced none. */
export async function frozenOutputHash(
  source: string,
): Promise<{ hash: string; files: number } | { error: string }> {
  const { model, doc } = await parseString(source);
  const syntax = doc.parseResult.parserErrors.length;
  const ast = extractErrors(doc.diagnostics ?? []);
  if (syntax || ast.length)
    return { error: `does not parse or validate: ${syntax ? "syntax" : ast[0]}` };
  const ir = validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
    (d) => d.severity === "error",
  );
  if (ir.length)
    return { error: `fails IR validation: ${ir[0]?.code ?? "?"} ${ir[0]?.message ?? ""}` };
  const files = withHatchStubs(generateSystems(model));
  const dirs = frozenDeployables(model);
  const hash = createHash("sha256");
  let n = 0;
  for (const p of [...files.keys()].sort()) {
    if (!dirs.some((d) => p.startsWith(`${d}/`))) continue;
    hash
      .update(p)
      .update("\0")
      .update(files.get(p) as string)
      .update("\0");
    n++;
  }
  if (n === 0) return { error: "renders no frozen deployable" };
  return { hash: hash.digest("hex").slice(0, 16), files: n };
}

/** Register one shard's census. */
export function frozenOutputLockShard(shard: number): void {
  describe(`frozen-output lock — shard ${shard}/${FROZEN_OUTPUT_SHARDS}`, () => {
    const lock = JSON.parse(fs.readFileSync(lockPath(shard), "utf8")) as Record<string, string>;
    const inputs = fs
      .readdirSync(INPUT_DIR)
      .filter((f) => f.endsWith(".ddd") && shardOf(f) === shard)
      .sort();

    it("every input of this shard is locked, and every lock entry has its input", () => {
      expect(Object.keys(lock).sort()).toEqual(inputs);
    });

    it("each frozen target's output is byte-identical to the lock", {
      timeout: 900_000,
    }, async () => {
      const changed: string[] = [];
      const broken: string[] = [];
      const next: Record<string, string> = {};
      let files = 0;
      for (const f of inputs) {
        const r = await frozenOutputHash(fs.readFileSync(path.join(INPUT_DIR, f), "utf8"));
        if ("error" in r) {
          broken.push(`  ${f}: ${r.error}`);
          continue;
        }
        files += r.files;
        next[f] = r.hash;
        if (lock[f] !== r.hash) changed.push(`  ${f}: ${lock[f]} → ${r.hash}`);
      }
      expectReach("frozen output files hashed", files, 1000);
      expect(
        broken,
        "these inputs no longer generate a frozen target — if the language changed under them, update or delete the input (and its lock entry); an input that stops generating is not a lock update",
      ).toEqual([]);
      if (UPDATE) {
        fs.writeFileSync(lockPath(shard), `${JSON.stringify(next, null, 1)}\n`);
        return;
      }
      expect(
        changed,
        "a frozen target's output changed.  A frozen target takes no new rendering: if this is a mechanical flow-through of a shared change, re-lock with LOOM_FROZEN_OUTPUT_UPDATE=1 and say why in the PR body; otherwise refuse the construct on the frozen target instead (src/util/post-freeze-constructs.ts)",
      ).toEqual([]);
    });
  });
}
