// The row-level authorization fact: `rowScope`, `composeRowScope`,
// `authzTruth`, `systemAdmits`.  Backends read it here; the implementation is
// in `src/ir/util/row-scope.ts`, which enrichment also uses to store the
// composite it renders.

export * from "../util/row-scope.js";
