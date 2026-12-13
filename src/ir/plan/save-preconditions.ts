// The save-time preconditions of an aggregate's UPDATE / DELETE: which of them
// guard which write, and which `token` field (if any) a write compares against
// its stored value.  The decision is one implementation, in
// `src/ir/util/save-preconditions.ts` (so `ir/enrich` can reach it without
// importing `ir/plan`); targets import it through this module, and
// `test/system/save-precondition-plan-census.test.ts` forbids any of them from
// reading `AggregateIR.savePreconditions` itself.

export {
  alwaysRefusedError,
  hasSavePreconditions,
  refusesAlways,
  type SaveWrite,
  savePreconditionsOf,
  savePreconditionTokenField,
  savePreconditionTokenFields,
} from "../util/save-preconditions.js";
