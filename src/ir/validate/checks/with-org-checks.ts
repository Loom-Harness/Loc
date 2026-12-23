// `with organizationContext.org = <org> { … }` (`docs/tenancy.md` → "The
// `with` statement").
//
//   loom.with-org-without-tenancy  the system declares no tenancy: there is no
//                                  org to run in
//   loom.with-org-value            the value is not an org id (a string or an id)
//   loom.with-org-override         the block replaces an org the frame already
//                                  has (warning).  Entering an org from a frame
//                                  that has none — a timer tick, a reaction to a
//                                  `crossTenant` event — is audited at run time
//                                  and not warned.  Nor is a block whose body is
//                                  only cross-org emits (`crossOrgEmits`): it
//                                  reads and writes nothing in the named org,
//                                  and the partner check governs each emit.
//   loom.with-operation            an aggregate operation's block raises its
//                                  emits in another org only where its save can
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
  StmtIR,
  SystemIR,
  TypeIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { eachContextBody, entryName, type Body as ListedBody } from "../../util/bodies.js";
import { aggregateIsEventSourced } from "../../util/resolve-datasource.js";
import { walkStmtsDeep, walkWorkflowStmtChildren } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type WithOrg = Extract<WorkflowStmtIR, { kind: "with-org" }>;

interface Body {
  readonly label: string;
  readonly statements: readonly WorkflowStmtIR[];
  readonly origin: BoundedContextIR["origin"];
  /** The frame has no org: the body's first `with` enters one. */
  readonly orgless: boolean;
}

export function validateWithOrg(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const sub of sys.subdomains) {
    for (const ctx of sub.contexts) {
      const orgless = new Set(
        tenantlessBodies(ctx, sys).map((b) => b.workflow.name + "|" + b.label),
      );
      eachContextBody(
        ctx,
        {
          expr: "a `with` block is a statement",
          test: "a test enters an org with its own `with` form, not this statement",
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

/** An aggregate body's `with` blocks, each the emits sharing one `inOrg`
 *  (the lowering hands every emit of a block the block's one org node). */
function checkOperation(
  agg: AggregateIR,
  b: ListedBody,
  statements: readonly StmtIR[],
  ctx: BoundedContextIR,
  sys: SystemIR,
  diags: LoomDiagnostic[],
): void {
  // The member's name, the last segment of the body's path.
  const name = b.source.slice(b.source.lastIndexOf("/") + 1);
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
        code: "loom.with-org-without-tenancy",
        message: diagMessage("loom.with-org-without-tenancy", { system: sys.name }),
        ...at,
      });
      return;
    }
    const t = orgValueType(org);
    if (t !== undefined && !isOrgId(t)) {
      diags.push({
        severity: "error",
        code: "loom.with-org-value",
        message: diagMessage("loom.with-org-value", { got: `a value of type ${t.kind}` }),
        ...at,
      });
    }
    if (emits.some((e) => !crossing.has(e))) {
      diags.push({
        severity: "warning",
        code: "loom.with-org-override",
        message: diagMessage("loom.with-org-override", { body: label }),
        ...at,
      });
    }
  }
  if (crossing.size === 0) return;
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

/** A workflow or handler body with the name `loom.with-org-override` cites. */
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
    };
  }
  if (b.kind === "workflow-reactor" && wf) {
    const label = `${wf.name}.on(${b.decl.param}: ${b.decl.event})`;
    return {
      label,
      statements: b.stmts,
      origin: wf.origin,
      orgless: orgless.has(`${wf.name}|${label}`),
    };
  }
  const owner = b.kind === "query-handler" ? "queryHandler" : "commandHandler";
  return {
    label: `${owner} '${entryName(b)}'`,
    statements: b.stmts,
    origin: undefined,
    orgless: false,
  };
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
      if (s.kind === "with-org") {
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
  s: WithOrg,
  hasOrg: boolean,
  body: Body,
  source: string,
  sys: SystemIR,
  diags: LoomDiagnostic[],
): void {
  if (!sys.tenancy) {
    diags.push({
      severity: "error",
      code: "loom.with-org-without-tenancy",
      message: diagMessage("loom.with-org-without-tenancy", { system: sys.name }),
      source,
      origin: s.origin ?? body.origin,
    });
    return;
  }
  const t = orgValueType(s.org);
  if (t !== undefined && !isOrgId(t)) {
    diags.push({
      severity: "error",
      code: "loom.with-org-value",
      message: diagMessage("loom.with-org-value", { got: `a value of type ${t.kind}` }),
      source,
      origin: s.origin ?? body.origin,
    });
  }
  if (hasOrg) {
    diags.push({
      severity: "warning",
      code: "loom.with-org-override",
      message: diagMessage("loom.with-org-override", { body: body.label }),
      source,
      origin: s.origin ?? body.origin,
    });
  }
}

/** True when the block's body is one or more emits, each raised across orgs
 *  (`crossOrgEmits`): the block reads and writes nothing in the named org. */
function onlyCrossOrgEmits(s: WithOrg, sys: SystemIR): boolean {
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
