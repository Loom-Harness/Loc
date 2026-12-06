// Shared bundler helpers used by the npm-in-browser engine: package
// version harvesting, tsconfig-alias harvesting, the synthetic bundle
// entry, and PGlite asset/URL pinning.  The actual esbuild resolver
// lives in `engine/npm/esbuild-vfs-plugin.ts` (real in-VFS
// node_modules, no CDN); this module is just the platform-neutral
// helpers it and the engine consume.

import { authFile, NODE_FILES } from "../../../src/generator/typescript/layout.js";

// Versions for packages NOT in the generator's package.json but
// still pulled in by the runtime layer.  Pinning here keeps the
// bundle and the runtime worker's WASM URLs aligned — the worker
// fetches PGlite's WASM/data artifacts at this same version (see
// runtime/runtime.worker.ts).
export const RUNTIME_VERSIONS: Record<string, string> = {
  "@electric-sql/pglite": "0.4.5",
};

// PGlite ships three artifacts the runtime needs in addition to
// its JS: pglite.wasm, initdb.wasm, and pglite.data (the seed
// Postgres data dir).  The runtime worker fetches these from
// jsdelivr's CDN — same package as the installed tarball, just a
// mirror that serves the raw .data file.
export function pgliteAssetUrl(file: "pglite.wasm" | "initdb.wasm" | "pglite.data"): string {
  const version = RUNTIME_VERSIONS["@electric-sql/pglite"];
  return `https://cdn.jsdelivr.net/npm/@electric-sql/pglite@${version}/dist/${file}`;
}

// PGlite's own ES modules on the same mirror, at the same pin.  The storage
// host worker imports them at runtime rather than through Vite: one copy of
// the version, and PGlite's relative asset URLs resolve against the mirror.
export function pgliteModuleUrl(file: "index.js"): string {
  const version = RUNTIME_VERSIONS["@electric-sql/pglite"];
  return `https://cdn.jsdelivr.net/npm/@electric-sql/pglite@${version}/dist/${file}`;
}

// PGlite computes asset URLs as `new URL("./pglite.wasm", import.meta.url)`
// and friends.  When the runtime worker loads our bundle from a
// `blob:` URL, `import.meta.url` resolves to that blob URL — and
// the URL constructor throws "Invalid URL" because blob: URLs
// can't serve as a base for relative resolution.  PGlite also
// computes one of those URLs unconditionally, before checking the
// asset-injection options, so the throw can't be avoided just by
// passing pre-compiled modules.
//
// Fix: post-process the bundle output to replace every
// `import.meta.url` with a real http URL pointing at PGlite's
// dist directory on jsdelivr (see engine/npm/postprocess.ts).
export function pgliteImportMetaUrl(): string {
  const version = RUNTIME_VERSIONS["@electric-sql/pglite"];
  return `https://cdn.jsdelivr.net/npm/@electric-sql/pglite@${version}/dist/index.mjs`;
}

/** One alias mapping derived from a tsconfig `compilerOptions.paths`
 *  entry.  Patterns are anchored at the start of the import
 *  specifier; `prefix` is what comes before the optional `*`, and
 *  `targets` are the substitution candidates (also `prefix + *` form).
 *  All paths are virtual-fs absolute (no leading `/`, forward slashes). */
export interface TsconfigAliasEntry {
  /** Text before the `*` in the pattern, or the whole pattern when
   *  it's a static (non-wildcard) alias.  e.g. `@/` for `@/*`,
   *  `@app/foo` for `@app/foo`. */
  prefix: string;
  /** True iff the original pattern had a `*` wildcard. */
  wildcard: boolean;
  /** Substitution candidates, each pre-resolved against the
   *  tsconfig's base directory.  For wildcard aliases each target
   *  keeps a trailing `*` placeholder. */
  targets: string[];
}

