// ---------------------------------------------------------------------------
// The reference sites the cross-reference index cannot see because the source
// spells them as plain names: macro arguments, bare names in an expression
// (bindings, static receivers, catalogue entries), a role's grants, a
// retrieval's sort and load paths, the record and fields of a `send`, the keys of a `test e2e` request body and
// its `api.<aggregate>` handle, and the `language` term that names a plural.  Rename and find-references read them here, so
// one resolution decides both.
// ---------------------------------------------------------------------------

import { type AstNode, AstUtils, type CstNode, GrammarUtils } from "langium";
import { lookupMacro } from "../../macros/registry.js";
import { lowerFirst, pluralsOf, snake, termKey } from "../../util/naming.js";
import { catalogueEntry, grantedPermission } from "../catalogue.js";
import { projectNodes } from "../composed-roots.js";
import {
  type Aggregate,
  isAggregate,
  isApi,
  isBuilderCall,
  isCallArg,
  isCriterion,
  isDomainServiceOperation,
  isEmitStmt,
  isEnumDecl,
  isEnumValue,
  isLanguageTerm,
  isLoadPath,
  isLValue,
  isMacroArgRef,
  isMacroArgRefList,
  isMacroCall,
  isMemberSuffix,
  isNameRef,
  isObjectLit,
  isPayloadDecl,
  isPermissionDecl,
  isPolicyReadRule,
  isPostfixChain,
  isProjection,
  isProjectionSelect,
  isProperty,
  isRetrieval,
  isRoleDecl,
  isSendRhs,
  isSendTarget,
  isStringLit,
  isTestE2E,
  isUiParamBinding,
  isUserBlock,
  type LanguageTerm,
  type ObjectFieldInit,
  type ObjectLit,
  type SendTarget,
} from "../generated/ast.js";
import { projectLanguage } from "../language-terms.js";
import { envForNode } from "../type-system.js";

/** One token to rewrite when the target takes a new name. */
export interface NameSite {
  cst: CstNode;
  newText: string;
}

/** Nodes whose `name` is a use of a declaration, not one.  Langium's default
 *  answers such a node as the declaration of its own name. */
export const USE_SITE_TYPES: ReadonlySet<string> = new Set([
  "MemberSuffix",
  "NameRef",
  "CallArg",
  "BuilderEntry",
  "EmitField",
  "ObjectFieldInit",
  "LoadSegment",
  "UiParamBinding",
  "LanguageTerm",
]);

/** The declaration kinds whose exposed name reads the `language` dictionary. */
const TERM_KINDS = new Set([
  "Aggregate",
  "EntityPart",
  "Workflow",
  "Projection",
  "Operation",
  "Create",
  "Destroy",
]);

/** The declarations of the project a `language` term names. */
export function termSubjects(term: LanguageTerm): AstNode[] {
  return projectNodes(term)
    .filter((n) => TERM_KINDS.has(n.$type) && isNamed(n) && termKey(n.name) === termKey(term.name))
    .toArray();
}

function isNamed(n: AstNode): n is AstNode & { name: string } {
  return typeof (n as { name?: unknown }).name === "string";
}

/** Declaration kinds a bare name denotes wherever it is not a local binding. */
export const STATIC_KINDS: ReadonlySet<string> = new Set([
  "Aggregate",
  "ValueObject",
  "EnumDecl",
  "DomainService",
  "Criterion",
  "Retrieval",
  "Workflow",
  "Projection",
  "EntityPart",
  "PortDecl",
  "FunctionDecl",
]);

