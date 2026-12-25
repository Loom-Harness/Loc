// The declared `command` / `query` record that states a derived route's
// request.
//
// The scaffold (`_handlers-shared.ts`) names each record after the handler
// that serves the route, and the IR reads it back by the same name, because a
// derived route keeps no link to the record lowering could follow:
//   - create    → `Create<Agg>`; an event-sourced aggregate's is its first
//                 `create` action, `<Verb><Agg>`;
//   - operation → `<Op><Agg>`;
//   - destroy   → `Destroy<Agg>`;
//   - get-by-id → `Get<Agg>ById`.
// A context that declares no such record leaves the request undeclared.
// `test/macro/scaffold-record-names-census.test.ts` holds the two spellings
// together.

import { upperFirst } from "../../util/naming.js";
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
  const name = `${upperFirst(opName)}${agg.name}`;
  return payloads.find((p) => p.kind === "command" && p.name === name);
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
