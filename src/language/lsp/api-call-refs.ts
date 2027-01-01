// Where a call on an api (`SalesApi.shipOrder(id: o.id, carrier: c)`) names a
// declaration.
//
// An operation's name is built from the names of the declarations behind it
// (`shipOrder` of the aggregate `Order` and its operation `ship`), and its
// arguments are the fields and parameters of the request it sends.  Rename and
// find-references read both here, for a page and for a `test e2e` alike.

import { type AstNode, AstUtils, type CstNode, GrammarUtils } from "langium";
import { type GetReadSource, getHandlerName } from "../../macros/stdlib/scaffold/_get-shared.js";
import {
  canHandlerName,
  eventStreamHandlerName,
  handlerName,
  historyHandlerName,
  instanceGetHandlerName,
  instanceListHandlerName,
  projectionGetHandlerName,
  projectionListHandlerName,
} from "../../macros/stdlib/scaffold/_handlers-shared.js";
import { operationBaseName } from "../../macros/stdlib/scaffold/_operation-names.js";
import { pagedHandlerName } from "../../macros/stdlib/scaffold/_paged-shared.js";
import { pluralsOf, termKey, upperFirst } from "../../util/naming.js";
import { camelId, opHandler } from "../../util/openapi-ids.js";
import { startRecordName } from "../../util/start-record.js";
import { projectNodes } from "../composed-roots.js";
import {
  type Aggregate,
  type Api,
  type CallArg,
  type Expression,
  isAggregate,
  isApi,
  isBoundedContext,
  isCommandHandler,
  isCreate,
  isCriterion,
  isEnumDecl,
  isEnumValue,
  isListLit,
  isLValue,
  isMemberSuffix,
  isNamedType,
  isNameRef,
  isObjectLit,
  isOperation,
  isPayloadDecl,
  isPostfixChain,
  isProjection,
  isProperty,
  isQueryHandler,
  isStringLit,
  isWorkflow,
  isWorkflowCreateDecl,
  type Operation,
  type Parameter,
} from "../generated/ast.js";
import { projectLanguage } from "../language-terms.js";
import { namedAfter } from "../macro-origin.js";
import { writtenNodes } from "../page-macro-sites.js";
import type { NameSite } from "./name-refs.js";

/** One use of an api's operation: called, or named as a form's operand. */
interface OperationUse {
  readonly operation: string;
  readonly token: CstNode | undefined;
  readonly args: readonly CallArg[];
  /** The member read straight off the answer (`….title`). */
  readonly read?: { readonly name: string; readonly token: CstNode | undefined };
}

const tokenOf = (node: AstNode, property: string, index?: number): CstNode | undefined =>
  GrammarUtils.findNodeForProperty(node.$cstNode, property, index);

/** The sites of `root` that name `target` through an api's operation. */
export function collectApiCallSites(root: AstNode, target: AstNode, newName: string): NameSite[] {
  const name = (target as { name?: unknown }).name;
  if (typeof name !== "string") return [];
  const project = projectNodes(root).toArray();
  const apis = new Set(project.filter(isApi).map((a: Api) => a.name));
  if (apis.size === 0) return [];
  const scope: Project = {
    aggregates: project.filter(isAggregate),
    criteria: project.filter(isCriterion).map((c) => c.name),
    nodes: project,
    plurals: new Set([...pluralsOf(projectLanguage(root)).keys()].map(termKey)),
  };
  const out: NameSite[] = [];
  const push = (cst: CstNode | undefined, newText: string): void => {
    if (cst) out.push({ cst, newText });
  };
  const spellings = operationSpellings(target, scope);
  for (const use of operationUses(root, apis)) {
    const spelled = spellings.find((s) => camelId(opHandler(s(name))) === use.operation);
    if (spelled) push(use.token, camelId(opHandler(spelled(newName))));
    const members = requestMembers(use.operation, scope);
    for (const arg of use.args) {
      const member = members.filter((m) => m.name === arg.name);
      if (member.some((m) => m === target)) push(tokenOf(arg, "name"), newName);
      for (const m of member) valueSites(arg.value, declaredType(m), target, newName, push);
    }
    if (use.read?.name === name && isProperty(target)) {
      const row = scope.aggregates.find((a) => idOf(`Get${upperFirst(a.name)}ById`, use));
      if (row && fieldsOf(row, scope).includes(target)) push(use.read.token, newName);
    }
  }
  return out;
}

