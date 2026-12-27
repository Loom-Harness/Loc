import * as path from "node:path";

/** The emitted node migration files of each deployable, in the order the
 *  generated app applies them (`platform/migrate.ts`): the chains as
 *  `migrations/chains.json` lists them, and within a chain its journal.  A
 *  context's chain comes after those its foreign keys name, which the path
 *  order does not say.  A deployable's chains stay together because each one
 *  has its own database in the generated stack. */
export function nodeMigrationChains(
  files: ReadonlyMap<string, string>,
): Map<string, { name: string; sql: string }[]> {
  const byDeployable = new Map<string, { name: string; sql: string }[]>();
  const read = (p: string): string => {
    const text = files.get(p);
    if (text === undefined)
      throw new Error(`the migration runner reads '${p}', which is not emitted`);
    return text;
  };
  for (const p of files.keys()) {
    const deployable = /^([^/]+)\/migrations\/chains\.json$/.exec(p)?.[1];
    if (!deployable) continue;
    const { chains } = JSON.parse(read(p)) as { chains: { folder: string; through?: string }[] };
    // A chain listed in several passes goes on where its last pass stopped.
    const seen = new Set<string>();
    const steps = chains.flatMap(({ folder, through }) => {
      const dir = `${deployable}/migrations/${folder}`;
      const { entries } = JSON.parse(read(`${dir}/meta/_journal.json`)) as {
        entries: { idx: number; tag: string }[];
      };
      const ordered = [...entries].sort((a, b) => a.idx - b.idx);
      const end =
        through === undefined ? ordered.length : ordered.findIndex((e) => e.tag === through) + 1;
      return ordered
        .slice(0, end)
        .filter(({ tag }) => !seen.has(tag) && seen.add(tag))
        .map(({ tag }) => ({ name: `${tag}.sql`, sql: read(`${dir}/${tag}.sql`) }));
    });
    if (steps.length > 0) byDeployable.set(deployable, steps);
  }
  const applied = [...byDeployable.values()].flat().length;
  const emitted = [...files.keys()].filter((p) => /^[^/]+\/migrations\/.*\.sql$/.test(p));
  if (emitted.length !== applied)
    throw new Error(
      `${applied} migration file(s) are applied of ${emitted.length} emitted: ${emitted.map((p) => path.basename(p)).join(", ")}`,
    );
  return byDeployable;
}
