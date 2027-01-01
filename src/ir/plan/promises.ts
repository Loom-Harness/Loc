// The promise register: the guarantees generated code makes to an author, each
// with the conformance probe kinds that prove it.
//
// One typed source.  `docs/promises.md` is rendered from it
// (`src/system/promises-doc.ts`), `ddd conform` names the broken promise in a
// failure, and `ddd verify` shows each promise a model uses as a built-in
// requirement.  A promise no probe proves yet is `unproved`: it is listed, it
// carries an expiring fence, and it never fails a verdict.

import type { BoundedContextIR } from "../types/context.js";
import type { LoomModel } from "../types/model.js";
import { allAggregates, allContexts, operationIsGuarded } from "../types/queries.js";
import { fieldMask } from "../util/mask-of.js";

/** The kind of model rule a conformance probe tests. */
export type ProbeRuleKind =
  | "authn"
  | "tenancy"
  | "reference"
  | "requires"
  | "deny-by-default"
  | "invariant"
  | "mask"
  | "concurrency"
  | "merge-patch";

export type PromiseId =
  | "P-1"
  | "P-2"
  | "P-3"
  | "P-4"
  | "P-5"
  | "P-6"
  | "P-7"
  | "P-8"
  | "P-9"
  | "P-10";

/** Parked work: the census fails an entry past `reviewUntil`, or one parked
 *  more than `MAX_FENCE_DAYS` out. */
export interface PromiseFence {
  readonly deferred: string;
  readonly reviewUntil: string;
  readonly blockedBy?: string;
}

export interface PromiseDef {
  readonly id: PromiseId;
  /** The short name a failure shows: `FAIL P-2 Gates hold`. */
  readonly name: string;
  readonly statement: string;
  /** The probe rule kinds that prove it; empty while `fence` is set. */
  readonly ruleKinds: readonly ProbeRuleKind[];
  /** What holds and proves it again, under the generated code. */
  readonly secondProof?: string;
  /** Set exactly when no probe proves the promise yet. */
  readonly fence?: PromiseFence;
  /** The model declares something this promise governs. */
  readonly usedBy: (loom: LoomModel) => boolean;
}

/** The longest a fence may be parked ahead. */
export const MAX_FENCE_DAYS = 180;

const anyContext = (loom: LoomModel, f: (c: BoundedContextIR) => boolean): boolean =>
  allContexts(loom).some(f);

const hasTenancy = (loom: LoomModel): boolean => loom.systems.some((s) => s.tenancies.length > 0);