// The bundle entry stdin.  We re-export everything the runtime
// worker needs from a single bundle, so there's exactly one drizzle
// instance in play (a separate `import "drizzle-orm/pglite"` in the
// runtime would create a parallel instance and break `is(x, Table)`
// checks against tables built by the bundled generated code).
//
// `entryPath` and `schemaPath` are forward-slash paths relative to
// the virtual fs root (e.g. "http/index.ts", "db/schema.ts" for
// legacy mode; "<slug>/http/index.ts" / "<slug>/db/schema.ts" for
// system mode).  `schemaPath` is undefined for a backend with no database
// layer (no `db/schema.ts`, e.g. a `mock` deployable): its entry re-exports
// neither the schema nor drizzle/PGlite, which its project does not depend
// on, and the worker boots it with no storage.
//
// `bootPath` — the emitted `boot.ts`, the deployable's start-up sequence
// (`bootApp(db, opts) → { app, stop }`): seeds, the user verifier, the
// `orgPath` resolver, the event dispatchers, channel transports + consumers,
// the outbox relay and the timers.  The generated `index.ts` runs that same
// function around `serve()`; the worker runs it against PGlite, so the preview
// boots exactly what the deployed server boots.  The worker passes
// `verifier: "dev-stub"` (no IdP is reachable from the preview, so even an
// `auth { oidc }` system takes the `x-dev-claims` dev stub there) and
// `infra: "in-process"` (no broker, no second Postgres connection).
//
// `devStubPath` — the emitted `auth/dev-stub.ts`, registered (switched on: the
// preview is a development login) at entry top level ONLY when there is no
// `boot.ts` to boot through: `createApp` asserts a
// verifier is registered on an `auth: required` deployable, and without one the
// preview dies with "createApp failed: No user verifier is registered".
export function makeEntryStdin(
  entryPath: string,
  schemaPath: string | undefined,
  devStubPath?: string,
  bootPath?: string,
): string {
  return [
    ...(devStubPath && !bootPath
      ? [
          `import { registerDevStubVerifier } from "./${devStubPath}";`,
          "registerDevStubVerifier(true);",
        ]
      : []),
    ...(bootPath ? [`export { bootApp } from "./${bootPath}";`] : []),
    `export { createApp } from "./${entryPath}";`,
    ...(schemaPath
      ? [
          `export * as schema from "./${schemaPath}";`,
          `export { drizzle } from "drizzle-orm/pglite";`,
          `export { PGlite } from "@electric-sql/pglite";`,
          `export { is, Table } from "drizzle-orm";`,
          `export { getTableConfig } from "drizzle-orm/pg-core";`,
        ]
      : []),
    "",
  ].join("\n");
}

// The deployable folder of an app-factory entry (`<slug>/host/app.ts` for a
// node backend, `<slug>/http/index.ts` for a mock), and whether it is laid out
// context-first (src/generator/typescript/layout.ts).
function deployableOf(entryPath: string): { root: string[]; contextFirst: boolean } {
  const segs = entryPath.split("/");
  return { root: segs.slice(0, -2), contextFirst: segs.at(-2) === "host" };
}

// Given the deployable's app-factory entry path, derive its schema module:
// the host's namespace of every context's tables.
export function schemaPathFor(entryPath: string): string {
  const { root, contextFirst } = deployableOf(entryPath);
  return [...root, contextFirst ? NODE_FILES.hostSchema : "db/schema.ts"].join("/");
}

// The deployable's `db/schema.ts`, or `undefined` when the emitter produced
// none: a backend with no database layer.  Keyed like `devStubEntryFor`, for
// the same reason.
export function schemaEntryFor(
  files: ReadonlyMap<string, string | Uint8Array>,
  entryPath: string,
): string | undefined {
  const path = schemaPathFor(entryPath);
  return files.has(`/${path}`) ? path : undefined;
}