interface Project {
  readonly aggregates: readonly Aggregate[];
  readonly criteria: readonly string[];
  readonly nodes: readonly AstNode[];
  /** The names the `language` dictionary declares a plural for. */
  readonly plurals: ReadonlySet<string>;
}

const idOf = (handler: string, use: OperationUse): boolean =>
  camelId(opHandler(handler)) === use.operation;

function* operationUses(root: AstNode, apis: ReadonlySet<string>): Generator<OperationUse> {
  for (const node of writtenNodes(root)) {
    if (isPostfixChain(node) && isNameRef(node.head) && apis.has(node.head.name)) {
      const [op, read] = node.suffixes;
      if (!op || !isMemberSuffix(op)) continue;
      yield {
        operation: String(op.member),
        token: tokenOf(op, "member"),
        args: op.args ?? [],
        ...(read && isMemberSuffix(read) && !read.call
          ? { read: { name: String(read.member), token: tokenOf(read, "member") } }
          : {}),
      };
    } else if (isLValue(node) && node.call && node.tail.length === 1 && apis.has(node.head)) {
      yield {
        operation: String(node.tail[0]),
        token: tokenOf(node, "tail", 0),
        args: node.args ?? [],
      };
    }
  }
}

/** How each operation behind `target` is named after it, as handler names. */
function operationSpellings(target: AstNode, project: Project): ((name: string) => string)[] {
  if (isCommandHandler(target) || isQueryHandler(target)) return [(n) => n];
  // A workflow's own command route is named by the start record it sends.
  if (isPayloadDecl(target)) return [(n) => n];
  if (isWorkflow(target)) {
    return [
      ...target.members
        .filter(isWorkflowCreateDecl)
        .map((c) => (n: string) => startRecordName(n, c.name)),
      instanceListHandlerName,
      instanceGetHandlerName,
      (n) => n,
    ];
  }
  if (isProjection(target)) return [projectionListHandlerName, projectionGetHandlerName];
  if (isCriterion(target)) {
    return project.aggregates.flatMap((a) => criterionReads(a.name, undefined));
  }
  if (isAggregate(target)) {
    const operations = chainOf(target, project).flatMap((a) =>
      (a.members as AstNode[]).filter(isOperation).map((o) => o.name),
    );
    const creates = target.members.filter(isCreate).flatMap((c) => (c.name ? [c.name] : []));
    return [
      (n) => `Create${upperFirst(n)}`,
      (n) => `Get${upperFirst(n)}ById`,
      (n) => `Destroy${upperFirst(n)}`,
      historyHandlerName,
      eventStreamHandlerName,
      ...[...operations, ...creates].map((o) => (n: string) => handlerName(o, n)),
      ...operations.map((o) => (n: string) => canHandlerName(handlerName(o, n))),
      ...project.criteria.flatMap((c) => criterionReads(undefined, c)),
      // The list read is named by the plural, which a declared term keeps.
      ...(project.plurals.has(termKey(target.name)) ? [] : [(n: string) => `List${n}`]),
    ];
  }
  if (isOperation(target)) {
    return aggregatesWith(target, project).flatMap((a) => [
      // The old name and the new may differ in form: `touch` is `TouchItem`,
      // `touchAll` is `TouchAll`.
      (n: string) => operationBaseName(n, a),
      (n: string) => canHandlerName(operationBaseName(n, a)),
    ]);
  }
  if (isWorkflowCreateDecl(target)) return [(n) => startRecordName(target.$container.name, n)];
  if (isCreate(target) && isAggregate(target.$container)) {
    const { name } = target.$container;
    return [(n) => handlerName(n, name)];
  }
  return [];
}

/** The `getHandler` and `pagedHandler` reads of a criterion: the name of the
 *  aggregate, or of the criterion, is the one left open. */
