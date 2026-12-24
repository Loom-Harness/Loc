// `with currentTenant = <tenant> { … }` (`docs/tenancy.md` → "The
// `with` statement").
//
//   loom.with-tenant-without-tenancy  the system declares no tenancy: there is no
//                                  tenant to run in
//   loom.with-tenant-value            the value is not a tenant id (a string or an id)
//   loom.with-tenant-override         the block replaces a tenant the frame already
//                                  has (warning).  Entering a tenant from a frame
//                                  that has none — a timer tick, a reaction to a
//                                  `crossTenant` event — is audited at run time
//                                  and not warned.  Nor is a block whose body is
//                                  only cross-tenant emits (`crossOrgEmits`): it
//                                  reads and writes nothing in the named tenant,
//                                  and the partner check governs each emit.
//   loom.with-operation            an aggregate operation's block raises its
//                                  emits in another tenant only where its save can
//                                  check and tag them: not on an event-sourced
//                                  aggregate (`#event-log`), and only on the
//                                  relational drizzle save (`#persistence`).
//                                  The block's body holds only emits (`#body`,
//                                  the AST check).

import { diagMessage } from "../../../diagnostics/messages.js";
import {
  crossOrgEmits,
  type DomainEmit,
  operationCrossOrgEmits,
} from "../../plan/cross-org-emit.js";
import { tenantlessBodies } from "../../plan/tenant-scope.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  OperationIR,
  SystemIR,
  TypeIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { aggregateIsEventSourced } from "../../util/resolve-datasource.js";
import { walkStmtsDeep, walkWorkflowStmtChildren } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type WithTenant = Extract<WorkflowStmtIR, { kind: "with-tenant" }>;

interface Body {
  readonly label: string;
  readonly statements: readonly WorkflowStmtIR[];
  readonly origin: BoundedContextIR["origin"];
  /** The frame has no tenant: the body's first `with` enters one. */
  readonly orgless: boolean;
}

export function validateWithOrg(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const sub of sys.subdomains) {
    for (const ctx of sub.contexts) {
      const orgless = new Set(
        tenantlessBodies(ctx, sys).map((b) => b.workflow.name + "|" + b.label),
      );
      for (const body of bodiesOf(ctx, orgless)) checkBody(body, ctx, sys, diags);
      for (const agg of ctx.aggregates) {
        for (const op of agg.operations) checkOperation(agg, op, ctx, sys, diags);
      }
    }
  }
}

/** An aggregate operation's `with` blocks, each the emits sharing one `inOrg`
 *  (the lowering hands every emit of a block the block's one tenant node). */
function checkOperation(
  agg: AggregateIR,
  op: OperationIR,
  ctx: BoundedContextIR,
  sys: SystemIR,
  diags: LoomDiagnostic[],
): void {
  const blocks = new Map<ExprIR, DomainEmit[]>();
  for (const root of op.statements) {
    walkStmtsDeep(root, (s) => {
      if (s.kind !== "emit" || s.inOrg === undefined) return;
      const block = blocks.get(s.inOrg) ?? [];
      block.push(s);
      blocks.set(s.inOrg, block);
    });
  }
  if (blocks.size === 0) return;
  const label = `operation '${agg.name}.${op.name}'`;
  const source = `${ctx.name}/${agg.name}.${op.name}`;
  const crossing = operationCrossOrgEmits(sys, op.statements);
  for (const [org, emits] of blocks) {
    const origin = emits[0]!.origin ?? op.origin ?? agg.origin;
    const at = { source, origin };
    if (!sys.tenancy) {
      diags.push({
        severity: "error",
        code: "loom.with-tenant-without-tenancy",
        message: diagMessage("loom.with-tenant-without-tenancy", { system: sys.name }),
        ...at,
      });
      return;
    }
    const t = orgValueType(org);
    if (t !== undefined && !isOrgId(t)) {
      diags.push({
        severity: "error",
        code: "loom.with-tenant-value",
        message: diagMessage("loom.with-tenant-value", { got: `a value of type ${t.kind}` }),
        ...at,
      });
    }
    if (emits.some((e) => !crossing.has(e))) {
      diags.push({
        severity: "warning",
        code: "loom.with-tenant-override",
        message: diagMessage("loom.with-tenant-override", { body: label }),
        ...at,
      });
    }
  }
  if (crossing.size === 0) return;
  const at = {
    severity: "error" as const,
    source,
    origin: [...crossing][0]!.origin ?? op.origin ?? agg.origin,
  };
  if (aggregateIsEventSourced(agg)) {
    diags.push({
      ...at,
      code: "loom.with-operation",
      message: diagMessage("loom.with-operation#event-log", { aggregate: agg.name, op: op.name }),
    });
    return;
  }
  const why =
    (agg.savingShape ?? "relational") !== "relational"
      ? `'${agg.name}' is saved as ${agg.savingShape === "document" ? "a document" : "embedded rows"}`
      : sys.deployables
          .filter((d) => d.persistence === "mikroorm" && d.contextNames.includes(ctx.name))
          .map((d) => `deployable '${d.name}' saves it through \`persistence: mikroorm\``)[0];
  if (why !== undefined) {
    diags.push({
      ...at,
      code: "loom.with-operation",
      message: diagMessage("loom.with-operation#persistence", {
        aggregate: agg.name,
        op: op.name,
        why,
      }),
    });
  }
}

