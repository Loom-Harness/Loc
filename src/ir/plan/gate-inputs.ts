// Whether the `requires` of a called thing still decides about the caller.
//
// A gate may read what the call hands it (`requires code == this.code`).  On the thing's
// own route the caller sends that value; a handler that fills it in itself
// (`d.unlock(d.code)`) answers the gate in the caller's place, so the gate says nothing
// about who is calling.  Such a gate counts only where every input it reads is the
// caller's own, handed on unchanged.

import { type ExprIR, exprUsesCurrentUser } from "../types/loom-ir.js";
import { isDerivedGate } from "../util/op-gates.js";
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
  /** The names a handler's record goes by in its body (`q` of `q.by`). */
  readonly record?: ReadonlySet<string>;
}

export type GateAnswer =
  | { readonly kind: "holds" }
  | { readonly kind: "none" }
  /** A gate reads `input`, and the handler fills it in. */
  | { readonly kind: "filled"; readonly input: string };

/** Whether the own gates of a called body decide about the caller.
 *
 *  One gate that asks who is calling is enough.  Without one (`requires true`, a gate on
 *  the row's state) every gate has to hold as it does on the thing's own route, so none
 *  may read a filled input. */
export function gatesDecide(statements: readonly GateFacts[], inputs: CallInputs): GateAnswer {
  const gates: { filled: string | undefined; asksCaller: boolean }[] = [];
  for (const s of statements) {
    if (isOwnGate(s) && s.expr)
      gates.push({
        filled: filledInput(s.expr, inputs),
        asksCaller: exprUsesCurrentUser(s.expr),
      });
  }
  if (gates.length === 0) return { kind: "none" };
  if (gates.some((g) => g.asksCaller && g.filled === undefined)) return { kind: "holds" };
  const filled = gates.find((g) => g.filled !== undefined)?.filled;
  return filled === undefined ? { kind: "holds" } : { kind: "filled", input: filled };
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
