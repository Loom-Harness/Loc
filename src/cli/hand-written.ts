// Finds and reads the hand-written files of a rendered system, and has each
// deployable's platform judge them (`PlatformSurface.judgeHandWritten`).  They are
// read only to refuse: nothing generation writes depends on them.

import * as fs from "node:fs";
import * as path from "node:path";
import type { HandWrittenRefusal } from "../generator/typescript/hand-written.js";
import type { EnrichedLoomModel, Platform } from "../ir/types/loom-ir.js";
import { platformFor } from "../platform/registry.js";
import type { HatchFile } from "../util/hatch.js";
import { serviceSlug } from "../util/service-slug.js";

/** Every refusal, paths relative to `outDir`. */
export function judgeHandWrittenFiles(
  outDir: string,
  rendered: {
    readonly loom: EnrichedLoomModel;
    readonly files: ReadonlyMap<string, string>;
    readonly hatches: ReadonlyMap<string, HatchFile>;
  },
): HandWrittenRefusal[] {
  return rendered.loom.systems
    .flatMap((s) => s.deployables)
    .flatMap((d) => {
      const folder = `${serviceSlug(d.name)}/`;
      const inFolder = (p: string): boolean => p.startsWith(folder);
      const roots = [...rendered.hatches.keys()]
        .filter(inFolder)
        .map((p) => p.slice(folder.length));
      if (roots.length === 0) return [];
      const refusals = platformFor(d.platformRef as Platform).judgeHandWritten?.({
        roots,
        generated: new Map(
          [...rendered.files]
            .filter(([p]) => inFolder(p))
            .map(([p, text]) => [p.slice(folder.length), text]),
        ),
        read: (p) => {
          const full = path.join(outDir, folder, p);
          return fs.statSync(full, { throwIfNoEntry: false })?.isFile()
            ? fs.readFileSync(full, "utf8")
            : undefined;
        },
      });
      return (refusals ?? []).map((r) => ({ ...r, path: folder + r.path }));
    });
}

/** The refusals as the terminal shows them. */
export const refusalLines = (refusals: readonly HandWrittenRefusal[]): string[] =>
  refusals.flatMap((r) => [`${r.path}:${r.line}: ${r.code}`, `  ${r.message}`]);
