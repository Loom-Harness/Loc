// The reads of a body that widen past the tenant and stand after a write of
// their own transaction (docs/tenancy.md → "`ignoring` and the tenant filter").
//
// An `ignoring tenantOwned` (or `ignoring *`) read sees committed rows only.
// Before the transaction's first write any statement in it does; after one, the
// answer would hold the body's own uncommitted rows on one backend and not on
// another.  So the read comes first, and one that comes later is refused.
//
// A write is what changes an aggregate's row: a create, a call of an operation,
// a `remove`, or a `send` whose handler does one of these in the sender's
// transaction.  Where the row is flushed is the backend's own matter, so the
// place it is WRITTEN in the body counts, not the save at the body's end.  An
// `emit` is none: whoever hears it runs in a transaction of its own, after this
// one has committed.  Nor is an assignment to the workflow's own state, which is
// saved after the body.
//
// The path is followed through the domain services the body calls, the handlers
// it sends to, and a second round of a loop.

import type { BoundedContextIR, CreateIR, ExprIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { projectionSourceAggregate } from "../util/projection-source.js";
import { walkExprDeep, walkStmtExprsDeep, walkWorkflowStmtOwnExprsDeep } from "../util/walk.js";
import { handlerFor } from "./command-bus.js";
import { readsAcrossTenants } from "./cross-tenant-writes.js";
import { lookupOp } from "./operation-lookup.js";
import type { SendIR } from "./workflow-sends.js";

/** A body as the rule reads it: its statements, then the value it answers. */
export interface OrderedBody {
  readonly statements: readonly WorkflowStmtIR[];
  readonly returnValue?: ExprIR;
}

export interface LateWidenedRead {
  /** The aggregate whose rows of every tenant are read. */
  readonly aggName: string;
  /** The write before it, as written: `send CloseJob`, `Job.create(…)`. */
  readonly after: string;
  /** The calls that lead to the read, outermost first; empty for one the body
   *  makes itself. */
  readonly via: readonly string[];
  /** The body's own statement that reads, or whose call leads to the read. */
  readonly at: WorkflowStmtIR["origin"];
  /** The write comes later in the text: an earlier round of a loop made it. */
  readonly loop: boolean;
}

/** What the rule needs around a body. */
export interface WriteOrderWorld {
  /** Every context a send can reach. */
  readonly contexts: readonly BoundedContextIR[];
  /** Whether the context of this name keeps its state in the body's own database:
   *  a handler there stands in the body's transaction, also when a send to another
   *  database lies between them. */
  readonly shares: (context: string) => boolean;
}

/** The first write so far; undefined before it. */
type Written = { readonly what: string; readonly round: number } | undefined;

interface Frame {
  readonly ctx: BoundedContextIR;
  readonly via: readonly string[];
  /** It stands in the body's own transaction, not in one on another database. */
  readonly here: boolean;
  /** The handlers being followed, so that a cycle of sends ends. */
  readonly active: ReadonlySet<object>;
}

/** The late widened reads of `body`, each place once, in the order they run. */
export function lateWidenedReads(
  body: OrderedBody,
  ctx: BoundedContextIR,
  world: WriteOrderWorld,
): LateWidenedRead[] {
  const found = new Map<string, LateWidenedRead>();
  let round = 0;
  let site: WorkflowStmtIR["origin"];

  const read = (aggName: string, written: Written, at: Frame): void => {
    if (!written || !at.here) return;
    const key = [aggName, ...at.via].join(" ");
    if (found.has(key)) return;
    found.set(key, {
      aggName,
      after: written.what,
      via: at.via,
      at: site,
      loop: written.round < round,
    });
  };

  const write = (what: string, written: Written, at: Frame): Written =>
    written ?? (at.here ? { what, round } : undefined);

  const inExpr = (e: ExprIR, written: Written, at: Frame): void => {
    if (e.kind !== "call") return;
    if (e.callKind === "repo-read") {
      const r = e.repoRead;
      const stance = {
        own: [r, r.key, r.bypassRead],
        method: r.method,
        retrievalName: r.retrievalName,
      };
      if (readsAcrossTenants(at.ctx, r.aggregate, stance)) read(r.aggregate, written, at);
    } else if (e.callKind === "domain-service" && e.serviceRef) {
      service(e.serviceRef.service, e.serviceRef.op, written, at);
    }
  };

  /** A domain service changes nothing, so it reads at one point of the order. */
  const service = (name: string, op: string, written: Written, at: Frame): void => {
    const operation = at.ctx.domainServices
      .find((s) => s.name === name)
      ?.operations.find((o) => o.name === op);
    if (!operation || at.active.has(operation)) return;
    const inside: Frame = {
      ctx: at.ctx,
      here: at.here,
      via: [...at.via, `${name}.${op}`],
      active: new Set([...at.active, operation]),
    };
    for (const st of operation.body) {
      walkStmtExprsDeep(st, (e) => {
        // A bare call names a sibling operation of the same service.
        if (e.kind === "call" && e.callKind === "free") service(name, e.name, written, inside);
        else inExpr(e, written, inside);
      });
    }
  };

  const block = (stmts: readonly WorkflowStmtIR[], written: Written, at: Frame): Written => {
    let w = written;
    for (const s of stmts) {
      if (at.via.length === 0) site = s.origin;
      w = STMT[s.kind](s as never, w, at);
    }
    return w;
  };

  /** Branches start from one point; after them the body has written when one of
   *  those that go on has. */
  const branches = (
    bodies: readonly (readonly WorkflowStmtIR[])[],
    written: Written,
    at: Frame,
  ): Written => {
    let after = written;
    for (const b of bodies) {
      const w = block(b, written, at);
      const last = b.at(-1)?.kind;
      if (last !== "fail" && last !== "not-found") after ??= w;
    }
    return after;
  };

  const send = (s: SendIR, written: Written, at: Frame): Written => {
    const here = world.shares(s.context);
    const target = world.contexts.find((c) => c.name === s.context);
    const handler = target && handlerFor(target, s.record);
    const callee = target && handler && calleeOf(target, handler.handler);
    // Nothing to follow: it may write.
    if (!callee) return write(`send ${s.record}`, written, { ...at, here });
    if (at.active.has(callee)) return written;
    const inside: Frame = {
      ctx: target,
      here,
      via: [...at.via, `send ${s.record}`],
      active: new Set([...at.active, callee]),
    };
    const after = body_(callee, written, inside);
    if (written || handler.kind !== "command") return written;
    if (after) return { what: `send ${s.record}`, round };
    return "extern" in callee && callee.extern
      ? write(`send ${s.record}`, written, inside)
      : undefined;
  };

  const body_ = (b: OrderedBody, written: Written, at: Frame): Written => {
    const after = block(b.statements, written, at);
    if (b.returnValue && at.via.length === 0) site = b.returnValue.origin;
    if (b.returnValue) walkExprDeep(b.returnValue, (e) => inExpr(e, after, at));
    return after;
  };

  /** What one statement reads, then writes; a `Record` so that a new kind has to
   *  say.  Each first reads what its own expressions read. */
  type Step<K extends WorkflowStmtIR["kind"]> = (
    s: Extract<WorkflowStmtIR, { kind: K }>,
    written: Written,
    at: Frame,
  ) => Written;
  /** The reads of a statement's own expressions, and the operation one calls. */
  const plain = (s: WorkflowStmtIR, written: Written, at: Frame): Written => {
    let after = written;
    walkWorkflowStmtOwnExprsDeep(s, (e) => {
      inExpr(e, written, at);
      if (e.kind !== "method-call" || e.receiverType.kind !== "entity") return;
      const agg = e.receiverType.name;
      if (lookupOp(at.ctx, agg, e.member)) after = write(`${agg}.${e.member}()`, after, at);
    });
    return after;
  };
  const STMT: { [K in WorkflowStmtIR["kind"]]: Step<K> } = {
    precondition: plain,
    requires: plain,
    emit: plain,
    assign: plain,
    "expr-let": plain,
    "history-let": plain,
    "event-stream-let": plain,
    "instance-let": plain,
    "resource-call": plain,
    "domain-service-call": plain,
    fail: plain,
    "not-found": plain,
    "repo-let": (s, before, at) => {
      const written = plain(s, before, at);
      const stance = {
        own: [s.key, s.bypassRead],
        method: s.method,
        retrievalName: s.retrievalName,
      };
      if (readsAcrossTenants(at.ctx, s.aggName, stance)) read(s.aggName, written, at);
      return written;
    },
    "repo-run": (s, before, at) => {
      const written = plain(s, before, at);
      const stance = { own: [s], retrievalName: s.retrievalName };
      if (readsAcrossTenants(at.ctx, s.aggName, stance)) read(s.aggName, written, at);
      return written;
    },
    "projection-let": (s, before, at) => {
      const written = plain(s, before, at);
      const p = at.ctx.projections.find((x) => x.name === s.projectionName);
      const source = p && projectionSourceAggregate(p, at.ctx, world.contexts);
      if (source && readsAcrossTenants(source.ctx, source.agg.name, { own: [p.query!] }))
        read(source.agg.name, written, at);
      return written;
    },
    "factory-let": (s, before, at) => {
      const written = plain(s, before, at);
      return write(`${s.aggName}.create(…)`, written, at);
    },
    "op-call": (s, before, at) => {
      const written = plain(s, before, at);
      return write(`${s.aggName}.${s.op}()`, written, at);
    },
    "repo-delete": (s, before, at) => {
      const written = plain(s, before, at);
      return write(`${s.aggName}.remove(…)`, written, at);
    },
    send: (s, before, at) => {
      const written = plain(s, before, at);
      return send(s, written, at);
    },
    "for-each": (s, before, at) => {
      const written = plain(s, before, at);
      const after = block(s.body, written, at);
      if (after && !written) {
        round += 1;
        block(s.body, after, at);
        round -= 1;
      }
      return after;
    },
    "if-let": (s, before, at) => {
      const written = plain(s, before, at);
      const stance = {
        own: [s.key, s.bypassRead],
        method: s.findMethod,
        retrievalName: s.retrievalName,
      };
      if (s.op !== "bound" && readsAcrossTenants(at.ctx, s.aggName, stance))
        read(s.aggName, written, at);
      return branches([s.thenBody, s.elseBody ?? []], written, at);
    },
    if: (s, before, at) => {
      const written = plain(s, before, at);
      return branches([s.thenBody, s.elseBody ?? []], written, at);
    },
    "variant-match": (s, before, at) => {
      const written = plain(s, before, at);
      return branches([...s.arms.map((a) => a.body), s.elseBody ?? []], written, at);
    },
    "with-tenant": (s, before, at) => {
      const written = plain(s, before, at);
      return block(s.body, written, at);
    },
    "with-user": (s, before, at) => {
      const written = plain(s, before, at);
      return block(s.body, written, at);
    },
  };

  body_(body, undefined, { ctx, here: true, via: [], active: new Set([body]) });
  return [...found.values()];
}

/** The body that catches a sent record. */
function calleeOf(
  ctx: BoundedContextIR,
  ref: NonNullable<ReturnType<typeof handlerFor>>["handler"],
): (OrderedBody & { readonly extern?: boolean }) | undefined {
  switch (ref.form) {
    case "commandHandler":
      return ctx.commandHandlers.find((h) => h.name === ref.name);
    case "queryHandler":
      return ctx.queryHandlers.find((h) => h.name === ref.name);
    case "workflow-create":
      return ctx.workflows
        .find((w) => w.name === ref.workflow)
        ?.creates.find((c: CreateIR) => (c.name ?? "create") === ref.name);
  }
}
