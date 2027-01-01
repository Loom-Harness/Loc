// A call STATEMENT (`<head>.<member>(…)` on a line of its own) is an `LValue`,
// not an expression, so no expression check reads its head.  Lowering has a form
// only for some heads; for every other one the statement reaches the IR naming
// nothing, or is emitted verbatim into generated code that declares no such
// thing.  This rule reads the head of every call statement in a domain body and
// answers for each head that no other check does:
//
//   - a value (parameter, `let`, field): the member must be an operation or
//     function of its type — `loom.unresolved-member`;
//   - a declaration that answers no call (criterion, enum, value object, event,
//     projection, payload, channel, workflow), a port or domain service lacking
//     the operation, or an aggregate read / `create` whose result a handler or
//     workflow body would drop — `loom.statement-receiver`;
//   - a name declared nowhere — `loom.unknown-name` (`validators/names.ts`);
//   - an aggregate's unknown verb — `loom.repo-unknown-call`
//     (`validators/repo-verbs.ts`).
//
// `ui` and `test e2e` bodies have their own vocabulary
// (`validators/ui-aggregate-calls.ts`).

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isCollectionOp } from "../../util/collection-ops.js";
import { isIntrinsicName } from "../../util/intrinsics.js";
import { REPOSITORY_CONTRACT } from "../../util/repository-contract.js";
import { projectDeclarations } from "../composed-roots.js";
import { isFactoryMember, observerAppendCallOf } from "../factory-call.js";
import {
  type EnumValue,
  isAggregate,
  isApply,
  isAssignOrCallStmt,
  isBoundedContext,
  isChannel,
  isCommandHandler,
  isComponent,
  isCriterion,
  isDomainService,
  isDomainServiceOperation,
  isEnumDecl,
  isEventDecl,
  isFunctionDecl,
  isOnDecl,
  isPayloadDecl,
  isPolicyDecl,
  isPortDecl,
  isProjection,
  isQueryHandler,
  isRepository,
  isRetrieval,
  isTestBlock,
  isTestE2E,
  isUi,
  isValueObject,
  isWorkflow,
  isWorkflowCreateDecl,
  type LValue,
  type Model,
} from "../generated/ast.js";
import { localDeclarations } from "../local-decl.js";
import { isAnyOperation } from "../operation-decl.js";
import { envForNode, stepInto, stepIntoNode } from "../type-system.js";
import { typeToString } from "../typing/relations.js";
import { modelContents } from "./model-contents.js";

/** The declaration a bare receiver name reaches from `lv`: the enclosing
 *  context's, else the project's first of that name, its own file's leading. */
function declarationOf(
  lv: LValue,
  name: string,
  index: ReadonlyMap<string, AstNode>,
): AstNode | undefined {
  return localDeclarations(lv, name)[0] ?? index.get(name);
}

/** Is `node` one of the named declarations (as opposed to a value binding)? */
function isDeclaration(node: AstNode): boolean {
  return (
    isAggregate(node) ||
    isValueObject(node) ||
    isEnumDecl(node) ||
    node.$type === "EnumValue" ||
    isEventDecl(node) ||
    isPayloadDecl(node) ||
    isWorkflow(node) ||
    isProjection(node) ||
    isCriterion(node) ||
    isRetrieval(node) ||
    isPolicyDecl(node) ||
    isDomainService(node) ||
    isPortDecl(node) ||
    isRepository(node) ||
    isChannel(node)
  );
}

/** The noun for a declaration whose name is never a call's receiver. */
function uncallableKind(node: AstNode): string | undefined {
  if (isCriterion(node)) return "a criterion";
  if (isRetrieval(node)) return "a retrieval";
  if (isEnumDecl(node)) return "an enum";
  if (node.$type === "EnumValue") return "an enum value";
  if (isValueObject(node)) return "a value object";
  if (isEventDecl(node)) return "an event";
  if (isProjection(node)) return "a projection";
  if (isPayloadDecl(node)) return `a ${node.kind}`;
  if (isPolicyDecl(node)) return "a policy";
  if (isChannel(node)) return "a channel";
  return undefined;
}

function report(accept: ValidationAcceptor, lv: LValue, message: string): void {
  accept("error", message, { node: lv, code: "loom.statement-receiver" });
}

/** The head is a value: the last segment must name something callable on it. */
export function checkValueReceiver(
  lv: LValue,
  start: ReturnType<ReturnType<typeof envForNode>["resolve"]>,
  accept: ValidationAcceptor,
): void {
  if (!start) return;
  let recv = start.type;
  for (const seg of lv.tail.slice(0, -1)) recv = stepInto(recv, seg);
  if (recv.kind === "optional") recv = recv.inner;
  if (recv.kind === "unknown") return;
  // An aggregate action's own walk reads its call statements
  // (`checkCallStmt`), and a `test` body's reads aggregate and part receivers.
  const inTest = AstUtils.getContainerOfType(lv, isTestBlock) !== undefined;
  if (!inTest && AstUtils.getContainerOfType(lv, isAggregate)) return;
  if (recv.kind === "record" && (recv.shape.of === "aggregate" || recv.shape.of === "part")) {
    // A workflow's or handler's own statements are checked on the IR
    // (`loom.workflow-unknown-operation` / `loom.unknown-method`); the IR reads
    // no `let` bound inside a workflow's nested block.
    const stmt = lv.$container!;
    const top = isWorkflowCreateDecl(stmt.$container) || isOnDecl(stmt.$container);
    if (inTest || top || !AstUtils.getContainerOfType(lv, isWorkflow)) return;
  }
  const member = lv.tail[lv.tail.length - 1]!;
  const node = stepIntoNode(recv, member);
  if (node && (isAnyOperation(node) || isFunctionDecl(node))) return;
  if (isIntrinsicName(member) || isCollectionOp(member)) return;
  if (!node && stepInto(recv, member).kind !== "unknown") return;
  accept(
    "error",
    diagMessage("loom.unresolved-member#on-type", { member, recv: typeToString(recv) }),
    { node: lv, code: "loom.unresolved-member" },
  );
}

