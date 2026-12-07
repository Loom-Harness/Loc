// Reading a generated python project by what a file IS, not where it lives.
//
// Python's output is laid out context-first (src/generator/python/layout.ts):
// an aggregate's class, ports and domain services share its context's
// `domain.py`, its repository the context's `repository.py`, its rows the
// context's `models.py`, its routes sit in the api unit serving it, and the
// pooled runtime (dispatch, channels, seeds, …) in `host/`.  A test that asserts
// on "Order's domain module" or "the schema" names the file the way the flat
// layout did; `pyPaths` finds the files in the tree that now hold it, and
// `pyFile` joins their text in tree order.

const snake = (s: string): string =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();

const plural = (s: string): string =>
  s.endsWith("y") && !/[aeiou]y$/.test(s)
    ? `${s.slice(0, -1)}ies`
    : /(s|x|z|ch|sh)$/.test(s)
      ? `${s}es`
      : `${s}s`;

const HOST = new Set(["dispatch", "channels", "realtime", "scheduling", "by_id_cache"]);
const KERNEL = new Set(["errors", "paging", "file_ref", "numeric", "provenance"]);
const PLATFORM_DB = new Set([
  "engine",
  "transaction",
  "wire",
  "migrate",
  "audit",
  "provenance",
  "steps",
]);
const HOST_ROUTES = new Set([
  "workflows_routes",
  "projections_routes",
  "query_projections_routes",
  "files_routes",
]);

/** The project-relative part of a path and the deployable prefix before it. */
function split(path: string): { dep: string; rel: string } {
  const m = /^(?:(.*?)\/)?((?:app|tests)\/.*|pyproject\.toml|Dockerfile)$/.exec(path);
  return m ? { dep: m[1] ? `${m[1]}/` : "", rel: m[2]! } : { dep: "", rel: path };
}

/** A legacy path spelled by its tail (`order_routes.py`, `repositories/x_repository.py`,
 *  `domain/ticket.py`) is completed to its project-relative form. */
