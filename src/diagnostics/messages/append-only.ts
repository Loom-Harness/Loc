// The `append-only` family of the diagnostic-message catalog: a write path Loom authors that reaches an aggregate whose save precondition refuses that write always.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

/** The code first-segments this family owns. */
export const segments = ["append"] as const;

export const messages = {
  // ----------------------------------------------------------------------
  // src/ir/validate/checks/append-only-checks.ts
  // ----------------------------------------------------------------------
  "loom.append-only-write#operation": (p: { aggregate: unknown; operation: unknown }) =>
    `${p.aggregate}: operation '${p.operation}' changes the aggregate, but a save precondition on its update is the constant \`false\` (\`appendOnly\`), so the write is refused for every row. Remove the operation, or the capability; \`with crudish\` synthesises an \`update\` operation and a destroy, so declare \`create\` by hand instead.`,
  "loom.append-only-write#destroy": (p: { aggregate: unknown; operation: unknown }) =>
    `${p.aggregate}: destroy '${p.operation}' deletes the aggregate, but a save precondition on its delete is the constant \`false\` (\`appendOnly\`), so the delete is refused for every row. Remove the destroy, or the capability; \`with crudish\` synthesises one.`,
  "loom.append-only-write#remove": (p: { aggregate: unknown; body: unknown }) =>
    `${p.body}: removes a '${p.aggregate}' row, but a save precondition on its delete is the constant \`false\` (\`appendOnly\`), so the delete is refused for every row.`,
};
