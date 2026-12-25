// The rules a client validates a request against before sending it.
//
// A frontend folds an aggregate's invariants, and an operation's
// preconditions, into its request schema or form validators so a request the
// server would refuse with a 422 is caught in the browser.  Only a rule that
// reads nothing but the request body can run there (`classifyForWire`); the
// rest stay on the server.  The Frontend Contract carries these lists on its
// create and operation entries, and the walker model answers them for a form,
// so both read them here and agree by construction.

import type {
  AggregateIR,
  ExprIR,
  InvariantIR,
  MessageIR,
  OperationIR,
  PayloadIR,
} from "../types/loom-ir.js";
import { classifyForWire } from "../util/invariant-classify.js";
import { createRequestRecord } from "./create-request.js";
import { membershipCreateRules } from "./membership-inputs.js";

/** One rule a client validates its request against. */
export interface WireInvariant {
  expr: ExprIR;
  guard?: ExprIR;
  message?: MessageIR;
}

/** The rules an operation's request is validated against: the aggregate's
 *  invariants and then the operation's `precondition`s, each kept when it
 *  reads only the operation's params. */
export function operationWireInvariants(
  agg: { readonly invariants: readonly InvariantIR[] } | undefined,
  op: OperationIR,
): WireInvariant[] {
  const available = new Set(op.params.map((p) => p.name));
  return wireRules([...(agg?.invariants ?? []), ...preconditionsOf(op)], available);
}

/** The rules an aggregate's create request is validated against: its
 *  invariants, and a membership's create preconditions, that read only the
 *  declared create record's fields, or none when its context declares no
 *  create record. */
export function createWireInvariants(
  payloads: readonly PayloadIR[],
  agg: AggregateIR,
): WireInvariant[] {
  const record = createRequestRecord(payloads, agg);
  if (!record) return [];
  const own = membershipCreateRules(agg).map((p) => ({
    expr: p.expr,
    source: p.source,
    message: p.message,
  }));
  return wireRules([...agg.invariants, ...own], new Set(record.fields.map((f) => f.name)));
}

function wireRules(
  invariants: readonly InvariantIR[],
  available: ReadonlySet<string>,
): WireInvariant[] {
  return invariants
    .filter((inv) => classifyForWire(inv, { available }))
    .map((inv) => ({
      expr: inv.expr,
      ...(inv.guard ? { guard: inv.guard } : {}),
      ...(inv.message ? { message: inv.message } : {}),
    }));
}

/** An operation's `precondition` statements, as the invariants a request is
 *  validated against. */
function preconditionsOf(op: OperationIR): InvariantIR[] {
  return op.statements.flatMap((s) =>
    s.kind === "precondition" ? [{ expr: s.expr, source: s.source, message: s.message }] : [],
  );
}

const WORD_LIST = /^\^\(([A-Za-z_]\w*(?:\|[A-Za-z_]\w*)*)\)\$$/;

/** The inputs a request's rules hold to one word of a fixed list, with the
 *  words: `<field>.matches("^(a|b)$")`.  A form offers them as a choice. */
export function wordChoices(
  rules: readonly { readonly expr: ExprIR }[],
): ReadonlyMap<string, readonly string[]> {
  return new Map(rules.flatMap((r) => wordList(r.expr)));
}

function wordList(e: ExprIR): [string, string[]][] {
  if (e.kind !== "method-call" || e.member !== "matches" || e.receiver.kind !== "ref") return [];
  const [arg] = e.args;
  if (arg?.kind !== "literal" || arg.lit !== "string") return [];
  const words = WORD_LIST.exec(arg.value)?.[1];
  return words === undefined ? [] : [[e.receiver.name, words.split("|")]];
}