// The deployable's `auth/dev-stub.ts` — same replacement rule as
// `schemaPathFor` — or `undefined` when the emitter produced none (an auth-less
// deployable).
//
// The presence check lives HERE, with the derivation, because the two disagree
// on spelling: the virtual fs is keyed by ABSOLUTE path ("/" + path, see the
// engine's `generatedFiles` and `harvestDeps`) while the entry path handed to
// `makeEntryStdin` is relative.  Split across the two call sites, a lookup with
// the relative key answers "absent" for a file that is right there and the
// registration silently never happens — the same shape of no-op this whole fix
// exists to remove.
export function devStubEntryFor(
  files: ReadonlyMap<string, string | Uint8Array>,
  entryPath: string,
): string | undefined {
  const { root, contextFirst } = deployableOf(entryPath);
  const path = [...root, contextFirst ? authFile("dev-stub") : "auth/dev-stub.ts"].join("/");
  return files.has(`/${path}`) ? path : undefined;
}

// The deployable's start-up sequence (`host/boot.ts`; a mock's `boot.ts`) —
// or `undefined` when the emitter produced none.  Keyed like
// `devStubEntryFor`, for the same reason.
export function bootEntryFor(
  files: ReadonlyMap<string, string | Uint8Array>,
  entryPath: string,
): string | undefined {
  const { root, contextFirst } = deployableOf(entryPath);
  const path = [...root, contextFirst ? NODE_FILES.hostBoot : "boot.ts"].join("/");
  return files.has(`/${path}`) ? path : undefined;
}

// Read the entry's nearest `tsconfig.json` and extract any
// `compilerOptions.paths` mappings as alias entries ready for the
// resolver.  The shadcn pack (and any future pack that uses the
// `@/*` convention) ships a tsconfig with `"@/*": ["./src/*"]`,
// pointing imports like `@/components/ui/button` at the file
// `<slug>/src/components/ui/button.tsx` in the virtual fs.
//
// Walks upward from the entry's directory, picks the first
// `tsconfig.json` it finds, and resolves every `paths` target
// against the tsconfig's directory + optional `baseUrl`.  Strips
// any leading `./` so the substituted paths match the keys we
// store in the virtual fs (relative, forward-slash).
//
// Comments inside the tsconfig are silently tolerated: many starter
// templates emit `// auto-generated`-style banners that JSON.parse
// would otherwise choke on.
export function harvestTsconfigPaths(
  files: Map<string, string>,
  entryPath: string,
): TsconfigAliasEntry[] {
  const segs = entryPath.split("/");
  let chosen: string | null = null;
  let chosenDir = "";
  for (let i = segs.length - 1; i >= 0; i--) {
    const candidate = [...segs.slice(0, i), "tsconfig.json"].join("/");
    if (files.has(candidate)) {
      chosen = candidate;
      chosenDir = segs.slice(0, i).join("/");
      break;
    }
  }
  if (!chosen) return [];

  const raw = files.get(chosen)!;
  // Strip `// line` comments so JSON.parse accepts the VS-Code-
  // flavoured tsconfigs many starter templates ship.  Block
  // `/* ... */` comments are NOT stripped — doing so naïvely would
  // misfire on `/*` substrings inside JSON strings (e.g. the
  // `"@/*": ["./src/*"]` paths every shadcn-style project has).
  // The `[^:]` lookbehind keeps `://` substrings (URLs) intact.
  const stripped = raw.replace(/(^|[^:])\/\/.*$/gm, "$1");
  let parsed: { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } };
  try {
    parsed = JSON.parse(stripped);
  } catch {
    return [];
  }
  const co = parsed.compilerOptions;
  if (!co || !co.paths) return [];

  // baseUrl resolves against the tsconfig's directory.  Most packs
  // ship `"baseUrl": "."`; some omit it.  Either way we collapse to
  // a virtual-fs-style forward-slash path with no leading `/`.
  const baseUrl = (co.baseUrl ?? ".").replace(/^\.\/?/, "");
  const baseDir = baseUrl
    ? joinVfsPath(chosenDir, baseUrl)
    : chosenDir;

  const out: TsconfigAliasEntry[] = [];
  for (const [pattern, rawTargets] of Object.entries(co.paths)) {
    const wildcardIdx = pattern.indexOf("*");
    const wildcard = wildcardIdx !== -1;
    // Reject patterns with a `*` mid-string (`foo*bar`) — neither
    // tsc nor any of our packs use them; matching them right would
    // need a regex and adds risk we don't want here.
    if (wildcard && wildcardIdx !== pattern.length - 1) continue;
    const prefix = wildcard ? pattern.slice(0, -1) : pattern;
    const targets: string[] = [];
    for (const target of rawTargets) {
      const trimmed = target.replace(/^\.\/?/, "");
      const targetWildcardIdx = trimmed.indexOf("*");
      // Skip targets whose wildcard placement disagrees with the
      // pattern's — same defensive reasoning as above.
      if (wildcard) {
        if (targetWildcardIdx !== trimmed.length - 1) continue;
        targets.push(joinVfsPath(baseDir, trimmed.slice(0, -1)) + "*");
      } else {
        if (targetWildcardIdx !== -1) continue;
        targets.push(joinVfsPath(baseDir, trimmed));
      }
    }
    if (targets.length > 0) out.push({ prefix, wildcard, targets });
  }
  // Longer prefixes match first — same tsc semantics, so a more
  // specific alias (`@app/api/*`) wins over a catch-all (`@app/*`).
  out.sort((a, b) => b.prefix.length - a.prefix.length);
  return out;
}