function completeLegacy(path: string): string {
  if (/(?:^|\/)(?:app|tests)\//.test(path) || !path.endsWith(".py")) return path;
  const rules: [RegExp, string][] = [
    [/^(.*?)\/?(?:db\/)?repositories\/(\w+\.py)$/, "app/db/repositories/$2"],
    [/^(.*?)\/?http\/(\w+\.py)$/, "app/http/$2"],
    [/^(.*?)\/?domain\/((?:services\/)?\w+\.py)$/, "app/domain/$2"],
    [/^(.*?)\/?application\/(\w+\.py)$/, "app/application/$2"],
    [/^(.*?)\/?(\w+_routes\.py)$/, "app/http/$2"],
    [/^(.*?)\/?(\w+_repository\.py)$/, "app/db/repositories/$2"],
    [/^(.*?)\/?(\w+_bus\.py)$/, "app/application/$2"],
  ];
  for (const [re, to] of rules) {
    const m = re.exec(path);
    if (m) return `${m[1] ? `${m[1]}/` : ""}${to.replace("$2", m[2]!)}`;
  }
  return path;
}

/** The paths of `files` a legacy python path now names, in tree order.  A path
 *  with no deployable prefix (`app/dispatch.py`) is read in every deployable. */
export function pyPaths(files: ReadonlyMap<string, string>, legacy: string): string[] {
  legacy = completeLegacy(legacy.replace(/^\/+/, ""));
  const { dep, rel } = split(legacy);
  if (dep !== "" || !/^(?:app|tests)\//.test(legacy)) return pyPathsIn(files, dep, rel);
  const deps = new Set<string>();
  for (const k of files.keys()) {
    const m = /^(.*?\/?)app\/main\.py$/.exec(k);
    if (m) deps.add(m[1] ?? "");
  }
  return [...deps].flatMap((d) => pyPathsIn(files, d, rel));
}

function pyPathsIn(files: ReadonlyMap<string, string>, dep: string, rel: string): string[] {
  const under = [...files.keys()].filter((p) => p.startsWith(dep)).sort();
  const local = (p: string): string => p.slice(dep.length);
  const where = (pred: (r: string) => boolean): string[] => under.filter((p) => pred(local(p)));
  const exact = (r: string): string[] => (files.has(dep + r) ? [dep + r] : []);
  const ctxFiles = (leaf: string): string[] =>
    where((r) => new RegExp(`^app/[a-z_0-9]+/${leaf}\\.py$`).test(r) && !isShared(r));
  // A context folder's module that mentions `needle`.
  const ctxWith = (leaf: string, needle: RegExp): string[] =>
    ctxFiles(leaf).filter((p) => needle.test(files.get(p)!));

  let m: RegExpExecArray | null;
  m = /^app\/domain\/(\w+)\.py$/.exec(rel);
  if (m) {
    const stem = m[1]!;
    if (KERNEL.has(stem)) return exact(`app/kernel/${stem}.py`);
    if (stem === "ids")
      return [...ctxFiles("contracts"), ...exact("app/kernel/ids.py")].filter((p) => files.has(p));
    if (stem === "value_objects")
      return [
        ...ctxFiles("contracts"),
        ...ctxFiles("domain"),
        ...exact("app/kernel/value_objects.py"),
      ];
    if (stem === "events")
      return [
        ...exact("app/kernel/events.py"),
        ...exact("app/platform/events.py"),
        ...exact("app/host/events.py"),
        ...ctxFiles("contracts"),
        ...ctxFiles("domain"),
      ];
    if (stem === "repository_ports") return ctxFiles("domain");
    // an aggregate (or abstract base): the domain module declaring its class
    return ctxFiles("domain").filter((p) =>
      declares(files.get(p)!, /^(?:class (\w+)\b|(\w+) = )/gm, stem),
    );
  }
  m = /^app\/domain\/services\/(\w+)\.py$/.exec(rel);
  if (m) return m[1] === "__init__" ? [] : ctxFiles("domain");
  m = /^app\/domain\/extern\/(\w+)\.py$/.exec(rel);
  if (m) return where((r) => new RegExp(`^app/[a-z_0-9]+/extern/${m![1]}\\.py$`).test(r));
  if (rel === "app/db/schema.py")
    return [...ctxFiles("models"), ...exact("app/platform/db/schema.py")];
  if (rel === "app/db/seed.py") return exact("app/host/seed.py");
  if (rel === "app/db/read_scope.py") return exact("app/host/read_scope.py");
  if (rel === "app/auth/middleware.py") return exact("app/host/auth_middleware.py");
  m = /^app\/db\/(\w+)\.py$/.exec(rel);
  if (m) {
    if (PLATFORM_DB.has(m[1]!)) return exact(`app/platform/db/${m[1]}.py`);
  }
  if (rel === "app/db/__init__.py") return exact("app/platform/db/__init__.py");
  m = /^app\/db\/repositories\/(\w+)_repository\.py$/.exec(rel);
  if (m) {
    return ctxFiles("repository").filter((p) =>
      declares(files.get(p)!, /^class (\w+)Repository\b/gm, m![1]!),
    );
  }
  m = /^app\/http\/(\w+)\.py$/.exec(rel);
  if (m) {
    const stem = m[1]!;
    if (stem === "problem" || stem === "security_headers" || stem === "wire_models")
      return stem === "wire_models"
        ? [
            ...exact("app/platform/http/wire_models.py"),
            ...ctxFiles("schemas"),
            ...exact("app/kernel/schemas.py"),
          ]
        : exact(`app/platform/http/${stem}.py`);
    if (HOST_ROUTES.has(stem)) return exact(`app/host/${stem}.py`);
    if (stem.endsWith("_routes")) {
      const base = stem.slice(0, -"_routes".length);
      // an api's explicit routes, else an aggregate's derived routes
      const apiRoutes = where((r) => new RegExp(`^app/${base}/routes\\.py$`).test(r));
      if (apiRoutes.length > 0) return apiRoutes;
      const leaf = plural(base);
      return where((r) => new RegExp(`^app/[a-z_0-9]+/${leaf}\\.py$`).test(r) && !isShared(r));
    }
  }
  m = /^app\/application\/(\w+)\.py$/.exec(rel);
  if (m) {
    const stem = m[1]!;
    if (stem === "__init__") return [];
    if (stem.endsWith("_bus")) return ctxFiles("service");
    const hit = ctxWith("service", new RegExp(`^(?:async )?def ${stem}\\b`, "m"));
    return hit.length > 0 ? hit : ctxFiles("service");
  }
  m = /^app\/application\/impl\/(\w+)\.py$/.exec(rel);
  if (m) return where((r) => new RegExp(`^app/[a-z_0-9]+/impl/${m![1]}\\.py$`).test(r));
  m = /^app\/(\w+)\.py$/.exec(rel);
  if (m) {
    const stem = m[1]!;
    if (HOST.has(stem)) return exact(`app/host/${stem}.py`);
    if (stem === "settings") return exact("app/platform/settings.py");
    return exact(rel);
  }
  m = /^app\/(obs|auth|resources)\/(.+)$/.exec(rel);
  if (m) return exact(`app/platform/${m[1]}/${m[2]}`);
  m = /^app\/audit\/(.+)$/.exec(rel);
  if (m) return exact(`app/platform/audit/${m[1]}`);
  m = /^tests\/test_(\w+)\.py$/.exec(rel);
  if (m) {
    const hit = where((r) => new RegExp(`^tests/(?:[a-z_0-9]+/)?test_${m![1]}\\.py$`).test(r));
    return hit;
  }
  return exact(rel);
}

/** Whether `text` declares, at top level, a name whose snake case is `stem`. */
function declares(text: string, re: RegExp, stem: string): boolean {
  for (const m of text.matchAll(re)) {
    const name = m[1] ?? m[2];
    if (name !== undefined && snake(name) === stem) return true;
  }
  return false;
}

/** The shared units, which are not context or api folders. */
function isShared(rel: string): boolean {
  return /^app\/(?:host|platform|kernel)\//.test(rel);
}

/** The top-level statements of a module whose first code line starts with
 *  `kind` (`def`, `class`), comments and decorators riding along. */
function topLevel(text: string, kind: RegExp): string {
  const chunks: string[] = [];
  let cur: string[] = [];
  let hasCode = false;
  let afterDecorator = false;
  for (const line of text.split("\n")) {
    const opens = /^\S/.test(line) && !/^(?:[)\]}]|#)/.test(line);
    if (opens && hasCode && !afterDecorator) {
      chunks.push(cur.join("\n"));
      cur = [];
      hasCode = false;
    }
    if (opens) {
      hasCode = true;
      afterDecorator = line.startsWith("@");
    }
    cur.push(line);
  }
  chunks.push(cur.join("\n"));
  return chunks.filter((c) => kind.test(c.replace(/^(?:\s*#.*\n|\s*\n)*/, ""))).join("\n\n");
}

/** The text of the file(s) a legacy python path now names, in tree order, or
 *  undefined when the project has none.  A domain service's module is its
 *  context's domain module (`pyFunctions` reads just the functions). */
export function pyFile(files: ReadonlyMap<string, string>, legacy: string): string | undefined {
  const paths = pyPaths(files, legacy);
  if (paths.length === 0) return undefined;
  const text = paths.map((p) => files.get(p)!).join("\n");
  // A repository shares its context's `repository.py`: read just its class.
  const repo = /^app\/db\/repositories\/(\w+)_repository\.py$/.exec(
    split(completeLegacy(legacy)).rel,
  );
  return repo ? withoutOtherClasses(text, (name) => snake(name) === `${repo[1]}_repository`) : text;
}

/** The top-level function `name` of `text`: a domain service's function among
 *  the other functions of its context's domain module. */
export function pyFunction(text: string, name: string): string {
  return topLevel(text, new RegExp(`^(?:async )?def ${name}\\b`));
}

/** The top-level class `name` of `text` (the whole module's other classes
 *  dropped): an aggregate shares its context's `domain.py`. */
export function pyClass(text: string, name: string): string {
  return withoutOtherClasses(text, (n) => n === name);
}

/** `text` without the top-level classes `keep` refuses (the module's docstring,
 *  imports, functions and constants stay). */
function withoutOtherClasses(text: string, keep: (name: string) => boolean): string {
  const chunks: string[] = [];
  let cur: string[] = [];
  let hasCode = false;
  let afterDecorator = false;
  for (const line of text.split("\n")) {
    const opens = /^\S/.test(line) && !/^(?:[)\]}]|#)/.test(line);
    if (opens && hasCode && !afterDecorator) {
      chunks.push(cur.join("\n"));
      cur = [];
      hasCode = false;
    }
    if (opens) {
      hasCode = true;
      afterDecorator = line.startsWith("@");
    }
    cur.push(line);
  }
  chunks.push(cur.join("\n"));
  return chunks
    .filter((c) => {
      const m = /^(?:\s*#.*\n|\s*\n)*class (\w+)/.exec(c);
      return !m || keep(m[1]!);
    })
    .join("\n");
}

/** The module-level functions of the file(s) a legacy python path names: a
 *  domain service's functions, which share their context's domain module. */
export function pyFunctions(
  files: ReadonlyMap<string, string>,
  legacy: string,
): string | undefined {
  const text = pyFile(files, legacy);
  return text === undefined ? undefined : topLevel(text, /^(?:async )?def /);
}

/** Whether the project has a file for a legacy python path. */
export function pyHas(files: ReadonlyMap<string, string>, legacy: string): boolean {
  return pyPaths(files, legacy).length > 0;
}

export { snake as pySnake };

const FIXED_LEGACY = [
  ...[
    "errors",
    "paging",
    "file_ref",
    "numeric",
    "provenance",
    "ids",
    "value_objects",
    "events",
  ].map((s) => `app/domain/${s}.py`),
  "app/domain/repository_ports.py",
  ...[...PLATFORM_DB, "schema", "seed", "read_scope"].map((s) => `app/db/${s}.py`),
  "app/auth/middleware.py",
  ...[
    "problem",
    "security_headers",
    "wire_models",
    "workflows_routes",
    "projections_routes",
    "query_projections_routes",
    "files_routes",
  ].map((s) => `app/http/${s}.py`),
  ...["dispatch", "channels", "realtime", "scheduling", "by_id_cache", "settings"].map(
    (s) => `app/${s}.py`,
  ),
];

const API_STEMS = new Set([
  "router",
  "routes",
  "domain",
  "models",
  "repository",
  "schemas",
  "service",
  "contracts",
  "__init__",
]);

/** `files` plus, for every python deployable, the flat-layout paths the
 *  context-first tree replaced, each holding the text {@link pyFile} resolves
 *  it to.  A test that reads one module by its role (`app/domain/order.py`,
 *  `app/http/order_routes.py`) keeps naming it that way and still asserts on the
 *  right content; a path that already exists is never overwritten. */
export function withLegacyPyPaths(files: ReadonlyMap<string, string>): Map<string, string> {
  const out = new Map(files);
  const deps = new Set<string>();
  for (const k of files.keys()) {
    const m = /^(.*?\/?)app\/main\.py$/.exec(k);
    if (m) deps.add(m[1] ?? "");
  }
  for (const dep of deps) {
    const rels = new Set<string>(FIXED_LEGACY);
    const classes: string[] = [];
    const under = [...files.keys()].filter((p) => p.startsWith(dep));
    for (const p of under) {
      const rel = p.slice(dep.length);
      const text = files.get(p) ?? "";
      const unit = /^app\/\w+\/(\w+)\.py$/.exec(rel);
      if (unit && !isShared(rel)) {
        if (unit[1] === "domain") {
          for (const c of text.matchAll(/^(?:class (\w+)\b|(\w+) = )/gm)) {
            const name = c[1] ?? c[2] ?? "";
            classes.push(name);
            // The ports share the one legacy `repository_ports.py`.
            if (!name.endsWith("RepositoryPort")) rels.add(`app/domain/${snake(name)}.py`);
          }
        }
        if (unit[1] === "repository") {
          for (const c of text.matchAll(/^class (\w+)Repository\b/gm))
            rels.add(`app/db/repositories/${snake(c[1] ?? "")}_repository.py`);
        }
        if (unit[1] === "service") {
          for (const c of text.matchAll(/^(?:async )?def ([a-z]\w*)/gm))
            rels.add(`app/application/${c[1]}.py`);
        }
        if (unit[1] === "routes") rels.add(`app/http/${rel.split("/")[1]}_routes.py`);
      }
      const test = /^tests\/\w+\/(test_\w+\.py)$/.exec(rel);
      if (test) rels.add(`tests/${test[1]}`);
      if (/^app\/platform\/(?:auth|obs|resources|audit)\//.test(rel))
        rels.add(rel.replace("app/platform/", "app/"));
    }
    for (const p of under) {
      const rel = p.slice(dep.length);
      const m = /^app\/(\w+)\/(\w+)\.py$/.exec(rel);
      if (!m || isShared(rel) || API_STEMS.has(m[2] ?? "")) continue;
      for (const c of classes)
        if (plural(snake(c)) === m[2]) rels.add(`app/http/${snake(c)}_routes.py`);
    }
    for (const rel of rels) {
      if (out.has(dep + rel)) continue;
      const text = pyFile(files, dep + rel);
      if (text !== undefined) out.set(dep + rel, text);
    }
  }
  return out;
}

/** A context's `repository.py` holds every aggregate's repository class; a
 *  census that reasons "per aggregate file" reads it as one pseudo-file per
 *  class, named `<dir>/<snake Class>.py`.  Any code before the first class stays
 *  in the original file. */
export function splitPyRepositories(files: ReadonlyMap<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [path, text] of files) {
    if (!path.endsWith("/repository.py")) {
      out.set(path, text);
      continue;
    }
    const dir = path.slice(0, -"repository.py".length);
    const parts = text.split(/^(?=class \w+)/m);
    out.set(path, parts[0] ?? "");
    for (const part of parts.slice(1)) {
      const name = /^class (\w+)/.exec(part)?.[1] ?? "x";
      out.set(`${dir}${snake(name)}.py`, part);
    }
  }
  return out;
}