const criterionReads = (
  aggregate: string | undefined,
  criterion: string | undefined,
): ((name: string) => string)[] => [
  (n) =>
    getHandlerName({
      kind: "criterion",
      aggName: aggregate ?? n,
      criterion: { name: criterion ?? n },
    } as GetReadSource),
  (n) => pagedHandlerName(aggregate ?? n, criterion ?? n),
];

function chainOf(agg: Aggregate, project: Project): Aggregate[] {
  const out: Aggregate[] = [];
  for (let a: Aggregate | undefined = agg; a && !out.includes(a); ) {
    out.push(a);
    const base: string | undefined = a.superType?.$refText;
    a = base === undefined ? undefined : project.aggregates.find((x) => x.name === base);
  }
  return out;
}

/** The aggregates that serve `op`: the one declaring it and its subtypes. */
const aggregatesWith = (op: Operation, project: Project): Aggregate[] =>
  project.aggregates.filter((a) => chainOf(a, project).some((x) => x === op.$container));

const fieldsOf = (agg: Aggregate, project: Project): AstNode[] =>
  chainOf(agg, project).flatMap((a) => (a.members as AstNode[]).filter(isProperty));

type Member = AstNode & { readonly name: string };

/** The declarations an argument of `operation` may name: what the parameters and record
 *  fields of the handler or workflow start behind it are named after.  A handler the
 *  macros write takes a record of the create's or the operation's parameters. */
function requestMembers(operation: string, project: Project): readonly Member[] {
  const named = (handler: string): boolean => camelId(opHandler(handler)) === operation;
  const out: AstNode[] = [];
  for (const node of project.nodes) {
    if ((isCommandHandler(node) || isQueryHandler(node)) && named(node.name)) {
      out.push(...recordFields(node.params));
    } else if (isWorkflow(node)) {
      for (const c of node.members.filter(isWorkflowCreateDecl))
        if (named(startRecordName(node.name, c.name)) || named(node.name))
          out.push(...recordFields(c.params));
    }
  }
  return out
    .map(namedAfter)
    .filter((n): n is Member => typeof (n as { name?: unknown }).name === "string");
}

/** `params`, a request record's fields in place of the parameter it types.  The handlers
 *  macros write name their record without a link to it, so it is found in the context. */
function recordFields(params: readonly Parameter[]): AstNode[] {
  return params.flatMap((p): AstNode[] => {
    if (!isNamedType(p.type?.base)) return [p];
    const { ref, $refText } = p.type.base.target;
    const beside = AstUtils.getContainerOfType(p, isBoundedContext)?.members ?? [];
    const type = ref ?? beside.find((m) => isPayloadDecl(m) && m.name === $refText);
    return isPayloadDecl(type) ? [...type.fields] : [p];
  });
}

/** The record or enum a member's declared type names, if it names one. */
function declaredType(member: AstNode): AstNode | undefined {
  const base = (member as { type?: { base?: AstNode } }).type?.base;
  return isNamedType(base) ? base.target.ref : undefined;
}

/** The sites inside one sent value: a value object's keys, and an enum value,
 *  written bare or as its wire string. */
export function valueSites(
  value: Expression,
  type: AstNode | undefined,
  target: AstNode,
  newName: string,
  push: (cst: CstNode | undefined, newText: string) => void,
): void {
  if (!type) return;
  if (isListLit(value)) {
    for (const e of value.elements) valueSites(e, type, target, newName, push);
  } else if (isObjectLit(value)) {
    const members = ((type as { members?: AstNode[] }).members ?? []) as Member[];
    for (const field of value.fields) {
      const member = members.find((m) => m.name === field.name);
      if (!member) continue;
      if (member === target) push(tokenOf(field, "name"), newName);
      valueSites(field.value, declaredType(member), target, newName, push);
    }
  } else if (isEnumDecl(type) && isEnumValue(target) && target.$container === type) {
    if (isStringLit(value) && value.value === target.name) {
      push(value.$cstNode, JSON.stringify(newName));
    }
    if (isNameRef(value) && value.name === target.name) push(tokenOf(value, "name"), newName);
  }
}