/** Every plain-name site of `root` that names `target`. */
export function collectNameSites(root: AstNode, target: AstNode, newName: string): NameSite[] {
  const name = (target as { name?: unknown }).name;
  if (typeof name !== "string") return [];
  const out: NameSite[] = [];
  const push = (cst: CstNode | undefined, newText = newName): void => {
    if (cst) out.push({ cst, newText });
  };
  const at = (node: AstNode, property: string, index?: number): CstNode | undefined =>
    GrammarUtils.findNodeForProperty(node.$cstNode, property, index);

  for (const node of AstUtils.streamAllContents(root)) {
    if (!node.$cstNode) continue; // macro-written: no source token
    if (isMacroCall(node)) {
      // `with <capability>` names the declaration by its call name.
      if (target.$type === "Capability" && node.name === name) push(at(node, "name"));
      const params = lookupMacro(node.name)?.params ?? {};
      for (const arg of node.args) {
        const param = arg.name ? params[arg.name] : undefined;
        if (!param || (param.kind !== "ref" && param.kind !== "refList")) continue;
        const kinds = [param.of].flat() as string[];
        const types = kinds.map((k) => (isCatalogueKind(k) ? `${k}Decl` : k));
        if (!types.includes(target.$type)) continue;
        if (isMacroArgRef(arg.value) && arg.value.ref === name) push(at(arg.value, "ref"));
        if (isMacroArgRefList(arg.value)) {
          arg.value.refs.forEach((r, i) => {
            if (r === name) push(at(arg.value, "refs", i));
          });
        }
      }
    } else if (isNameRef(node)) {
      const written = (node as { $sourceName?: string }).$sourceName ?? node.name;
      if (written === name && denotes(node, written, target)) push(at(node, "name"));
    } else if (isLValue(node) && node.call && !node.thisRef) {
      const written = (node as { $sourceName?: string }).$sourceName ?? node.head;
      if (written === name && STATIC_KINDS.has(target.$type) && denotes(node, written, target))
        push(at(node, "head"));
      // `Pricing.quote(…)` written as a statement
      if (isDomainServiceOperation(target) && node.tail.length === 1 && node.tail[0] === name) {
        const service = target.$container as { name: string };
        if (node.head === service.name) push(at(node, "tail", 0));
      }
    } else if (isMemberSuffix(node) && node.member === name) {
      const chain = node.$container;
      if (!isPostfixChain(chain) || chain.suffixes[0] !== node || !isNameRef(chain.head)) continue;
      const head = chain.head.name;
      if (isDomainServiceOperation(target) && head === (target.$container as { name: string }).name)
        push(at(node, "member"));
      // `currentUser.<claim>`
      if (head === "currentUser" && target.$type === "UserField" && isUserBlock(target.$container))
        push(at(node, "member"));
    } else if (isRoleDecl(node) && isPermissionDecl(target)) {
      node.grants.forEach((grant, i) => {
        if (grantedPermission(node, grant)?.decl !== target) return;
        const cst = at(node, "grants", i);
        const prefix = grant.slice(0, grant.lastIndexOf(".") + 1);
        push(cst, `${prefix}${newName}`);
      });
    } else if (isLanguageTerm(node)) {
      const subjects = termSubjects(node);
      if (!subjects.includes(target)) continue;
      if (subjects.length === 1) push(at(node, "name"));
      else {
        // The other declarations of that name keep the term, so the renamed one
        // takes a copy: without it, its plural and its routes would change.
        const text = node.$cstNode.text;
        push(node.$cstNode, `${text} ${text.replace(node.name, newName)}`);
      }
    } else if (isPolicyReadRule(node)) {
      if (node.target === name && isAggregate(target) && denotes(node, name, target))
        push(at(node, "target"));
    } else if (isProjectionSelect(node)) {
      const projection = AstUtils.getContainerOfType(node, isProjection);
      if (node.field === name && projection && memberNamed(projection, name) === target)
        push(at(node, "field"));
    } else if (isEmitStmt(node)) {
      const event = node.event?.ref;
      for (const field of node.fields)
        if (event && field.name === name && memberNamed(event, name) === target)
          push(at(field, "name"));
    } else if (isSendTarget(node)) {
      const record = sentRecord(node);
      if (!record) continue;
      if (record === target) push(at(node, "record"));
      if (isSendRhs(node.$container))
        for (const field of node.$container.fields)
          if (field.name === name && memberNamed(record, name) === target) push(at(field, "name"));
    } else if (isCallArg(node)) {
      const built = node.name === name && factoryReceiver(node);
      if (built && memberNamed(built, name) === target) push(at(node, "name"));
    } else if (isBuilderCall(node)) {
      const built =
        projectDecl(node, node.type, "EntityPart") ??
        projectDecl(node, node.type, "ValueObject") ??
        projectDecl(node, node.type, "PayloadDecl");
      if (built === target && node.type === name) push(at(node, "type"));
      for (const entry of node.entries)
        if (built && entry.name === name && memberNamed(built, name) === target)
          push(at(entry, "name"));
    } else if (isUiParamBinding(node)) {
      if (
        node.name === name &&
        target.$type === "UiApiParam" &&
        boundUi(node) === target.$container
      )
        push(at(node, "name"));
    } else if (isLoadPath(node)) {
      const owner =
        AstUtils.getContainerOfType(node, isRetrieval) ??
        AstUtils.getContainerOfType(node, isCriterion);
      let record: AstNode | undefined = owner && typeRefTarget(owner.target);
      for (const segment of node.segments) {
        const member: AstNode | undefined = record && memberNamed(record, segment.name);
        if (member === target) push(at(segment, "name"));
        record = member && declaredType(member);
      }
    }
  }
  collectRequestSites(root, target, name, newName, out);
  return out;
}

