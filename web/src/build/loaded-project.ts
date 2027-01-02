// ---------------------------------------------------------------------------
// The build worker's one loaded project.
//
// Every change to a workspace has the worker read the same files several times:
// the migration check, the generate, and its map-carrying twin.  Parsing,
// linking and validating a project is most of what each costs, so the last
// project loaded is kept and handed to whoever asks for the same files next, a
// load still under way included.
//
// "The same files" is what the load READ: the loader follows the imports before
// it first waits, so by the time it returns its promise every read is recorded
// with its answer, and a file system that gives the same answers loads the same
// project.  Nothing else is an input.
//
// Each load has Langium services of its own (see the header of `evolution.ts`).
// Callers must not change what they are handed.
// ---------------------------------------------------------------------------

import { EmptyFileSystem, type LangiumDocument } from "langium";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerProject } from "../../../src/ir/lower/lower.js";
import type { EnrichedLoomModel } from "../../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { createDddServices } from "../../../src/language/ddd-module.js";
import type { Model } from "../../../src/language/generated/ast.js";
import type { Vfs, VfsPath } from "../vfs/types.js";
import { loadProjectFromVfs } from "./project-loader.js";

type IrDiagnostics = ReturnType<typeof validateLoomModel>;

export interface LoadedProject {
  /** Every reachable document, validated. */
  readonly all: readonly LangiumDocument<Model>[];
  /** The merged, lowered model.  Throws what lowering throws. */
  lowered(): ReturnType<typeof lowerProject>;
  /** The enriched model.  Throws what lowering or enrichment throws. */
  enriched(): EnrichedLoomModel;
  /** What the IR checks say of `enriched()`. */
  irDiagnostics(): IrDiagnostics;
}

/** `compute`, run at the first call that succeeds. */
function lazily<T>(compute: () => T): () => T {
  let kept: { value: T } | undefined;
  return () => (kept ??= { value: compute() }).value;
}

/** Load the project at `entryPath` afresh.  Rejects on a missing import or a
 *  cycle, as the loader does. */
export async function loadProject(entryPath: VfsPath, vfs: Vfs): Promise<LoadedProject> {
  const { shared } = createDddServices(EmptyFileSystem);
  const { all } = await loadProjectFromVfs(entryPath, shared, vfs);
  const lowered = lazily(() => lowerProject(all.map((d) => d.parseResult?.value as Model)));
  const enriched = lazily(() => enrichLoomModel(lowered()));
  return { all, lowered, enriched, irDiagnostics: lazily(() => validateLoomModel(enriched())) };
}

/** `vfs`, writing down each file read and its answer. */
function recording(vfs: Vfs, reads: Map<VfsPath, string | undefined>): Vfs {
  return new Proxy(vfs, {
    get(target, key) {
      if (key === "read") {
        return (path: VfsPath) => {
          const text = target.read(path);
          reads.set(path, text);
          return text;
        };
      }
      const member = Reflect.get(target, key);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
}

let last:
  | {
      entryPath: VfsPath;
      reads: Map<VfsPath, string | undefined>;
      project: Promise<LoadedProject>;
    }
  | undefined;

/** The project at `entryPath`: the one loaded last when `vfs` answers every read
 *  of that load the same, else a fresh load. */
export function currentProject(entryPath: VfsPath, vfs: Vfs): Promise<LoadedProject> {
  if (
    last?.entryPath === entryPath &&
    [...last.reads].every(([path, text]) => vfs.read(path) === text)
  ) {
    return last.project;
  }
  const reads = new Map<VfsPath, string | undefined>();
  const project = loadProject(entryPath, recording(vfs, reads));
  const mine = { entryPath, reads, project };
  last = mine;
  // A load that fails is not kept: its message also depends on the directories.
  project.catch(() => {
    if (last === mine) last = undefined;
  });
  return project;
}
