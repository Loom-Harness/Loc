// The declared `command` / `query` record that states a derived route's
// request.
//
// The scaffold (`_handlers-shared.ts`) names each record after the handler
// that serves the route, and the IR reads it back by the same name, because a
// derived route keeps no link to the record lowering could follow:
//   - create    → `Create<Agg>`; an event-sourced aggregate's is its first
//                 `create` action, `<Verb><Agg>`;
//   - operation → `<Op><Agg>`, or `<Op>` alone for a multi-word operation
//                 whose short name is unambiguous (`AddLine`);
//   - destroy   → `Destroy<Agg>`;
//   - get-by-id → `Get<Agg>ById`.
// A context that declares no such record leaves the request undeclared.
// `test/macro/scaffold-record-names-census.test.ts` holds the two spellings
// together.

import { upperFirst } from "../../util/naming.js";
import { type OpIdTokens, opOperation } from "../../util/openapi-ids.js";
import type { AggregateIR, PayloadIR } from "../types/loom-ir.js";
import type { ApiOperationIR } from "./api-surface.js";
import { emitsRestCreate } from "./canonical-lifecycle.js";

export function declaredCreateCommandFor(
  payloads: readonly PayloadIR[],
  agg: AggregateIR,
): PayloadIR | undefined {
  // Only an aggregate that serves a create has a create record: the name
  // `Create<Agg>` alone is free for an author to use otherwise.
  if (!emitsRestCreate(agg)) return undefined;
  const name = createCommandName(agg);
  return payloads.find((p) => p.kind === "command" && p.name === name);
}

function createCommandName(agg: AggregateIR): string {
  const es = agg.persistedAs === "eventLog" ? agg.creates[0] : undefined;
  return `${es?.name ? upperFirst(es.name) : "Create"}${agg.name}`;
}

export function declaredOperationCommandFor(
  payloads: readonly PayloadIR[],
  agg: AggregateIR,
  opName: string,
): PayloadIR | undefined {
  const command = (name: string) => payloads.find((p) => p.kind === "command" && p.name === name);
  return (
    command(`${upperFirst(opName)}${agg.name}`) ?? shortOperationCommand(payloads, agg, opName)
  );
}

/** The record named by the operation alone.  The name says nothing of the
 *  aggregate, so it counts only with the record's own shape: the id, then the
 *  operation's parameters. */
function shortOperationCommand(
  payloads: readonly PayloadIR[],
  agg: AggregateIR,
  opName: string,
): PayloadIR | undefined {
  const op = agg.operations.find((o) => o.name === opName);
  if (!op || !/[a-z0-9][A-Z]|_[A-Za-z0-9]/.test(opName)) return undefined;
  const fields = ["id", ...op.params.map((p) => p.name)];
  return payloads.find(
    (p) =>
      p.kind === "command" &&
      p.name === upperFirst(opName) &&
      p.fields.length === fields.length &&
      p.fields.every((f, i) => f.name === fields[i]) &&
      p.fields[0]!.type.kind === "id" &&
      p.fields[0]!.type.targetName === agg.name,
  );
}

/** The name an operation goes by, as its declared record states it: `AddLine`
 *  for a short-named record, else `<Op><Agg>`. */
export function operationNameOf(
  payloads: readonly PayloadIR[],
  agg: AggregateIR,
  opName: string,
): string {
  return (
    declaredOperationCommandFor(payloads, agg, opName)?.name ?? `${upperFirst(opName)}${agg.name}`
  );
}

/** The operationId tokens of an operation's route, spelled as `operationNameOf`
 *  names it. */
export function operationIdOf(
  payloads: readonly PayloadIR[],
  agg: AggregateIR,
  opName: string,
): OpIdTokens {
  return operationNameOf(payloads, agg, opName) === upperFirst(opName)
    ? [opName]
    : opOperation(agg.name, opName);
}

/** The declared record carrying a derived operation's request, or undefined
 *  for a kind the scaffold declares none for (a find, a permission probe) or
 *  a context that declares none. */
export function declaredRequestFor(
  payloads: readonly PayloadIR[],
  aggs: readonly AggregateIR[],
  op: ApiOperationIR,
): PayloadIR | undefined {
  const agg = aggs.find((a) => a.name === op.aggregate);
  if (!agg) return undefined;
  const named = (kind: "command" | "query", name: string) =>
    payloads.find((p) => p.kind === kind && p.name === name);
  switch (op.kind) {
    case "create":
      return declaredCreateCommandFor(payloads, agg);
    case "operation":
      return op.operation
        ? declaredOperationCommandFor(payloads, agg, op.operation.name)
        : undefined;
    case "destroy":
      return named("command", `Destroy${agg.name}`);
    case "getById":
      return named("query", `Get${agg.name}ById`);
    case "find":
    case "gateProbe":
      return undefined;
  }
}