function isCatalogueKind(kind: string): boolean {
  return kind === "Policy" || kind === "Permission" || kind === "Role";
}

/** The `command` / `query` record a `send [Ctx.]Record` names: the qualified
 *  context's, else the one its own context sees. */
function sentRecord(send: SendTarget): AstNode | undefined {
  if (!send.context) return projectDecl(send, send.record, "PayloadDecl");
  return send.context.ref?.members.find((m) => isPayloadDecl(m) && m.name === send.record);
}

/** The aggregate or value object a `<Name>.create(…)` argument builds. */
function factoryReceiver(arg: AstNode): AstNode | undefined {
  const call = arg.$container;
  const chain = call?.$container;
  if (!call || !isMemberSuffix(call) || call.member !== "create") return undefined;
  if (!chain || !isPostfixChain(chain) || chain.suffixes[0] !== call || !isNameRef(chain.head))
    return undefined;
  const written = (chain.head as { $sourceName?: string }).$sourceName ?? chain.head.name;
  return projectDecl(chain, written, "Aggregate") ?? projectDecl(chain, written, "ValueObject");
}

/** The `ui` a deployable's `ui: <Name> { … }` binding block names. */
function boundUi(binding: AstNode): AstNode | undefined {
  return (binding.$container as { ref?: { ref?: AstNode } } | undefined)?.ref?.ref;
}

/** Whether the bare `written` at `node` means `target`: the binding in scope,
 *  else the declaration or catalogue entry of that name. */
function denotes(node: AstNode, written: string, target: AstNode): boolean {
  const bound = envForNode(node).resolve(written);
  if (bound?.origin === target) return true;
  if (bound?.origin && isValueBinding(bound.origin)) return false;
  if (isRoleDecl(target) || isPermissionDecl(target))
    return catalogueEntry(written, node)?.decl === target;
  if (isApi(target)) return target.name === written;
  if (!STATIC_KINDS.has(target.$type)) return false;
  return projectDecl(node, written, target.$type) === target;
}

function isValueBinding(origin: AstNode): boolean {
  return (
    origin.$type === "Parameter" ||
    origin.$type === "LetStmt" ||
    origin.$type === "Lambda" ||
    origin.$type === "Property"
  );
}

/** The declaration of `type` named `name` as seen from `from`: the enclosing
 *  context's first, else the project's. */
function projectDecl(from: AstNode, name: string, type: string): AstNode | undefined {
  const all = projectNodes(from)
    .filter((n) => n.$type === type && (n as { name?: string }).name === name)
    .toArray();
  const context = AstUtils.getContainerOfType(
    from,
    (n): n is AstNode => n.$type === "BoundedContext",
  );
  const local = all.find(
    (n) =>
      AstUtils.getContainerOfType(n, (c): c is AstNode => c.$type === "BoundedContext") === context,
  );
  return local ?? all[0];
}

function typeRefTarget(type: unknown): AstNode | undefined {
  const base = (type as { base?: { target?: { ref?: AstNode } } } | undefined)?.base;
  return base?.target?.ref;
}

function memberNamed(record: AstNode, name: string): AstNode | undefined {
  const members =
    (record as { members?: AstNode[] }).members ?? (record as { fields?: AstNode[] }).fields ?? [];
  return members.find((m) => (m as { name?: string }).name === name);
}

/** The record a member's declared type names, if it names one. */
function declaredType(member: AstNode): AstNode | undefined {
  if (member.$type === "Containment")
    return (member as { partType?: { ref?: AstNode } }).partType?.ref;
  return typeRefTarget((member as { type?: unknown }).type);
}

/** The declaration a plain-name use at `leaf` names; `undefined` when the token
 *  is no such use, or names nothing this module resolves. */
