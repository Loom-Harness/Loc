// What a `ui` body may CALL on an aggregate: the operations its api serves
// (`listValidApiOperations`).  `create` / `update` / `delete` exist only where
// the aggregate declares them, so a call to one it lacks would import a client
// hook no generator writes.
//
// A call reaches an aggregate three ways, and each is read here:
//
//   ShopApi.Order.create(…)  through an api
//   Order.create(…)        by the aggregate's own name
//   either, as a STATEMENT of an action body (an `LValue`, not an expression)
//
// and an `OperationForm { of: Order, op: … }` names one to submit.
//
// A page's expression chains through an api are `checkApiBodyRefs`'s
// (`validators/ui.ts`), which also reads the non-call reads there.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { apiCoveredSubdomain } from "../api-subdomain.js";
import { projectDeclarations } from "../composed-roots.js";
import {
  type Aggregate,
  isAggregate,
  isAssignOrCallStmt,
  isBuilderCall,
  isComponent,
  isDomainService,
  isMemberSuffix,
  isNameRef,
  isOperation,
  isPage,
  isPostfixChain,
  isRepository,
  isStore,
  isUi,
  isWorkflow,
  type Model,
  type Workflow,
} from "../generated/ast.js";
import { resolvePageLink } from "../page-link.js";
import { isServedOperation } from "../served-operation.js";
import { envForNode } from "../type-system.js";
import { apisInScope } from "../ui-apis.js";
import {
  findAggregateInModule,
  listReadableApiOperations,
  listValidApiOperations,
} from "./_shared.js";
import { checkValueReceiver } from "./call-statement.js";
import { modelContents } from "./model-contents.js";

/** The verbs an api serves only where the aggregate declares them, each with
 *  the member that declares it. */
const LIFECYCLE_MEMBERS: Readonly<Record<string, string>> = {
  create: "create(…) { }",
  update: "operation update(…) { }",
  delete: "destroy { }",
};
const LIFECYCLE_VERBS: ReadonlySet<string> = new Set(Object.keys(LIFECYCLE_MEMBERS));

/** Report `op` on an aggregate whose api does not serve it.  `readSlot` is the
 *  `of:` of a read primitive, where only reads are offered. */
export function reportUnknownApiOperation(
  agg: Aggregate,
  op: string,
  node: AstNode,
  accept: ValidationAcceptor,
  readSlot = false,
): void {
  const allowed = (readSlot ? listReadableApiOperations(agg) : listValidApiOperations(agg)).join(
    ", ",
  );
  const report = (message: string) =>
    accept("error", message, { node, code: "loom.ui-api-operation-unknown" });
  if (LIFECYCLE_VERBS.has(op))
    report(
      diagMessage("loom.ui-api-operation-unknown#no-lifecycle", {
        op,
        aggName: agg.name,
        member: LIFECYCLE_MEMBERS[op],
        allowed,
      }),
    );
  else report(diagMessage("loom.ui-api-operation-unknown", { op, aggName: agg.name, allowed }));
}

/** Whether the api serves `op` on `agg`, its own members or an inherited
 *  public operation. */
export function servesApiOperation(agg: Aggregate, op: string): boolean {
  const seen = new Set<Aggregate>();
  for (let a: Aggregate | undefined = agg; a && !seen.has(a); a = a.superType?.ref) {
    seen.add(a);
    const ops = listValidApiOperations(a);
    // A base's `create` / `delete` construct and remove the base, not `agg`.
    if (ops.includes(op) && (a === agg || !LIFECYCLE_VERBS.has(op))) return true;
  }
  return false;
}

interface Names {
  aggregates: Map<string, Aggregate[]>;
  workflows: Map<string, Workflow>;
  services: Set<string>;
}

/** A call written in a ui body: its dotted segments, up to the called name. */
interface UiCall {
  node: AstNode;
  segments: string[];
  statement: boolean;
}

function callOf(node: AstNode): UiCall | undefined {
  if (isAssignOrCallStmt(node)) {
    const lv = node.target;
    if (node.op || !lv.call || lv.thisRef) return undefined;
    return { node: lv, segments: [lv.head, ...lv.tail], statement: true };
  }
  if (!isPostfixChain(node) || !isNameRef(node.head)) return undefined;
  const segments = [node.head.name];
  for (const s of node.suffixes) {
    if (!isMemberSuffix(s)) break;
    segments.push(s.member);
    if (s.call) return { node: s, segments, statement: false };
  }
  return undefined;
}

