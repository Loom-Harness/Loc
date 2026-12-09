// Reading a generated .NET solution by what a file IS, not where it lives.
//
// The .NET output is a solution (src/generator/dotnet/layout.ts): `Kernel/`,
// `Platform/<Sub>/`, `<Ctx>/Contracts/`, `<Ctx>/{Domain,Application,Infrastructure}/…`,
// `<Api>/Controllers/` and `Host/`.  A test that asserts on "Order.cs" or
// "the OrderRepository" names the file by its role path (`Domain/Orders/Order.cs`);
// `dotnetPaths` finds it in the tree, and `dotnetFile` joins the pieces when a
// legacy file is now several (the project files, the per-context DbContexts).

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { javaFile } from "./java-layout.js";

/** First path segments that are role folders of a project, never a deployable. */
const ROLE_ROOTS = new Set([
  "Domain",
  "Application",
  "Infrastructure",
  "Api",
  "Middleware",
  "Observability",
  "Serialization",
  "Auth",
  "Resources",
  "Migrations",
  "Tests",
  "certs",
  "wwwroot",
  "ClientApp",
]);

function split(legacy: string): { dep: string; rel: string } {
  const segs = legacy.split("/");
  if (segs.length > 1 && !ROLE_ROOTS.has(segs[0]!)) {
    return { dep: `${segs[0]}/`, rel: segs.slice(1).join("/") };
  }
  return { dep: "", rel: legacy };
}

/** Project files and the shared props the projects inherit. */
const PROJECT_FILES = /\.csproj$|(?:^|\/)Directory\.Build\.props$/;

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The paths of `files` a legacy .NET path (optionally `<deployable>/`-prefixed)
 *  now names, in tree order. */
