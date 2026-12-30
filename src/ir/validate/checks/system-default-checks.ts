// `loom.default-reads-no-user`: a row or a command gets a default that reads a claim
// where nobody is signed in.
//
// `owner: string = currentUser.id` takes its value from the caller.  An event reactor runs
// as the system principal, which carries no claim but its tenant, so the default would
// store the empty value of the type (`""`, `0`) in a field that reads as filled.  The same
// holds under `with currentUser = …`: the cause of an event is known by its id, role and
// permissions alone, and a service principal carries no more than these.
//
// Judged where the default fills in: the record a reactor sends, a `create` that the
// record's handler runs, a contained part that an operation or a `create` it runs builds,
// and a row that an observer of what the handler writes appends.
// A `seed` row is created before any request, so there a default may not read the user at
// all.

import { diagMessage } from "../../../diagnostics/messages.js";
import { createInputFields } from "../../enrich/wire-projection.js";
import { statementsRunBy } from "../../plan/called-operations.js";
import { createBodyEffect } from "../../plan/create-body.js";
import { observerAppends } from "../../plan/observers.js";
import { principalCopy } from "../../plan/principal-copy.js";
import { sentBody } from "../../plan/route-handler.js";
import {
  type AggregateIR,
  type BoundedContextIR,
  type ExprIR,
  exprUsesCurrentUser,
  type FieldIR,
  type ObserveEventIR,
  type StmtIR,
  type SystemIR,
  type WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { type Body, eachContextBody, entryName } from "../../util/bodies.js";
import { canonicalCreate } from "../../util/canonical-lifecycle.js";
import { absentClaimOf, type ValueReader } from "../../util/row-scope.js";
import { stampedFields } from "../../util/stamped-fields.js";
import { walkStmtExprsDeep, walkWorkflowStmtChildren } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import type { ReactorReach } from "./reactor-principal-checks.js";

type Defaulted = FieldIR & { default: ExprIR };

/** The fields of a new `agg` row that `named` leaves to their default. */
function defaultedFields(agg: AggregateIR, named: readonly { name: string }[]): Defaulted[] {
  // An event-sourced row is folded from its events, which carry their own values.
  if (agg.persistedAs === "eventLog") return [];
  const given = new Set([...named.map((n) => n.name), ...stampedFields(agg)]);
  if (canonicalCreate(agg)) for (const t of createBodyEffect(agg, []).targets) given.add(t);
  return createInputFields(agg).filter(
    (f): f is Defaulted => f.default !== undefined && !given.has(f.name),
  );
}

/** Who runs a statement; `undefined` is a signed-in caller, who carries every claim. */
type Runner = (ValueReader & { readonly who: string }) | undefined;

const OBSERVED: Partial<Record<WorkflowStmtIR["kind"], ObserveEventIR>> = {
  "factory-let": "create",
  "op-call": "update",
  "repo-delete": "delete",
};

/** The aggregate code `s` runs, with that of every operation it calls. */
function runBy(
  agg: AggregateIR,
  s: WorkflowStmtIR,
): { name: string; body: readonly StmtIR[] } | undefined {
  if (s.kind === "op-call") {
    const op = agg.operations.find((o) => o.name === s.op);
    return op && { name: `'${agg.name}.${op.name}'`, body: statementsRunBy(agg, op.statements) };
  }
  const create = s.kind === "factory-let" ? canonicalCreate(agg) : null;
  if (!create) return undefined;
  return { name: `the create of '${agg.name}'`, body: statementsRunBy(agg, create.statements) };
}

export function validateDefaultsWithoutUser(
  ctx: BoundedContextIR,
  sys: SystemIR | undefined,
  reach: ReactorReach,
  diags: LoomDiagnostic[],
): void {
  if (!sys?.user) return;
  const copy = principalCopy(sys) ?? [];
  const tenant = ["isSystem", "operatingTenant", "causedBy", sys.tenancy?.claimField ?? ""];
  const system: Runner = {
    who: "the system principal",
    isSystem: true,
    carries: new Set(tenant),
  };
  const known = [
    ...tenant,
    ...copy.flatMap(({ request }) => ("member" in request ? [request.member] : [])),
  ];
  const named = (who: string): Runner => ({ who, isSystem: false, carries: new Set(known) });
  const ticks = new Set(
    (sys.timerSources ?? []).filter((t) => t.context === ctx.name).map((t) => t.event),
  );

  const judge = (b: Extract<Body, { form: "workflow" }>, start: Runner, timer: boolean): void => {
    const seen = new Set<string>();
    const report = (field: string, value: ExprIR, how: string, by: Runner, at: WorkflowStmtIR) => {
      const claim = by && absentClaimOf(value, by);
      if (!by || claim === undefined || seen.has(`${field}/${how}/${by.who}`)) return;
      seen.add(`${field}/${how}/${by.who}`);
      const entry = entryName(b);
      diags.push({
        severity: "error",
        code: "loom.default-reads-no-user",
        message: by.isSystem
          ? diagMessage("loom.default-reads-no-user", { entry, field, claim, how })
          : diagMessage("loom.default-reads-no-user#named", {
              entry,
              field,
              claim,
              how,
              who: by.who,
            }),
        source: `${ctx.name}/${entryName(b)}`,
        origin: at.origin ?? b.workflow?.origin ?? ctx.origin,
      });
    };
    const entered = new Set<string>();
    /** `s` of a body in `home`; `at` is the statement of `b` that leads to it. */
    const visit = (s: WorkflowStmtIR, home: BoundedContextIR, by: Runner, at: WorkflowStmtIR) => {
      const agg = "aggName" in s ? home.aggregates.find((a) => a.name === s.aggName) : undefined;
      if (agg && s.kind === "factory-let") {
        for (const f of defaultedFields(agg, s.fields))
          report(`${agg.name}.${f.name}`, f.default, `\`${agg.name}.create(…)\``, by, at);
      }
      const run = agg && runBy(agg, s);
      for (const st of run?.body ?? [])
        walkStmtExprsDeep(st, (e) => {
          if (e.kind !== "new") return;
          for (const f of e.fields)
            if (f.defaulted)
              report(
                `${e.partName}.${f.name}`,
                f.value,
                `\`${e.partName} { … }\` in ${run?.name}`,
                by,
                at,
              );
        });
      const observed = OBSERVED[s.kind];
      if (agg && observed) {
        for (const { append } of observerAppends(agg, observed)) {
          const into = home.aggregates.find((a) => a.name === append.aggName);
          for (const f of into ? defaultedFields(into, append.args) : [])
            report(
              `${append.aggName}.${f.name}`,
              f.default,
              `\`${append.aggName}.create(…)\` in the observer of '${agg.name}'`,
              by,
              at,
            );
        }
      }
      if (s.kind === "send") {
        const target = s.context === home.name ? home : reach.contextOf(s.context);
        const record = target?.payloads.find((p) => p.name === s.record);
        const sent = new Set(s.fields.map((f) => f.name));
        for (const f of record?.fields ?? []) {
          if (f.default && !sent.has(f.name))
            report(`${s.record}.${f.name}`, f.default, `\`send ${s.record} { … }\``, by, at);
        }
        const key = `${s.context}.${s.record}/${by?.who}`;
        // A handler that a signed-in caller reaches is a body of its own.
        if (by && target && !entered.has(key)) {
          entered.add(key);
          for (const c of sentBody(target, s.record)?.statements ?? []) visit(c, target, by, at);
        }
      }
      const within =
        s.kind !== "with-user"
          ? by
          : s.principal.kind === "service"
            ? named(`the service principal '${s.principal.name}'`)
            : // A tick has no cause, and the cause of a request is its caller.
              by?.isSystem && !timer
              ? named("the user who caused the event")
              : by;
      walkWorkflowStmtChildren(s, {
        workflowStmt: (c) => visit(c, home, within, at === s ? c : at),
      });
    };
    for (const s of b.stmts) visit(s, ctx, start, s);
  };

  eachContextBody(ctx, {}, (b) => {
    if (b.form !== "workflow") return;
    const reacts =
      b.kind === "workflow-reactor" ||
      (b.kind === "workflow-create" && b.decl.triggerKind === "event");
    const event =
      b.kind === "workflow-reactor"
        ? b.decl.event
        : b.kind === "workflow-create"
          ? b.decl.eventRef
          : undefined;
    judge(b, reacts ? system : undefined, event !== undefined && ticks.has(event));
  });

  for (const seed of ctx.seeds ?? []) {
    if (seed.path === "raw") continue;
    const seen = new Set<string>();
    for (const row of seed.rows) {
      const agg = ctx.aggregates.find((a) => a.name === row.aggregate);
      for (const f of agg ? defaultedFields(agg, row.fields) : []) {
        const field = `${row.aggregate}.${f.name}`;
        if (!exprUsesCurrentUser(f.default) || seen.has(field)) continue;
        seen.add(field);
        diags.push({
          severity: "error",
          code: "loom.default-reads-no-user",
          message: diagMessage("loom.default-reads-no-user#seed", {
            dataset: seed.dataset,
            field,
            name: f.name,
            aggregate: row.aggregate,
          }),
          source: `${ctx.name}/seed ${seed.dataset}`,
          origin: ctx.origin,
        });
      }
    }
  }
}
