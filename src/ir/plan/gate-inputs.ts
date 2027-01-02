// Whether the `requires` of a called thing decides about the caller of a handler.
//
// A gate decides where it asks who is calling (`currentUser`).  One that reads only what
// the call hands it (`requires code == this.code`) or the row's state does not: the
// handler picks the row and the values.  The same holds for a gate that compares the
// caller with an input the handler fills in itself (`n.claim(currentUser.id)`), so each
// input such a gate reads has to be the caller's own, handed on unchanged.
//
// `requires true` alone is the author's explicit word that the thing is open, where the
// thing has a route of its own.  Nobody outside reaches an `internal` operation or a
// handler without a route, so there it says nothing about who may call it.

import { type ExprIR, exprUsesCurrentUser } from "../types/loom-ir.js";
import { isDerivedGate } from "../util/op-gates.js";
import { foldConst } from "../util/row-scope.js";
import { walkExprDeep } from "../util/walk.js";

export interface GateFacts {
  kind: string;
  expr?: ExprIR;
  readGateOf?: string;
  maskWriteOf?: string;
  maskLookup?: true;
  calledOp?: string;
}

/** A `requires` the author wrote for the body, or a policy's write gate: a read gate
 *  enrichment puts on a handler authorizes the read, and a gate a mask or a called
 *  operation puts on it is not its own either (`isDerivedGate`). */
const isOwnGate = (s: GateFacts): boolean =>
  s.kind === "requires" && s.readGateOf === undefined && !isDerivedGate(s);

export const hasOwnGate = (statements: readonly GateFacts[]): boolean => statements.some(isOwnGate);

/** What a call hands the thing it calls. */
export interface CallInputs {
  /** The inputs the thing takes: parameters, or the fields of its record. */
  readonly takes: readonly string[];
  /** Those the caller sent and the handler hands on unchanged. */
  readonly fromCaller: ReadonlySet<string>;
  /** A caller reaches the thing on a route of its own. */
  readonly routed: boolean;
  /** The names a handler's record goes by in its body (`q` of `q.by`). */
  readonly record?: ReadonlySet<string>;
}

export type GateAnswer =
  | { readonly kind: "holds" }
  | { readonly kind: "none" }
  /** No gate asks who is calling. */
  | { readonly kind: "blind" }
  /** The gate that asks also reads `input`, and the handler fills it in. */
  | { readonly kind: "filled"; readonly input: string };

/** Whether the own gates of a called body decide about the caller. */
export function gatesDecide(statements: readonly GateFacts[], inputs: CallInputs): GateAnswer {
  const gates = statements.flatMap((s) => (isOwnGate(s) && s.expr ? [s.expr] : []));
  if (gates.length === 0) return { kind: "none" };
  if (inputs.routed && gates.every((g) => foldConst(g) === true)) return { kind: "holds" };
  const asking = gates.filter(exprUsesCurrentUser).map((g) => filledInput(g, inputs));
  if (asking.length === 0) return { kind: "blind" };
  const filled = asking.find((input) => input !== undefined);
  return filled === undefined || asking.includes(undefined)
    ? { kind: "holds" }
    : { kind: "filled", input: filled };
}

/** The first input `gate` reads that is not the caller's own.  A `let` stands for every
 *  input.  A field of the row stands for none: the gate of an operation runs before its
 *  body, and a create's sees no row (`loom.lifecycle-guard-unreadable`). */
function filledInput(gate: ExprIR, inputs: CallInputs): string | undefined {
  const reads = new Set<string>();
  const fieldOf = new Set<ExprIR>();
  const note = (name: string | undefined): void => {
    if (name !== undefined && inputs.takes.includes(name)) reads.add(name);
    else for (const t of inputs.takes) reads.add(t);
  };
  const isRecord = (e: ExprIR): boolean =>
    e.kind === "ref" && e.refKind === "param" && inputs.record?.has(e.name) === true;
  walkExprDeep(gate, (e) => {
    if (e.kind === "member" && isRecord(e.receiver)) {
      fieldOf.add(e.receiver);
      note(e.member);
    } else if (e.kind === "ref") {
      if (fieldOf.has(e)) return;
      if (isRecord(e) || e.refKind === "let") note(undefined);
      else if (e.refKind === "param") note(e.name);
    }
  });
  return [...reads].find((r) => !inputs.fromCaller.has(r));
}