export const PROMISES: readonly PromiseDef[] = [
  {
    id: "P-1",
    name: "Visibility law",
    statement:
      "A principal only sees rows inside the tenant floor, through every entry; writes obey the mirror; only a share or an anchored cross-tenant allowance adds a row; deny wins; an absent claim never admits.",
    ruleKinds: ["tenancy", "reference"],
    secondProof:
      "with [`rowSecurity: on`](tenancy.md#row-level-security--rowsecurity-on) the database holds the tenant floor too: the same probes find nothing in a server whose tenant filter was taken out",
    usedBy: hasTenancy,
  },
  {
    id: "P-2",
    name: "Gates hold",
    statement:
      "Every declared gate is evaluated for every principal that reaches the entry; the system principal is admitted only if `isSystem` alone satisfies the gate.",
    ruleKinds: ["requires", "deny-by-default"],
    usedBy: (loom) =>
      loom.systems.some((s) => s.deployables.some((d) => d.auth?.required)) ||
      anyContext(
        loom,
        (c) =>
          c.policyReadGates.length > 0 ||
          c.policyWriteGates.length > 0 ||
          c.aggregates.some((a) =>
            [...a.operations, ...a.creates, ...a.destroys].some(operationIsGuarded),
          ),
      ),
  },
  {
    id: "P-3",
    name: "Masks hold",
    statement:
      "A `mask unless`, `internal` or `secret` value never reaches a refused principal, on any path that carries it.  Whether a call is refused, and with which declared error, may still depend on one.",
    ruleKinds: ["mask"],
    usedBy: (loom) => allAggregates(loom).some((a) => a.fields.some((f) => !!fieldMask(f))),
  },
  {
    id: "P-4",
    name: "Sign-in and membership",
    statement:
      "No non-public entry answers without a valid credential for this deployable: forged, expired and other-audience tokens are refused.",
    ruleKinds: ["authn"],
    usedBy: (loom) => loom.systems.some((s) => !!s.user),
  },
  {
    id: "P-5",
    name: "Rules hold on every write",
    statement:
      "No write path stores a value that a declared invariant, validation or record rule refuses.",
    ruleKinds: ["invariant"],
    usedBy: (loom) =>
      allAggregates(loom).some(
        (a) => a.invariants.length > 0 || a.parts.some((p) => p.invariants.length > 0),
      ),
  },
  {
    id: "P-6",
    name: "Nothing kept on failure",
    statement:
      "A failed unit of work or a declared error keeps no row, outbox entry, event or audit record; undos run newest first.",
    ruleKinds: [],
    fence: {
      deferred: "needs fault injection (`settle`) before a probe can fail a step position",
      reviewUntil: "2027-03-31",
    },
    usedBy: () => true,
  },
  {
    id: "P-7",
    name: "No work silently lost",
    statement:
      "A failure is answered as a failure, or the work is kept, retried and visible; it is never success-and-dropped.",
    ruleKinds: [],
    fence: {
      deferred: "needs an emulated outside API the probe can fail, slow down or corrupt",
      reviewUntil: "2027-03-31",
    },
    usedBy: () => true,
  },
  {
    id: "P-8",
    name: "Exactly once",
    statement:
      "Outbox commands, durable listeners, cron ticks and timer fan-outs take effect exactly once under redelivery, crash, broker resend and replicas.",
    ruleKinds: [],
    fence: {
      deferred: "needs `settle` plus fault injection, and the eventing rebuild for ticks",
      reviewUntil: "2027-03-31",
    },
    usedBy: () => true,
  },
  {
    id: "P-9",
    name: "Refusals reveal nothing",
    statement:
      "A refused request answers the same whether or not the row exists, whatever its version and state, and changes nothing.",
    // Proved by the foreign-row tenancy probe, which names this promise itself.
    ruleKinds: [],
    usedBy: hasTenancy,
  },
  {
    id: "P-10",
    name: "Same verdict everywhere",
    statement:
      "Every backend and persistence adapter reaches the same verdict on every promise, judged against the plan as reference.",
    ruleKinds: [],
    fence: {
      deferred:
        "a rule over the other promises' results across backends; needs the per-backend gate legs",
      reviewUntil: "2027-03-31",
    },
    usedBy: () => true,
  },
];

const byId = new Map<PromiseId, PromiseDef>(PROMISES.map((p) => [p.id, p]));

export function promiseDef(id: PromiseId): PromiseDef {
  return byId.get(id)!;
}

/** Whether a probe proves the promise: it names it itself, or its rule kind
 *  does.  A promise with no fence is proved. */
export const isProved = (p: PromiseDef): boolean => p.fence === undefined;

/** The promise a probe rule kind proves; `null` for the oracle kinds the owner
 *  made binding beyond the register (optimistic concurrency, merge-patch). */
export const PROMISE_OF_RULE_KIND: Readonly<Record<ProbeRuleKind, PromiseId | null>> = {
  authn: "P-4",
  tenancy: "P-1",
  reference: "P-1",
  requires: "P-2",
  "deny-by-default": "P-2",
  invariant: "P-5",
  mask: "P-3",
  concurrency: null,
  "merge-patch": null,
};

/** Every promise the model uses, in register order.  Unproved promises are
 *  always listed: they apply to every model and are reported, never judged. */
export function promisesUsed(loom: LoomModel): readonly PromiseDef[] {
  return PROMISES.filter((p) => !isProved(p) || p.usedBy(loom));
}
