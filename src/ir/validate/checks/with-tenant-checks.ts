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
//                                  `#from-request`: the caller names the tenant,
//                                  so the message says which gate holds there.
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
  linkEvents,
  operationCrossOrgEmits,
  partnerLink,
} from "../../plan/cross-org-emit.js";
import { membershipRole } from "../../plan/membership-role.js";
import { tenantlessBodies } from "../../plan/tenant-scope.js";
import { refsRead } from "../../plan/workflow-names.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  StmtIR,
  SystemIR,
  TypeIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { eachContextBody, entryName, type Body as ListedBody } from "../../util/bodies.js";
import { aggregateIsEventSourced } from "../../util/resolve-datasource.js";
import { declaredEvent } from "../../util/view-names.js";
import { walkStmtsDeep, walkWorkflowStmtChildren, walkWorkflowStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type WithTenant = Extract<WorkflowStmtIR, { kind: "with-tenant" }>;

interface Body {
  readonly label: string;
  readonly statements: readonly WorkflowStmtIR[];
  readonly origin: BoundedContextIR["origin"];
  /** The frame has no tenant: the body's first `with` enters one. */
  readonly orgless: boolean;
  /** Its parameters are what a caller sent. */
  readonly requested: boolean;
}

export function validateWithOrg(sys: SystemIR, diags: LoomDiagnostic[]): void {
  checkLinkEventNames(sys, diags);
  for (const sub of sys.subdomains) {
    for (const ctx of sub.contexts) {
      const orgless = new Set(
        tenantlessBodies(ctx, sys).map((b) => b.workflow.name + "|" + b.label),
      );
      eachContextBody(
        ctx,
        {
          expr: "a `with` block is a statement",
          test: "a test enters a tenant with its own `with` form, not this statement",
        },
        (b) => {
          if (b.form === "workflow") checkBody(workflowBody(b, orgless), ctx, sys, diags);
          else if (b.form === "stmts" && b.aggregate) {
            checkOperation(b.aggregate, b, b.stmts, ctx, sys, diags);
          }
        },
      );
    }
  }
}

/** The partnership's own events are raised across tenants without a partner row,
 *  so no other context may give an event of its own their name. */
function checkLinkEventNames(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const link = partnerLink(sys);
  if (!link) return;
  const exempt = linkEvents(sys);
  for (const ctx of sys.subdomains.flatMap((s) => s.contexts)) {
    if (ctx.name === link.context.name) continue;
    for (const event of ctx.events.filter((e) => exempt.has(declaredEvent(e.name))))
      diags.push({
        severity: "error",
        code: "loom.foreign-name-clash",
        message: diagMessage("loom.foreign-name-clash#link-event", {
          name: declaredEvent(event.name),
          here: ctx.name,
          context: link.context.name,
          aggregate: link.aggregate.name,
        }),
        source: `${ctx.name}/${declaredEvent(event.name)}`,
        origin: event.origin,
      });
  }
}

/** An aggregate body's `with` blocks, each the emits sharing one `inOrg`
 *  (the lowering hands every emit of a block the block's one tenant node). */
function checkOperation(
  agg: AggregateIR,
  b: ListedBody,
  statements: readonly StmtIR[],
  ctx: BoundedContextIR,
  sys: SystemIR,
  diags: LoomDiagnostic[],
): void {
  const name = b.member;
  const declOrigin = (b.decl as { origin?: AggregateIR["origin"] }).origin;
  const blocks = new Map<ExprIR, DomainEmit[]>();
  for (const root of statements) {
    walkStmtsDeep(root, (s) => {
      if (s.kind !== "emit" || s.inOrg === undefined) return;
      const block = blocks.get(s.inOrg) ?? [];
      block.push(s);
      blocks.set(s.inOrg, block);
    });
  }
  if (blocks.size === 0) return;
  const label = `${b.kind} '${agg.name}.${name}'`;
  const source = `${ctx.name}/${agg.name}.${name}`;
  const crossing = operationCrossOrgEmits(sys, statements);
  for (const [org, emits] of blocks) {
    const origin = emits[0]!.origin ?? declOrigin ?? agg.origin;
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
  const [first] = crossing;
  refuseUnpartnered(
    first!,
    sys,
    { source, origin: first!.origin ?? declOrigin ?? agg.origin },
    diags,
  );
  const at = {
    severity: "error" as const,
    source,
    origin: [...crossing][0]!.origin ?? declOrigin ?? agg.origin,
  };
  if (aggregateIsEventSourced(agg)) {
    diags.push({
      ...at,
      code: "loom.with-operation",
      message: diagMessage("loom.with-operation#event-log", { aggregate: agg.name, op: name }),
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
        op: name,
        why,
      }),
    });
  }
}

