// Which generated modules may import what: one table, from an import to the
// kinds of module allowed to write it.  `TsOutputMap` refuses any other as it
// writes the file, because `tsc` cannot: nothing in one TypeScript project
// forbids an import.
//
// A rule guards the door its type leans on.  The kit's `wire` mark says "a
// serializer made this for its caller", which holds only while a serializer is
// the only module that can write it.

import { isGatesFile, isSerializerFile, isStoreFile, NODE_FILES, NODE_MODULES } from "./layout.js";
import { UNCONVERTED } from "./store-imports.js";

/** Modules that are not stores and keep the tables for good. */
const WIRING: ReadonlySet<string> = new Set([
  // They open the connection with the schema.
  NODE_FILES.hostIndex,
  NODE_FILES.seedCli,
  NODE_FILES.mikroConfig,
  // First-boot rows, written before anyone can call.
  NODE_FILES.seed,
]);

const base = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The kinds of module a rule can admit.  A module may be of several. */
const KINDS = {
  /** `*.store.ts`, `*.repository.ts`: reads and writes its rows. */
  store: isStoreFile,
  /** `*.wire.ts`, `record-wires.ts`: turns a row into an answer. */
  serializer: isSerializerFile,
  /** `*.gates.ts`: acts on an aggregate's row. */
  gates: isGatesFile,
  /** The tables, their barrels, and the row scopes stores filter by. */
  tables: (path) => ["read-scopes.ts", "schema.ts", "entities.ts"].includes(base(path)),
  /** Opens the connection, or writes before anyone can call. */
  wiring: (path) => WIRING.has(path),
  /** The generated project's own tests. */
  test: (path) => path.endsWith(".test.ts"),
  /** Still waits for its store. */
  unconverted: (path) => UNCONVERTED.some((u) => u.file.test(path)),
} as const satisfies Record<string, (path: string) => boolean>;

type ModuleKind = keyof typeof KINDS;

interface RestrictedImport {
  /** Whether a project path (no extension) is the module that declares the names. */
  readonly from: (module: string) => boolean;
  readonly names: readonly string[] | "*";
  /** `import type` is let through: it names nothing at run time. */
  readonly typesFree?: true;
  readonly only: readonly ModuleKind[];
  readonly why: string;
}

const kit =
  (file: keyof typeof NODE_MODULES) =>
  (module: string): boolean =>
    `~/${module}` === NODE_MODULES[file];

export const RESTRICTED_IMPORTS: readonly RestrictedImport[] = [
  {
    // A route that could write `wire(domainObject)` would answer it unmasked.
    from: kit("wire"),
    names: ["wire", "snapshot"],
    only: ["serializer"],
    why: "only a serializer module (`*.wire.ts`, `record-wires.ts`) marks a value as serialized",
  },
  {
    from: kit("store"),
    names: ["sqlOf"],
    only: ["store"],
    why: "only a store module (`*.store.ts`, `*.repository.ts`) opens the database handle",
  },
  {
    // Marks a row as busy until its act settles; `save` refuses it until then.
    from: kit("gate"),
    names: ["gatedAsync"],
    only: ["gates"],
    why: "only a gates module (`*.gates.ts`) acts on an aggregate's row",
  },
  {
    // The tables themselves, and the barrels that join each context's.  A type
    // import types the database handle in modules that only pass it on.
    from: (module) => /(^|\/)(schema|entities)$/.test(module),
    names: "*",
    typesFree: true,
    only: ["store", "tables", "wiring", "test", "unconverted"],
    why: "only a store module (`*.store.ts`, `*.repository.ts`) names a table",
  },
];

/** Every way a module reaches another by a relative specifier: `import … from`,
 *  `export … from`, and an inline `import("…")`. */
const REACHES = /(?:^(?:import|export)\s([^;"]*?)\sfrom\s|\bimport\()"(\.[^"]+)"/gm;

/** The project path the relative `specifier` names, read from the file `from`. */
function projectPath(from: string, specifier: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const step of specifier.split("/")) {
    if (step === "..") parts.pop();
    else if (step !== ".") parts.push(step);
  }
  return parts.join("/");
}

/** Throws when the module at `path` writes an import its kind may not.  Reads
 *  the finalized `text`, so a hand-written import line counts as a derived one
 *  does. */
export function assertAllowedImports(path: string, text: string): void {
  for (const [, clause, specifier] of text.matchAll(REACHES)) {
    const target = projectPath(path, specifier!);
    // A namespace, `export *` or inline import reaches every name.
    const named = /\{([^}]*)\}/.exec(clause ?? "")?.[1];
    const all = named?.split(",").map((n) => n.trim());
    for (const rule of RESTRICTED_IMPORTS) {
      if (!rule.from(target) || rule.only.some((kind) => KINDS[kind](path))) continue;
      if (rule.typesFree && /^type\s/.test(clause ?? "")) continue;
      const names = all
        ?.filter((n) => n !== "" && !(rule.typesFree && /^type\s/.test(n)))
        .map((n) => n.replace(/^type\s+/, "").split(/\s+as\s+/)[0]!);
      const hit = names ? names.find((n) => rule.names === "*" || rule.names.includes(n)) : "*";
      if (hit !== undefined)
        throw new Error(`internal: ${path} imports '${hit}' from '${target}': ${rule.why}`);
    }
  }
}
