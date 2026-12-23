// Which generated modules may name a table.  The tables (`schema.ts`, and
// MikroORM's `entities.ts`) belong to the stores; `TsOutputMap` refuses their
// import anywhere else, so a route, a workflow or a projection cannot query past
// a store's row scope.  An `import type` names no table at run time and is let
// through: it types the database handle in modules that only pass it on.

import { isStoreFile, NODE_FILES } from "./layout.js";

const base = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** Modules that are not stores and keep the tables for good. */
const WIRING: ReadonlySet<string> = new Set([
  // They open the connection with the schema.
  NODE_FILES.hostIndex,
  NODE_FILES.seedCli,
  NODE_FILES.mikroConfig,
  // First-boot rows, written before anyone can call.
  NODE_FILES.seed,
]);

/** Modules that still query beside a store, each waiting for the store that
 *  takes its rows (#7878).  The list only shrinks: an entry no generated app
 *  needs fails `store-imports-census.test.ts`. */
export const UNCONVERTED: readonly { readonly file: RegExp; readonly rows: string }[] = [
  { file: /^host\/projections\.ts$/, rows: "folded projection rows" },
  { file: /^host\/query-projections\.ts$/, rows: "a query-time projection's sources" },
  { file: /^host\/workflows\.ts$/, rows: "workflow instances and the outbox" },
  { file: /^host\/boot\.ts$/, rows: "the tenant registry" },
  { file: /^host\/app\.ts$/, rows: "memberships" },
  { file: /(^|\/)([\w-]+\.)?routes\.ts$/, rows: "audit and provenance history" },
  { file: /\/dispatch\.ts$/, rows: "audit and provenance history" },
];

/** The tables themselves, and the barrels that join each context's. */
export function isTableModule(projectPath: string): boolean {
  return /(^|\/)(schema|entities)$/.test(projectPath);
}

export function mayNameTables(path: string): boolean {
  return (
    isStoreFile(path) ||
    WIRING.has(path) ||
    // The row scopes stores filter by, and the generated project's own tests.
    ["read-scopes.ts", "schema.ts", "entities.ts"].includes(base(path)) ||
    path.endsWith(".test.ts") ||
    UNCONVERTED.some((u) => u.file.test(path))
  );
}