/** A workflow or handler body with the name `loom.with-tenant-override` cites. */
function workflowBody(b: ListedBody & { form: "workflow" }, orgless: ReadonlySet<string>): Body {
  const wf = b.workflow;
  if (b.kind === "workflow-create" && wf) {
    const c = b.decl;
    const label = `${wf.name}.create(${c.eventBinding ?? "e"}: ${c.eventRef})`;
    const event = c.triggerKind === "event";
    return {
      label: event ? label : `workflow '${wf.name}'`,
      statements: b.stmts,
      origin: wf.origin,
      orgless: event && orgless.has(`${wf.name}|${label}`),
      requested: !event,
    };
  }
  if (b.kind === "workflow-reactor" && wf) {
    const label = `${wf.name}.on(${b.decl.param}: ${b.decl.event})`;
    return {
      label,
      statements: b.stmts,
      origin: wf.origin,
      orgless: orgless.has(`${wf.name}|${label}`),
      requested: false,
    };
  }
  const owner = b.kind === "query-handler" ? "queryHandler" : "commandHandler";
  return {
    label: `${owner} '${entryName(b)}'`,
    statements: b.stmts,
    origin: undefined,
    orgless: false,
    requested: true,
  };
}

function checkBody(
  body: Body,
  ctx: BoundedContextIR,
  sys: SystemIR,
  diags: LoomDiagnostic[],
): void {
  const source = `${ctx.name}/${body.label}`;
  const sent = body.requested ? requestLocals(body.statements) : undefined;
  const visit = (stmts: readonly WorkflowStmtIR[], hasOrg: boolean): void => {
    for (const s of stmts) {
      if (s.kind === "with-tenant") {
        const named = sent !== undefined && readsRequest(s.org, sent);
        checkWith(s, hasOrg && !onlyCrossOrgEmits(s, sys), named, body, source, sys, diags);
        visit(s.body, true);
        continue;
      }
      walkWorkflowStmtChildren(s, { workflowStmt: (child) => visit([child], hasOrg) });
    }
  };
  visit(body.statements, !body.orgless);
  if (body.orgless || !sys.tenancy) return;
  const [emit] = crossOrgEmits(sys, body.statements);
  if (emit) refuseUnpartnered(emit, sys, { source, origin: emit.origin ?? body.origin }, diags);
}

/** Two tenants are partners through the rows of the `partnership using` entry, so
 *  without one every emit into another tenant is refused at run time. */
function refuseUnpartnered(
  emit: { readonly eventName: string },
  sys: SystemIR,
  at: { source: string; origin: LoomDiagnostic["origin"] },
  diags: LoomDiagnostic[],
): void {
  if (partnerLink(sys)) return;
  diags.push({
    severity: "error",
    code: "loom.cross-tenant-emit-unpartnered",
    message: diagMessage("loom.cross-tenant-emit-unpartnered", {
      event: emit.eventName,
      registry: sys.tenancy!.registryName,
    }),
    ...at,
  });
}

function checkWith(
  s: WithTenant,
  hasOrg: boolean,
  /** The caller names the tenant. */
  fromRequest: boolean,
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
      message: fromRequest
        ? diagMessage("loom.with-tenant-override#from-request", {
            body: body.label,
            membership: membershipRole(sys) !== undefined,
          })
        : diagMessage("loom.with-tenant-override", { body: body.label }),
      source,
      origin: s.origin ?? body.origin,
    });
  }
}

/** The `let`s of a request's body whose value comes from what the caller sent.  A row
 *  read from the database is not one: its read rules have judged the caller. */
function requestLocals(statements: readonly WorkflowStmtIR[]): ReadonlySet<string> {
  const locals = new Set<string>();
  for (const root of statements) {
    walkWorkflowStmtsDeep(root, (s) => {
      if (s.kind === "expr-let" && readsRequest(s.expr, locals)) locals.add(s.name);
    });
  }
  return locals;
}

function readsRequest(e: ExprIR, locals: ReadonlySet<string>): boolean {
  if (refsRead([], [e], "param").size > 0) return true;
  return [...refsRead([], [e])].some((name) => locals.has(name));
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