function joinVfsPath(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return `${a}/${b}`;
}

// The generator emits TS / TSX files but writes import specifiers
// with .js extensions (Node16 module style).  Virtual-fs keys are
// .ts / .tsx, so try both when resolving.  Used by the Node-side
// smoke to confirm the entry + schema exist before bundling.
export function resolveInFs(fs: Map<string, string>, candidate: string): string | undefined {
  if (fs.has(candidate)) return candidate;
  if (candidate.endsWith(".js")) {
    const ts = candidate.slice(0, -3) + ".ts";
    if (fs.has(ts)) return ts;
    const tsx = candidate.slice(0, -3) + ".tsx";
    if (fs.has(tsx)) return tsx;
  }
  if (fs.has(candidate + ".ts")) return candidate + ".ts";
  if (fs.has(candidate + ".tsx")) return candidate + ".tsx";
  if (fs.has(candidate + "/index.ts")) return candidate + "/index.ts";
  if (fs.has(candidate + "/index.tsx")) return candidate + "/index.tsx";
  return undefined;
}

// The tsconfig-alias matching rule: given a specifier and one alias
// entry, produce the candidate target paths (or null when the specifier
// doesn't match this alias).  Shared by the esbuild VFS plugin (which
// then resolves each candidate via its own FileSource probe) and by
// `applyTsconfigAlias` below — one source of truth for the "treat `@/x`
// as an alias, not a bare package" rule that the shadcn pack relies on.
export function aliasCandidates(spec: string, a: TsconfigAliasEntry): string[] | null {
  if (a.wildcard) {
    if (!spec.startsWith(a.prefix)) return null;
    const tail = spec.slice(a.prefix.length);
    return a.targets.map((t) => (t.endsWith("*") ? t.slice(0, -1) + tail : t));
  }
  return spec === a.prefix ? a.targets : null;
}

// Resolve a specifier through tsconfig `paths` aliases against a virtual
// fs, returning the resolved fs key or null.  The Node-side resolver
// counterpart to the esbuild plugin's in-build alias step.
export function applyTsconfigAlias(
  spec: string,
  aliases: TsconfigAliasEntry[],
  fs: Map<string, string>,
): string | null {
  for (const a of aliases) {
    const candidates = aliasCandidates(spec, a);
    if (!candidates) continue;
    for (const c of candidates) {
      const hit = resolveInFs(fs, c);
      if (hit) return hit;
    }
  }
  return null;
}