/** `<decl>.<member>(…)` where the head names a declaration. */
function checkDeclarationReceiver(lv: LValue, decl: AstNode, accept: ValidationAcceptor): void {
  // An aggregate read in a handler or workflow body is spelled through the
  // aggregate's repository by the time it is read here; the author wrote the
  // aggregate's name.
  if (isRepository(decl)) {
    const agg = decl.aggregate?.ref;
    if (agg) checkDeclarationReceiver(lv, agg, accept);
    return;
  }
  const receiver = isAggregate(decl) ? decl.name : lv.head;
  const member = lv.tail[0]!;
  const shown = [receiver, ...lv.tail].join(".");
  const inHandler =
    AstUtils.getContainerOfType(lv, isCommandHandler) !== undefined ||
    AstUtils.getContainerOfType(lv, isQueryHandler) !== undefined ||
    AstUtils.getContainerOfType(lv, isWorkflow) !== undefined;
  if (isAggregate(decl) && lv.tail.length === 1) {
    if (!inHandler || AstUtils.getContainerOfType(lv, isTestBlock)) return;
    // An aggregate of another context is `loom.repo-unknown-call`'s, or the
    // cross-context read gate's.
    if (decl.$container !== AstUtils.getContainerOfType(lv, isBoundedContext)) return;
    if (isFactoryMember(decl, member)) {
      // A workflow changes aggregates only through commands.
      report(
        accept,
        lv,
        AstUtils.getContainerOfType(lv, isWorkflow)
          ? diagMessage("loom.statement-receiver#create-in-workflow", { receiver, member })
          : diagMessage("loom.statement-receiver#create-unbound", { receiver, member }),
      );
    } else if (member === "all") {
      report(accept, lv, diagMessage("loom.statement-receiver#list-read-unbound", { receiver }));
    } else if (REPOSITORY_READS.has(member)) {
      report(accept, lv, diagMessage("loom.statement-receiver#read-unbound", { receiver, member }));
    }
    return;
  }
  if (isDomainService(decl) || isPortDecl(decl)) {
    const ops = decl.operations.map((o) => o.name);
    if (lv.tail.length === 1 && ops.includes(member)) return;
    report(
      accept,
      lv,
      diagMessage("loom.statement-receiver#no-operation", {
        shown,
        kind: isPortDecl(decl) ? "port" : "domainService",
        receiver,
        member: lv.tail.join("."),
        ops: ops.map((o) => `'${o}'`).join(", ") || "none",
      }),
    );
    return;
  }
  // Starting a workflow from a handler, a workflow or a domain service has its
  // own refusal.
  if (isWorkflow(decl)) {
    if (inHandler || AstUtils.getContainerOfType(lv, isDomainService)) return;
    report(
      accept,
      lv,
      diagMessage("loom.statement-receiver", { shown, receiver, kind: "a workflow" }),
    );
    return;
  }
  const kind = uncallableKind(decl) ?? (isAggregate(decl) ? "an aggregate" : undefined);
  if (!kind) return;
  report(accept, lv, diagMessage("loom.statement-receiver", { shown, receiver, kind }));
}

const REPOSITORY_READS: ReadonlySet<string> = new Set(
  REPOSITORY_CONTRACT.filter((c) => c.face === "read").map((c) => c.verb),
);

export function checkCallStatements(model: Model, accept: ValidationAcceptor): void {
  let index: Map<string, AstNode> | undefined;
  for (const node of modelContents(model)) {
    if (!isAssignOrCallStmt(node) || node.op) continue;
    const lv = node.target;
    if (!lv.call || lv.thisRef) continue;
    let skipped = false;
    for (let c: AstNode | undefined = lv; c; c = c.$container)
      if (isUi(c) || isComponent(c) || isTestE2E(c) || isApply(c)) skipped = true;
    if (skipped || observerAppendCallOf(lv)) continue;
    if (lv.tail.length === 0) {
      // A domain service declares only `operation`s, each called through its
      // service's name; a bare call reaches nothing there.
      if (AstUtils.getContainerOfType(lv, isDomainServiceOperation) && !declarations().has(lv.head))
        report(
          accept,
          lv,
          diagMessage("loom.statement-receiver#bare-in-service", { name: lv.head }),
        );
      continue;
    }
    const binding = envForNode(lv).resolve(lv.head);
    if (binding && !isDeclaration(binding.origin)) {
      checkValueReceiver(lv, binding, accept);
      continue;
    }
    const decl = declarationOf(lv, lv.head, declarations());
    if (decl) checkDeclarationReceiver(lv, decl, accept);
  }

  /** Built once, on the first statement that needs it. */
  function declarations(): Map<string, AstNode> {
    if (index) return index;
    index = new Map();
    const add = (name: string, n: AstNode) => {
      if (!index!.has(name)) index!.set(name, n);
    };
    const values: EnumValue[] = [];
    for (const n of projectDeclarations(model)) {
      if (isEnumDecl(n)) values.push(...n.values);
      if ((isDeclaration(n) || isFunctionDecl(n)) && "name" in n) add(n.name as string, n);
    }
    // A declaration of the name is meant before an enum value of it.
    for (const v of values) add(v.name, v);
    return index;
  }
}
