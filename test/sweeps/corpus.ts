// The behavioural corpus on node's second ORM: every fixture that validates for
// MikroORM must compile there.  `corpus-tsc-build.test.ts` proves the same for
// drizzle, and the behavioural leg starts a MikroORM app without type-checking.

import {
  corpusProjectDirs,
  generateCorpusCase,
  validateCorpusCase,
} from "../fixtures/corpus/harness.js";
import { CORPUS } from "../fixtures/corpus/manifest.js";
import { type Outcome, projectOf, typeErrors } from "./harness.js";
import type { Project } from "./typecheck.js";

const PREFIX = "corpus/";

/** `corpus/<fixture>` for every fixture node runs. */
export const corpusIds = (): string[] =>
  CORPUS.filter((f) => f.backends.includes("node")).map((f) => `${PREFIX}${f.id}`);

/** The verdict of each fixture, its deployables judged together. */
export async function sweepCorpus(ids: readonly string[]): Promise<Outcome[]> {
  const early = new Map<string, Outcome>();
  const projects: Project[] = [];
  const owner = new Map<string, string>();
  for (const id of ids) {
    const fixture = id.slice(PREFIX.length);
    try {
      const refusal = (await validateCorpusCase(fixture, "node", "mikroorm")).find(
        (d) => d.severity === "error",
      );
      if (refusal) {
        const errors = [`${refusal.code ?? "(no code)"}: ${refusal.message}`];
        early.set(id, { id, verdict: refusal.code ? "refused" : "crash", errors });
        continue;
      }
      const files = await generateCorpusCase(fixture, "node", "mikroorm");
      for (const dir of corpusProjectDirs(fixture)) {
        const project = `${id}:${dir}`;
        owner.set(project, id);
        projects.push({ id: project, files: projectOf(files, dir) });
      }
    } catch (e) {
      early.set(id, { id, verdict: "crash", errors: [e instanceof Error ? e.message : String(e)] });
    }
  }
  const failures = new Map<string, string[]>();
  for (const [project, errors] of typeErrors(projects, "node", 20)) {
    const id = owner.get(project)!;
    failures.set(id, [...(failures.get(id) ?? []), ...errors]);
  }
  return ids.map((id) => {
    const errors = failures.get(id);
    return early.get(id) ?? { id, verdict: errors ? "tsc" : "ok", errors: errors ?? [] };
  });
}