function bodiesOf(ctx: BoundedContextIR, orgless: ReadonlySet<string>): Body[] {
  const out: Body[] = [];
  for (const wf of ctx.workflows ?? []) {
    const isOrgless = (label: string) => orgless.has(`${wf.name}|${label}`);
    for (const c of wf.creates) {
      const label = `${wf.name}.create(${c.eventBinding ?? "e"}: ${c.eventRef})`;
      out.push({
        label: c.triggerKind === "event" ? label : `workflow '${wf.name}'`,
        statements: c.statements,
        origin: wf.origin,
        orgless: c.triggerKind === "event" && isOrgless(label),
      });
    }
    for (const on of wf.subscriptions ?? []) {
      const label = `${wf.name}.on(${on.param}: ${on.event})`;
      out.push({ label, statements: on.statements, origin: wf.origin, orgless: isOrgless(label) });
    }
  }
  for (const h of ctx.commandHandlers ?? []) {
    out.push({
      label: `commandHandler '${h.name}'`,
      statements: h.statements,
      origin: undefined,
      orgless: false,
    });
  }
  return out;
}

function checkBody(
  body: Body,
  ctx: BoundedContextIR,
  sys: SystemIR,
  diags: LoomDiagnostic[],
): void {
  const source = `${ctx.name}/${body.label}`;
  const visit = (stmts: readonly WorkflowStmtIR[], hasOrg: boolean): void => {
    for (const s of stmts) {
      if (s.kind === "with-tenant") {
        checkWith(s, hasOrg && !onlyCrossOrgEmits(s, sys), body, source, sys, diags);
        visit(s.body, true);
        continue;
      }
      walkWorkflowStmtChildren(s, { workflowStmt: (child) => visit([child], hasOrg) });
    }
  };
  visit(body.statements, !body.orgless);
}

function checkWith(
  s: WithTenant,
  hasOrg: boolean,
  body: Body,
  source: string,
  sys: SystemIR,
  diags: LoomDiagnostic[],
): void {
  if (!sys.tenancy) {
    diags.push({
      severity: "error",
      code: "loom.with-tenant-without-tenancy",
      message: diagMessage("loom.with-tenant-without-tenancy", { system: sys.name }),
      source,
      origin: s.origin ?? body.origin,
    });
    return;
  }
  const t = orgValueType(s.org);
  if (t !== undefined && !isOrgId(t)) {
    diags.push({
      severity: "error",
      code: "loom.with-tenant-value",
      message: diagMessage("loom.with-tenant-value", { got: `a value of type ${t.kind}` }),
      source,
      origin: s.origin ?? body.origin,
    });
  }
  if (hasOrg) {
    diags.push({
      severity: "warning",
      code: "loom.with-tenant-override",
      message: diagMessage("loom.with-tenant-override", { body: body.label }),
      source,
      origin: s.origin ?? body.origin,
    });
  }
}

/** True when the block's body is one or more emits, each raised across tenants
 *  (`crossOrgEmits`): the block reads and writes nothing in the named tenant. */
function onlyCrossOrgEmits(s: WithTenant, sys: SystemIR): boolean {
  const crossing: ReadonlySet<WorkflowStmtIR> = crossOrgEmits(sys, [s]);
  return s.body.length > 0 && s.body.every((st) => crossing.has(st));
}

function orgValueType(e: ExprIR): TypeIR | undefined {
  if (e.kind === "member") return e.memberType;
  if (e.kind === "ref") return e.type;
  return undefined;
}

function isOrgId(t: TypeIR): boolean {
  if (t.kind === "optional") return isOrgId(t.inner);
  return t.kind === "id" || (t.kind === "primitive" && (t.name === "string" || t.name === "guid"));
}
