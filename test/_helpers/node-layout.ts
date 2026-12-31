// Reading a generated node project by what a file IS, not where it lives.
//
// Node's output is laid out context-first (src/generator/typescript/layout.ts):
// a model barrel (`ids`, `value-objects`, `events`, `schema`, …) is split per
// context, and an aggregate's files sit in the context declaring it, its
// routes in the api unit serving it.  A test that asserts on "the schema" or
// "Order's routes" names the file the way the flat layout did; `nodeFile`
// finds it in the tree, and joins a split barrel's pieces in tree order.

const BARRELS = new Set([
  "ids",
  "value-objects",
  "events",
  "services",
  "repository-ports",
  "schema",
  "read-scopes",
  "entities",
]);

/** The folder of a deployable path's first segment (`api/x/y.ts` → `api`),
 *  or "" for a project-relative one. */
function split(legacy: string): { dep: string; rel: string } {
  const m =
    /^(?:(.*?)\/)?(domain|db|http|obs|auth|lib|audit|cache|resources|application)\/(.*)$/.exec(
      legacy,
    );
  if (m) return { dep: m[1] ? `${m[1]}/` : "", rel: `${m[2]}/${m[3]}` };
  const root = /^(?:(.*)\/)?(index\.ts|boot\.ts|scheduler\.ts)$/.exec(legacy);
  if (root) return { dep: root[1] ? `${root[1]}/` : "", rel: root[2]! };
  return { dep: "", rel: legacy };
}

const kebab = (s: string): string =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/_/g, "-")
    .toLowerCase();

/** The paths of `files` a legacy node path now names, in tree order: one for a
 *  moved file, several for a barrel split per context. */
export function nodePaths(files: ReadonlyMap<string, string>, legacy: string): string[] {
  const { dep, rel } = split(legacy);
  const under = [...files.keys()].filter((p) => p.startsWith(dep)).sort();
  const pick = (pred: (r: string) => boolean): string[] =>
    under.filter((p) => pred(p.slice(dep.length)));
  const one = (r: string): string[] => (files.has(dep + r) ? [dep + r] : []);
  const barrel = /^(?:domain|db)\/([a-z-]+)\.ts$/.exec(rel);
  if (barrel && BARRELS.has(barrel[1]!)) {
    const kind = barrel[1]!;
    const name = `${kind}.ts`;
    // The context barrels and the kernel's / platform's declarations; the
    // host's own pieces only where it declares (events: the union).
    return pick((r) => {
      const [top, file, more] = r.split("/");
      if (more !== undefined || file !== name) return false;
      if (top === "host") return kind === "events" || kind === "entities";
      return true;
    });
  }
  if (rel === "domain/errors.ts") return one("kernel/errors.ts");
  if (rel === "domain/provenance.ts") return one("kernel/provenance.ts");
  const m1 = /^domain\/(\w+)(\.base|\.extern|\.test)?\.ts$/.exec(rel);
  if (m1)
    return pick((r) => r.split("/").length === 2 && r.endsWith(`/${m1![1]}${m1![2] ?? ""}.ts`));
  const m2 = /^db\/repositories\/(\w+)-repository\.ts$/.exec(rel);
  if (m2) return pick((r) => r.split("/").length === 2 && r.endsWith(`/${m2![1]}.repository.ts`));
  const m3 = /^http\/(\w+\.(?:routes|schemas))\.ts$/.exec(rel);
  if (m3) return pick((r) => r.split("/").length === 2 && r.endsWith(`/${m3![1]}.ts`));
  const m4 = /^http\/(\w+)-routes\.ts$/.exec(rel);
  if (m4) return one(`${kebab(m4[1]!)}/routes.ts`);
  const m5 = /^http\/([\w-]+)-(dispatch|bus)\.ts$/.exec(rel);
  if (m5) return one(`${m5[1]}/${m5[2]}.ts`);
  const fixed: Record<string, string> = {
    "http/index.ts": "host/app.ts",
    "http/workflows.ts": "host/workflows.ts",
    "http/projections.ts": "host/projections.ts",
    "http/query-projections.ts": "host/query-projections.ts",
    "http/channels.ts": "host/channels.ts",
    "http/realtime.ts": "host/realtime.ts",
    "http/inbox-purge.ts": "platform/inbox-purge.ts",
    "http/problem-details.ts": "platform/problem-details.ts",
    "db/migrate.ts": "platform/migrate.ts",
    "db/migrate-cli.ts": "platform/migrate-cli.ts",
    "db/seed.ts": "host/seed.ts",
    "db/seed-cli.ts": "host/seed-cli.ts",
    "db/audit-stamp.ts": "platform/audit-stamp.ts",
    "index.ts": "host/index.ts",
    "boot.ts": "host/boot.ts",
    "scheduler.ts": "host/scheduler.ts",
  };
  if (fixed[rel]) return one(fixed[rel]!);
  const m6 = /^db\/migrations\/(.*)$/.exec(rel);
  if (m6) return one(`migrations/${m6[1]}`);
  const m7 = /^(obs|auth|lib|audit|cache|resources)\/(.*)$/.exec(rel);
  if (m7) return one(`platform/${m7[1]}/${m7[2]}`);
  const m8 = /^application\/(.*)$/.exec(rel);
  if (m8) return pick((r) => r.split("/").length === 2 && r.endsWith(`/${m8![1]}`));
  return one(rel);
}

/** The text a legacy node path names: the moved file, or a split barrel's
 *  pieces joined; undefined when the tree has none. */
export function nodeFile(files: ReadonlyMap<string, string>, legacy: string): string | undefined {
  const paths = nodePaths(files, legacy);
  return paths.length === 0 ? undefined : paths.map((p) => files.get(p)!).join("\n");
}

/** What a deployable's workflows run as: its routes and dispatcher (`host/workflows.ts`),
 *  then each workflow's own module.  `folder` names the deployable where there are several. */
export function workflowText(files: ReadonlyMap<string, string>, folder = ""): string {
  const host = [...files.keys()].find((p) =>
    p.endsWith(`${folder}/host/workflows.ts`.slice(folder ? 0 : 1)),
  );
  if (host === undefined) throw new Error("no host/workflows.ts was generated");
  const root = host.slice(0, -"host/workflows.ts".length);
  const own = [...files.keys()].filter((p) => p.startsWith(root) && p.endsWith(".workflow.ts"));
  return [host, ...own.sort()].map((p) => files.get(p)!).join("\n");
}