export function checkUiAggregateCalls(model: Model, accept: ValidationAcceptor): void {
  let names: Names | undefined;
  for (const node of modelContents(model)) {
    const form = operationFormOf(node);
    if (form) {
      names ??= namesOf(model);
      const aggregates = names.aggregates.get(form.aggregate);
      if (aggregates && !aggregates.some((a) => formSubmits(a, form.op)))
        reportUnknownApiOperation(aggregates[0]!, form.op, form.node, accept);
      continue;
    }
    const call = callOf(node);
    if (!call || call.segments.length < 2) continue;
    const ui = AstUtils.getContainerOfType(node, isUi);
    if (!ui && !AstUtils.getContainerOfType(node, isComponent)) continue;
    const [head, second, third] = call.segments as [string, string, string?];
    const api = ui && apisInScope(ui).find((a) => a.name === head);
    if (api) {
      // `<Api>.<Aggregate>.<op>(…)`.
      if (call.segments.length !== 3 || third === undefined) continue;
      if (!call.statement && AstUtils.getContainerOfType(node, isPage)) continue;
      const sub = apiCoveredSubdomain(api);
      const agg = sub ? findAggregateInModule(sub, second) : undefined;
      if (agg && !servesApiOperation(agg, third))
        reportUnknownApiOperation(agg, third, call.node, accept);
      continue;
    }
    // A store, a local, a parameter or a state field of the same name is the
    // receiver instead of any declaration.
    if (ui?.members.some((m) => isStore(m) && m.name === head)) continue;
    const binding = envForNode(node).resolve(head);
    if (binding && !isAggregate(binding.origin) && !isRepository(binding.origin)) {
      // An aggregate or part value's members are the page's own vocabulary; a
      // plain value has nothing to call.
      if (isAssignOrCallStmt(node) && binding.type.kind !== "record")
        checkValueReceiver(node.target, binding, accept);
      continue;
    }
    if (call.segments.length !== 2) continue;
    names ??= namesOf(model);
    if (names.services.has(head)) {
      accept(
        "error",
        diagMessage("loom.statement-receiver#domain-from-page", {
          shown: call.segments.join("."),
          receiver: head,
        }),
        { node: call.node, code: "loom.statement-receiver" },
      );
      continue;
    }
    const aggregates = names.aggregates.get(head);
    // `Item.List()` with an `area Item` is a page link: an area scaffolded for
    // an aggregate without a declared plural has the aggregate's own name.
    if (aggregates && isPostfixChain(node) && resolvePageLink(node)) continue;
    if (aggregates) {
      if (!aggregates.some((a) => servesApiOperation(a, second)))
        reportUnknownApiOperation(aggregates[0]!, second, call.node, accept);
      continue;
    }
    if (names.workflows.has(head)) {
      accept(
        "error",
        diagMessage("loom.statement-receiver#workflow-from-page", {
          shown: call.segments.join("."),
          receiver: head,
        }),
        { node: call.node, code: "loom.statement-receiver" },
      );
    }
  }
}

/** `OperationForm { of: <Aggregate>, op: <name> }`, the slots that name what the
 *  form submits. */
function operationFormOf(
  node: AstNode,
): { aggregate: string; op: string; node: AstNode } | undefined {
  if (!isBuilderCall(node) || node.type !== "OperationForm") return undefined;
  const named = (slot: string) => {
    const entry = node.entries.find((e) => e.name === slot);
    return entry && isNameRef(entry.value) ? { entry, name: entry.value.name } : undefined;
  };
  const of = named("of");
  const op = named("op");
  return of && op ? { aggregate: of.name, op: op.name, node: op.entry } : undefined;
}

/** Whether a form can submit `op`: a public operation of `agg`, its own or
 *  inherited.  `create` / `delete` have their own forms; naming one here is
 *  refused only where the aggregate serves none. */
function formSubmits(agg: Aggregate, op: string): boolean {
  if (op === "create" || op === "delete") return servesApiOperation(agg, op);
  const seen = new Set<Aggregate>();
  for (let a: Aggregate | undefined = agg; a && !seen.has(a); a = a.superType?.ref) {
    seen.add(a);
    if (a.members.some((m) => isOperation(m) && isServedOperation(m) && m.name === op)) return true;
  }
  return false;
}

function namesOf(model: Model): Names {
  const names: Names = { aggregates: new Map(), workflows: new Map(), services: new Set() };
  for (const n of projectDeclarations(model)) {
    if (isAggregate(n)) names.aggregates.set(n.name, [...(names.aggregates.get(n.name) ?? []), n]);
    else if (isWorkflow(n)) names.workflows.set(n.name, n);
    else if (isDomainService(n)) names.services.add(n.name);
  }
  return names;
}
