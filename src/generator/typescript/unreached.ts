import { containsHatchTag } from "../../util/hatch.js";
import { resourceFile } from "./layout.js";
import type { TsOutputMap } from "./ts-output.js";

// ---------------------------------------------------------------------------
// The files of a node project that nothing imports.
//
// An emitter writes a file for what the model declares, and whether another
// one calls it is known only when every file is there: a save needs the batch
// writer when its aggregate holds rows of its own, a context's published names
// are read only by another context.  A file nothing reaches is left out.
//
// What the model declares stays, used or not: its aggregates (by their
// repositories), domain services, value objects and resource clients.  So the
// files left out are the generator's own.
//
// What starts the project is read off the project itself: the files its
// `package.json` scripts and its tool configs name, its tests and the
// hand-written files.  A hand-written file is not there to be read, so in a
// project that has one every module the docs offer to such a file stays.
// ---------------------------------------------------------------------------

/** The modules a hand-written file may import (docs/extern.md, docs/resources.md). */
const FOR_HAND_WRITTEN =
  /^(?:kernel\/errors|platform\/(?:work|fetch-outside|auth\/(?:callers|user-types|verifier)|resources\/[^/]+)|(?!host\/|platform\/|kernel\/)[^/]+\/(?:ids|events|value-objects|services|repository-ports|record-types|[^/]+\.(?:gates|base)|[^/.]+-handler-contract))\.ts$/;

export const offeredToHandWritten = (path: string): boolean => FOR_HAND_WRITTEN.test(path);

/** The folder of the resource clients. */
const RESOURCES = resourceFile("").slice(0, -".ts".length);

const CONTEXT_DECLARATIONS =
  /^(?!host\/|platform\/|kernel\/)[^/]+\/(?:services|value-objects)\.ts$/;

/** Whether a module exports a name of its own: it is not empty, and not only a
 *  re-export of others. */
const exportsName = (text: string): boolean => /^export (?!\*|\{\})/m.test(text);

/** Whether the module at `path` holds a declaration of the model. */
const declaresModel = (path: string, text: string): boolean =>
  path.endsWith(".repository.ts") ||
  path.startsWith(RESOURCES) ||
  (CONTEXT_DECLARATIONS.test(path) && exportsName(text));

const IMPORT = /\b(?:from|import)\s*\(?\s*"(\.[^"]*)"/g;
const NAMED_FILE = /[\w./-]+\.ts\b/g;

/** The project path `specifier` names in the module at `from`. */
function target(from: string, specifier: string): string {
  const at = from.split("/").slice(0, -1);
  for (const part of specifier.replace(/\.ts$/, "").split("/")) {
    if (part === "..") at.pop();
    else if (part !== ".") at.push(part);
  }
  return `${at.join("/")}.ts`;
}

/** The modules nothing in the project reaches, in the order they were written. */
export function unreachedModules(files: ReadonlyMap<string, string>): string[] {
  const modules = [...files.keys()].filter((p) => p.endsWith(".ts"));
  const isConfig = (p: string): boolean => p.endsWith(".config.ts");
  const handWritten = modules.some((p) => containsHatchTag(files.get(p)!));
  const named = [...files]
    .filter(([p]) => p === "package.json" || isConfig(p))
    .flatMap(([, text]) => [...text.matchAll(NAMED_FILE)].map((m) => m[0].replace(/^\.\//, "")));
  const reached = new Set([
    ...named.filter((p) => files.has(p)),
    ...modules.filter(
      (p) =>
        isConfig(p) ||
        p.endsWith(".test.ts") ||
        declaresModel(p, files.get(p)!) ||
        containsHatchTag(files.get(p)!) ||
        (handWritten && offeredToHandWritten(p) && exportsName(files.get(p)!)),
    ),
  ]);
  // A set visits what is added to it while it is walked.
  for (const path of reached)
    for (const [, specifier] of files.get(path)!.matchAll(IMPORT)) {
      const to = target(path, specifier!);
      if (files.has(to)) reached.add(to);
    }
  return modules.filter((p) => !reached.has(p));
}

/** Leaves out every module nothing reaches, and says which. */
export function dropUnreached(out: TsOutputMap): string[] {
  const dropped = unreachedModules(out);
  for (const path of dropped) out.delete(path);
  return dropped;
}
