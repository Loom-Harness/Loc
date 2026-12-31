// The built-in capabilities the compiler knows by name.
//
// Applying a capability writes its members and leaves its name on the aggregate.
// Most behaviour comes from the members, and such a capability can be written out.
// For the ones below something also asks for the name, so the members alone would
// mean less: `unfold` refuses them.
//
// `test/system/name-bound-capabilities.test.ts` derives this list from the places
// that read a name, and fails when the two differ.

/** What Loom knows only by the capability's name, as the refusal says it. */
export const NAME_BOUND_CAPABILITIES: Readonly<Record<string, string>> = {
  attributed: "which fields say who wrote the row",
  optimisticallyConcurrent: "that a write checks the row's version",
  shareable: "which aggregates can be shared",
  softDeletable: "which rows count as deleted",
  tenantOwned: "which aggregates are tenant data",
  tenantRegistry: "which aggregate lists the tenants",
  timestamped: "which fields say when the row was written",
};
