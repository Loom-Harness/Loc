// The generation cases of the tracked `.ddd` population, and their slices.
//
// A census that generates the whole corpus takes several minutes, so it runs as
// N test files that each take one slice, which lets the shards of the fast suite
// share the work.  A case is in exactly one slice by construction (its index
// mod N); test/system/generation-case-slices.test.ts pins that the files are
// the full 1..N.

import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { BACKENDS, PLATFORM_CLAUSE, platformSource } from "../fixtures/corpus/backends.js";
import { CORPUS } from "../fixtures/corpus/manifest.js";
import { REPO_ROOT, trackedDddFiles } from "./ddd-corpus.js";

export interface GenerationCase {
  readonly label: string;
  readonly source: string;
}

/** Into how many test files each whole-corpus generation census is cut. */
export const GENERATION_SLICES = 3;

/** Every tracked `.ddd`; a `__PLATFORM__` template expands to one case per backend, less
 *  the ones its sidecar declares refused (`frozenRefused`), which generate nothing: counted
 *  in, each node-only fixture would lower the share of the corpus that generates. */
export function generationCases(): GenerationCase[] {
  const refused = new Map(CORPUS.map((f) => [f.id, f.frozenRefused ?? []]));
  const out: GenerationCase[] = [];
  for (const ddd of trackedDddFiles()) {
    const text = readFileSync(resolve(REPO_ROOT, ddd), "utf8");
    if (!text.includes("__PLATFORM__")) {
      out.push({ label: ddd, source: text });
      continue;
    }
    const skip = ddd.startsWith("test/fixtures/corpus/")
      ? (refused.get(basename(ddd, ".ddd")) ?? [])
      : [];
    for (const b of BACKENDS) {
      if (skip.includes(b)) continue;
      out.push({
        label: `${ddd} [${b}]`,
        source: text.replaceAll("__PLATFORM__", platformSource(PLATFORM_CLAUSE[b])),
      });
    }
  }
  return out;
}

/** The `index`-th (1-based) of `count` slices of `items`. */
export function sliceOf<T>(items: readonly T[], index: number, count: number): T[] {
  return items.filter((_, i) => i % count === index - 1);
}

/** The least share of a slice's cases that must generate; about 81 % do, in every
 *  slice.  The rest are deliberately invalid or need their import graph.  A share
 *  of the slice's own size follows the corpus as it grows, and a slice that stops
 *  generating half its cases fails on its own. */
export const MIN_GENERATED_SHARE = 0.75;