export function dotnetPaths(
  files: ReadonlyMap<string, string>,
  legacyPath: string,
  opts: { suffix?: boolean } = {},
): string[] {
  const legacy = legacyPath.replace(/^\//, "");
  let hit = roleMatch(files, legacy);
  if (hit.length > 0) return hit;
  // A path without its deployable folder, over a multi-deployable tree.
  if (split(legacy).dep === "") {
    for (const p of files.keys()) {
      const m = /^([^/]+)\/Host\/Program\.cs$/.exec(p);
      if (m) hit = hit.concat(roleMatch(files, `${m[1]}/${legacy}`));
    }
    if (hit.length > 0) return hit.sort();
  }
  if (opts.suffix === false) return [];
  if (legacy.startsWith("Persistence/")) return dotnetPaths(files, `Infrastructure/${legacy}`);
  // A bare suffix (`Configurations/OrderConfiguration.cs`, `OrderTests.cs`).
  return [...files.keys()].filter((p) => p.endsWith(legacy));
}

function roleMatch(files: ReadonlyMap<string, string>, legacy: string): string[] {
  const { dep, rel } = split(legacy);
  const under = [...files.keys()].filter((p) => p.startsWith(dep)).sort();
  const rels = under.map((p) => ({ p, r: p.slice(dep.length) }));
  const pick = (re: RegExp): string[] => rels.filter(({ r }) => re.test(r)).map(({ p }) => p);
  const segs = rel.split("/");
  const file = segs[segs.length - 1]!;
  const f = esc(file);
  if (rel === "Program.cs") return pick(/^Host\/Program\.cs$/);
  if (segs.length === 1 && file.endsWith(".csproj")) return pick(PROJECT_FILES);
  if (/^[^/]+\.csproj$/.test(rel)) return pick(PROJECT_FILES);
  if (file === "AppDbContext.cs") return pick(/DbContext\.cs$/);
  if (segs[0] === "wwwroot") return pick(new RegExp(`^Host/${esc(rel)}$`));
  if (segs[0] === "Tests" || segs[0] === "certs" || segs[0] === "ClientApp" || segs.length === 1)
    return pick(new RegExp(`^${esc(rel)}$`));
  switch (segs[0]) {
    case "Domain": {
      const sub = segs[1]!;
      if (segs.length === 3 && sub === "Common") return pick(new RegExp(`^Kernel/${f}$`));
      if (segs.length === 3 && sub === "Ids")
        return pick(new RegExp(`^(Kernel|[^/]+/Contracts|[^/]+/[^/]+)/${f}$`)).filter(
          (p) => !/\/(Domain|Application|Infrastructure)\//.test(p),
        );
      if (segs.length === 3 && ["Enums", "ValueObjects", "Events"].includes(sub))
        return pick(
          new RegExp(`^(Kernel|[^/]+/Contracts|[^/]+/[^/]+|[^/]+/Domain/${sub})/${f}$`),
        ).filter((p) => !/\/(Application|Infrastructure)\//.test(p));
      if (segs.length === 3 && (sub === "Criteria" || sub === "Services"))
        return pick(new RegExp(`^[^/]+/Domain/${sub}/${f}$`));
      return pick(new RegExp(`^[^/]+/Domain/${esc(sub)}/${f}$`));
    }
    case "Application": {
      if (segs[1] === "Common") return pick(new RegExp(`^Platform/Application/${f}$`));
      const sub = segs.slice(1, -1).join("/");
      return pick(new RegExp(`^(?:[^/]+|Host)/Application/${esc(sub)}/${f}$`));
    }
    case "Infrastructure": {
      const sub = segs.slice(1, -1).join("/");
      if (sub === "Persistence")
        return pick(
          new RegExp(`^(?:[^/]+/Infrastructure|Platform/Persistence|Host/Persistence)/${f}$`),
        );
      if (sub.startsWith("Persistence/")) {
        const tail = sub.slice("Persistence/".length);
        return pick(
          new RegExp(`^(?:[^/]+/Infrastructure|Platform/Persistence)/${esc(tail)}/${f}$`),
        );
      }
      if (sub === "Repositories")
        return pick(new RegExp(`^[^/]+/Infrastructure/Repositories/${f}$`));
      return pick(new RegExp(`^(?:Platform|Host)/${esc(sub)}/${f}$`));
    }
    case "Api":
      return pick(new RegExp(`^(?:[^/]+/Controllers|Platform/Http)/${f}$`));
    case "Auth":
      return pick(new RegExp(`^(?:Kernel|Platform/Auth)/${f}$`));
    case "Middleware":
    case "Observability":
    case "Serialization":
    case "Resources":
      return pick(new RegExp(`^Platform/${segs[0]}/${f}$`));
    case "Migrations": {
      if (segs[1] === "contexts" && segs.length === 4)
        return pick(new RegExp(`^${esc(segs[2]!)}/Infrastructure/Migrations/${f}$`));
      return pick(new RegExp(`^Host/${esc(rel)}$`));
    }
  }
  return pick(new RegExp(`^${esc(rel)}$`));
}

/** The text a legacy .NET path names: the moved file, or the pieces joined;
 *  undefined when the tree has none. */
export function dotnetFile(files: ReadonlyMap<string, string>, legacy: string): string | undefined {
  const paths = dotnetPaths(files, legacy);
  return paths.length === 0 ? undefined : paths.map((p) => files.get(p)!).join("\n");
}

/** Whether the tree has a file a legacy .NET path names. */
export function dotnetHas(files: ReadonlyMap<string, string>, legacy: string): boolean {
  return dotnetPaths(files, legacy).length > 0;
}

// ------------------------------------------------------------ on-disk trees
// The runtime e2e tests read a generated tree from disk, not from a map.

/** The files under `dir` (relative, `/`-separated), build output skipped. */
function diskFiles(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (rel: string): void => {
    for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
      if (e.name === "bin" || e.name === "obj" || e.name === "node_modules") continue;
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) walk(r);
      else out.set(r, r);
    }
  };
  walk("");
  return out;
}

/** Whether the generated project at `dir` holds a file a legacy .NET path names. */
export function dotnetDiskHas(dir: string, legacy: string): boolean {
  return dotnetPaths(diskFiles(dir), legacy).length > 0;
}

/** The text of the generated project at `dir` a legacy .NET path names
 *  (the pieces joined when it is now several files). */
export function dotnetDiskText(dir: string, legacy: string): string {
  return dotnetPaths(diskFiles(dir), legacy)
    .map((p) => readFileSync(join(dir, p), "utf8"))
    .join("\n");
}

/** The text at a path of any backend's tree: a java source path resolves by
 *  what the class is, a .NET path through its legacy-name mapping, every other
 *  path is read exactly. */
export function anyFile(files: ReadonlyMap<string, string>, path: string): string | undefined {
  if (/\/src\/(?:main|test)\/java\//.test(path)) return javaFile(files, path);
  return files.has(path) ? files.get(path) : dotnetFile(files, path);
}

/** Whether the tree has the file `anyFile` would read at `path`. */
export function anyHas(files: ReadonlyMap<string, string>, path: string): boolean {
  return anyFile(files, path) !== undefined;
}
