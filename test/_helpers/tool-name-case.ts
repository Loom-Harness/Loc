// One case of the whole-corpus tool-name census
// (`test/system/tool-name-census.test.ts`): generate the source with every
// opt-in emission on and extract the tool-named names from the tree.  Runs on a
// census worker thread, so its input and output are plain data.

import { generateSystemFiles } from "./generate.js";
import { type ToolNameHit, toolNamesInTree } from "./tool-name-scan.js";

/** Every opt-in emission switched on, so the Kubernetes manifests, the
 *  source-map markers and the trace wiring are in the scanned output. */
const ALL_OPTIONS_ON = { sourcemap: true, emitKubernetes: true, emitTrace: true } as const;

export interface Case {
  readonly label: string;
  readonly source: string;
}

/** `null` for a source that does not generate standalone. */
export type CaseNames = Map<string, ToolNameHit> | null;

export async function toolNamesOfCase(c: Case): Promise<CaseNames> {
  let files: Map<string, string>;
  try {
    files = await generateSystemFiles(c.source, ALL_OPTIONS_ON);
  } catch {
    // A model that does not generate standalone (a deliberately invalid
    // fixture, a multi-file import graph) is ddd-source-census's business.
    return null;
  }
  return toolNamesInTree(files, c.source);
}
