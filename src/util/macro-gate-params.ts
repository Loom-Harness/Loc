// The stdlib macros that take a `requires: <Policy>` argument.  A diagnostic
// about an ungated member a macro wrote may only tell the author to pass one for
// these; `src/ir/` cannot read the macro registry, so the names live here and
// `test/macro/macro-gate-params.test.ts` holds them to the registry.
export const MACROS_WITH_REQUIRES_PARAM: ReadonlySet<string> = new Set([
  "crud",
  "softDelete",
  "softDeleteByDefault",
  "getHandler",
  "pagedHandler",
]);
