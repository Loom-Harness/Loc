// Where each target keeps its system tables (the outbox, the inbox, timer
// claims, the migration ledger, …) — the per-target input to the plan fact
// `systemTablesOf` (`src/ir/plan/system-tables.ts`), which turns it into table
// names and schemas.  A record over every platform, so a new platform states
// its placement.
//
//   deployableSchema — in a schema named after the deployable, under `__`
//                      names, so several deployables share one database;
//   frozen           — unqualified in `public` under the reserved `_` names,
//                      the ledger the target's framework keeps.

import type { Platform } from "../ir/types/loom-ir.js";

export type SystemTablePlacement = "deployableSchema" | "frozen";

export const SYSTEM_TABLE_PLACEMENT: Readonly<Record<Platform, SystemTablePlacement>> = {
  node: "deployableSchema",
  python: "frozen",
  dotnet: "frozen",
  java: "frozen",
  elixir: "frozen",
  web: "frozen",
  feliz: "frozen",
  flutter: "frozen",
  gateway: "frozen",
  mock: "frozen",
};
