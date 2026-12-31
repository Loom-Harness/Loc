// The import header of an emitted repository.  Its body writes every name another
// module declares as a reference, so what it imports follows from its text; the
// slots only give the imports a stable order.

import { tsImportSlot } from "../_imports/ts.js";
import { aggregateBaseModule, aggregateModule, barrel, NODE_MODULES } from "./layout.js";
import { repoPortImportSlot } from "./repository-port-builder.js";

export const repositoryHeader = (agg: { readonly name: string }): string[] => [
  "// Auto-generated.  Do not edit by hand.",
  tsImportSlot("decimal.js"),
  // The port this repository implements.
  repoPortImportSlot(),
  tsImportSlot("drizzle-orm/node-postgres"),
  tsImportSlot("drizzle-orm/pg-core"),
  tsImportSlot("drizzle-orm"),
  tsImportSlot("@mikro-orm/core"),
  tsImportSlot(barrel("schema")),
  tsImportSlot(barrel("read-scopes")),
  tsImportSlot(barrel("entities")),
  tsImportSlot(aggregateModule(agg.name)),
  // Where a hand-written aggregate keeps its drain.
  tsImportSlot(aggregateBaseModule(agg.name)),
  tsImportSlot(barrel("value-objects")),
  tsImportSlot(barrel("ids")),
  tsImportSlot(barrel("events")),
  tsImportSlot(NODE_MODULES.errors),
  tsImportSlot(NODE_MODULES.auditStamp),
];
