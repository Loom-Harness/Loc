// The C# face of the `checksVersion` fact (`src/ir/enrich/version-check.ts`).
//
// A repository whose row carries a guarded `version` counter exposes two
// `SaveAsync` overloads:
//
//   SaveAsync(aggregate, ct)                    — `handle`: the save is checked
//                                                 against the version this handle
//                                                 was loaded at;
//   SaveAsync(aggregate, expectedVersion, ct)   — `if-match`: checked against the
//                                                 version the caller names (the
//                                                 client's `If-Match`).
//
// Only an operation handler passes a version.  Nothing is ambient: a workflow or
// handler body that saves several rows never has one request-wide number applied
// to all of them.  The token stays last on both (CA1068); an aggregate with no
// guarded version has the first overload only.

import { rowVersionGuarded } from "../../../ir/enrich/version-check.js";
import { savePreconditionTokenField } from "../../../ir/plan/index.js";
import type { AggregateIR } from "../../../ir/types/loom-ir.js";
import { ROW_VERSION_PASCAL } from "../../../util/row-version.js";
import { CS_NAME } from "../cs-symbols.js";
import { csSentence } from "../wire-policy-cs.js";

/** True when the repository's writes take the version the client named: a
 *  guarded `version` counter, or the `token` field a save-time precondition
 *  compares against the stored row. */
function takesExpectedVersion(agg: AggregateIR): boolean {
  return rowVersionGuarded(agg) || savePreconditionTokenField(agg) !== undefined;
}

/** The parameters after the aggregate on the repository's one real `SaveAsync`
 *  — the version-taking overload for a guarded aggregate. */
export function saveParamsCs(agg: AggregateIR): string {
  return takesExpectedVersion(agg)
    ? "int? expectedVersion, CancellationToken cancellationToken = default"
    : "CancellationToken cancellationToken = default";
}

/** The `handle` overload a guarded aggregate's repository adds beside the real
 *  save: it delegates with no named version.  Empty for an unguarded one. */
export function handleSaveOverloadLines(agg: AggregateIR, bclTask: string): string[] {
  if (!takesExpectedVersion(agg)) return [];
  return [
    `    public ${bclTask} SaveAsync(${agg.name} aggregate, CancellationToken cancellationToken = default)`,
    "        => SaveAsync(aggregate, null, cancellationToken);",
    "",
  ];
}

/** The interface declaration(s) of the save: the `handle` overload always, the
 *  version-taking one for a guarded aggregate. */
export function saveInterfaceLines(agg: AggregateIR, bclTask: string): string[] {
  return [
    `    ${bclTask} SaveAsync(${agg.name} aggregate, CancellationToken cancellationToken = default);`,
    ...(takesExpectedVersion(agg)
      ? [`    ${bclTask} SaveAsync(${agg.name} aggregate, ${saveParamsCs(agg)});`]
      : []),
  ];
}

/** The parameters after the aggregate on the repository's one real
 *  `DeleteAsync`: the version the client named when a save-time precondition
 *  compares a `token` field against the stored row. */
export function deleteParamsCs(agg: AggregateIR): string {
  return savePreconditionTokenField(agg)
    ? "int? expectedVersion, CancellationToken cancellationToken = default"
    : "CancellationToken cancellationToken = default";
}

/** The `handle` overload a token-guarded delete adds beside the real one: it
 *  delegates with no named version.  Empty for any other aggregate. */
export function handleDeleteOverloadLines(agg: AggregateIR, bclTask: string): string[] {
  if (!savePreconditionTokenField(agg)) return [];
  return [
    `    public ${bclTask} DeleteAsync(${agg.name} aggregate, CancellationToken cancellationToken = default)`,
    "        => DeleteAsync(aggregate, null, cancellationToken);",
    "",
  ];
}

/** The interface declaration(s) of the delete: the `handle` overload always,
 *  the version-taking one for a token-guarded aggregate. */
export function deleteInterfaceLines(agg: AggregateIR, bclTask: string): string[] {
  return [
    `    ${bclTask} DeleteAsync(${agg.name} aggregate, CancellationToken cancellationToken = default);`,
    ...(savePreconditionTokenField(agg)
      ? [`    ${bclTask} DeleteAsync(${agg.name} aggregate, ${deleteParamsCs(agg)});`]
      : []),
  ];
}

/** The C# expression an `if-match` operation handler passes as the save's
 *  expected version: the client's `If-Match`, parsed once at the HTTP edge. */
export const IF_MATCH_EXPECTED_VERSION_CS = `${CS_NAME.RequestContext}.Current?.ExpectedVersion`;

/** The in-memory `If-Match` precondition on a loaded row: the client's tag
 *  (when it sent one) must equal the version of `loaded`, else the exception a
 *  stale save throws, so the same filter arm answers 409. */
export function ifMatchStaleCheckCs(
  aggName: string,
  loaded: string,
  usingDapper: boolean | undefined,
): string {
  const stale = usingDapper
    ? `new ConcurrencyConflictException(${JSON.stringify(aggName)}, ${loaded}.Id.Value)`
    : `new Microsoft.EntityFrameworkCore.DbUpdateConcurrencyException(${csSentence("version-conflict", `${aggName} {${loaded}.Id.Value}`)})`;
  return (
    `        if (${IF_MATCH_EXPECTED_VERSION_CS} is int __expectedVersion && __expectedVersion != ${loaded}.${ROW_VERSION_PASCAL})\n` +
    `            throw ${stale};\n`
  );
}