export function plainDeclarationAt(leaf: CstNode): AstNode | undefined {
  const node = leaf.astNode;
  const use =
    USE_SITE_TYPES.has(node.$type) ||
    isLValue(node) ||
    isSendTarget(node) ||
    isMacroArgRef(node) ||
    isMacroArgRefList(node);
  return use ? declarationAt(AstUtils.findRootNode(node), leaf.offset, leaf.text) : undefined;
}

/** The declaration the token at `offset` of `root` names through a plain-name
 *  site, so a rename or a reference search can start from a usage. */
export function declarationAt(root: AstNode, offset: number, text: string): AstNode | undefined {
  const name = text.startsWith('"') ? text.slice(1, -1) : text;
  return projectNodes(root)
    .filter((n) => (n as { name?: unknown }).name === name && !USE_SITE_TYPES.has(n.$type))
    .toArray()
    .find((candidate) =>
      collectNameSites(root, candidate, "_").some((site) => site.cst.offset === offset),
    );
}

/** The plurals the project's own `language` blocks declare, by term key. */
function declaredPlurals(root: AstNode): ReadonlyMap<string, string> {
  return new Map([...pluralsOf(projectLanguage(root))].map(([term, p]) => [termKey(term), p]));
}

/** `test e2e` request sites: the `api.<handle>` segment naming an aggregate, the
 *  keys of a create body, and an enum value sent as its wire string. */
function collectRequestSites(
  root: AstNode,
  target: AstNode,
  name: string,
  newName: string,
  out: NameSite[],
): void {
  const aggregates = projectNodes(root).filter(isAggregate).toArray();
  const plurals = declaredPlurals(root);
  const byHandle = (slug: string): Aggregate | undefined =>
    aggregates.find((a) => {
      const exposed = plurals.get(termKey(a.name)) ?? a.name;
      return [a.name, exposed].some((n) => slug === lowerFirst(n) || slug === snake(n));
    });
  const relevant = isAggregate(target) || isProperty(target) || isEnumValue(target);
  if (!relevant) return;

  const body = (lit: ObjectLit, record: AstNode): void => {
    for (const field of lit.fields as ObjectFieldInit[]) {
      const member = memberNamed(record, field.name);
      if (!member) continue;
      if (member === target) {
        const cst = GrammarUtils.findNodeForProperty(field.$cstNode, "name");
        if (cst) out.push({ cst, newText: newName });
      }
      const type = declaredType(member);
      if (!type) continue;
      if (isObjectLit(field.value)) body(field.value, type);
      else if (isStringLit(field.value) && isEnumDecl(type) && isEnumValue(target)) {
        if (target.$container === type && field.value.value === name && field.value.$cstNode)
          out.push({ cst: field.value.$cstNode, newText: JSON.stringify(newName) });
      }
    }
  };

  for (const test of AstUtils.streamAllContents(root).filter(isTestE2E)) {
    for (const node of AstUtils.streamAllContents(test)) {
      if (!isMemberSuffix(node)) continue;
      const chain = node.$container;
      if (!isPostfixChain(chain) || !isNameRef(chain.head) || chain.head.name !== "api") continue;
      if (chain.suffixes[0] !== node) continue;
      const aggregate = byHandle(node.member);
      if (!aggregate) continue;
      if (aggregate === target) {
        const cst = GrammarUtils.findNodeForProperty(node.$cstNode, "member");
        // A handle spelled as the declared plural stays: the term keeps it.
        if (cst && node.member === lowerFirst(aggregate.name))
          out.push({ cst, newText: lowerFirst(newName) });
        else if (cst && node.member === snake(aggregate.name))
          out.push({ cst, newText: snake(newName) });
      }
      const call = chain.suffixes[1];
      // `api.<aggregate>.getById(id).<field>` reads the response by field name
      const read = chain.suffixes[2];
      if (
        call &&
        isMemberSuffix(call) &&
        call.member === "getById" &&
        read &&
        isMemberSuffix(read) &&
        read.member === name &&
        memberNamed(aggregate, name) === target
      ) {
        const cst = GrammarUtils.findNodeForProperty(read.$cstNode, "member");
        if (cst) out.push({ cst, newText: newName });
      }
      if (call && isMemberSuffix(call) && call.member === "create") {
        const first = call.args?.[0]?.value;
        if (first && isObjectLit(first)) body(first, aggregate);
      }
    }
  }
}
