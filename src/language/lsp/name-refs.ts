// ---------------------------------------------------------------------------
// The reference sites the cross-reference index cannot see because the source
// spells them as plain names: macro arguments, bare names in an expression
// (bindings, static receivers, catalogue entries), a role's grants, a
// retrieval's sort and load paths, the record and fields of a `send`, the
// record a route sends and the fields its path and its request binding fill, the
// operation and arguments of a call on an api (`api-call-refs.ts`), the page and the
// areas of a typed link, the state field a workflow or a projection assigns, and the
// `language` term that names a plural.  Rename and find-references read them
// here, so one resolution decides both.
// ---------------------------------------------------------------------------

import { type AstNode, AstUtils, type CstNode, CstUtils, GrammarUtils } from "langium";
import { lookupMacro } from "../../macros/registry.js";
import { termKey } from "../../util/naming.js";
import { startRecordName } from "../../util/start-record.js";
import { catalogueEntry, grantedPermission } from "../catalogue.js";
import { projectNodes } from "../composed-roots.js";
import { chainProperties, declaredCreateParams } from "../factory-call.js";
import {
  isAggregate,
  isApi,
  isApiStatus,
  isArea,
  isBoundedContext,
  isBuilderCall,
  isCallArg,
  isCriterion,
  isDomainServiceOperation,
  isEmitStmt,
  isEntityPart,
  isLanguageTerm,
  isLoadPath,
  isLValue,
  isMacroArgCall,
  isMacroArgRef,
  isMacroArgRefList,
  isMacroCall,
  isMemberSuffix,
  isNameRef,
  isPage,
  isPayloadDecl,
  isPermissionDecl,
  isPolicyReadRule,
  isPostfixChain,
  isProjection,
  isProjectionSelect,
  isProperty,
  isRecordRef,
  isResource,
  isRetrieval,
  isRoleDecl,
  isRoute,
  isSeed,
  isSeedRow,
  isSendRhs,
  isSendTarget,
  isUi,
  isUserBlock,
  isWithExpr,
  isWorkflow,
  isWorkflowCreateDecl,
  type LanguageTerm,
  type PayloadDecl,
  type RecordRef,
  type Route,
  type SendTarget,
  type WorkflowCreateDecl,
} from "../generated/ast.js";
import { namedAfter } from "../macro-origin.js";
import { declarationsOnPath, isLinkPosition, resolvePageLink } from "../page-link.js";
import { pageMacroSites, writtenNodes } from "../page-macro-sites.js";
import { envForNode } from "../type-system.js";
import { typingFor } from "../typing/shared.js";
import { changeableDecl } from "../typing/ty.js";
import { contextValueObjects } from "../ui-value-object.js";
import { collectApiCallSites, valueSites } from "./api-call-refs.js";
import { lvalueDecl } from "./member-refs.js";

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
  "WithField",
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
  "PartOperation",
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
  const home = AstUtils.getContainerOfType(target, isBoundedContext)?.name;
  // `Name` or `Context.Name`, of which only the name is rewritten.
  const names = (written: string): boolean => written === name || written === `${home}.${name}`;
  const nameIn = (cst: CstNode | undefined): CstNode | undefined =>
    cst && CstUtils.flattenCst(cst).toArray().at(-1);

  // `columns(of: Order, except: [notes])` in a page body
  for (const site of pageMacroSites(root)) {
    // `menu(except: [Reports.Weekly])`: the names of pages, read in the ui around it
    if (site.macro === "menu" && (isPage(target) || isArea(target))) {
      const ui = AstUtils.getContainerOfType(site.element, isUi);
      for (const left of site.except) {
        const named = ui && declarationsOnPath(ui, left.name.split("."));
        const i = named?.findIndex((d) => d === target) ?? -1;
        if (i >= 0) push(nameTokens(left.at)[i]);
      }
    }
    // `Ordering.Task.Phase`: the last name is the declaration's, the ones before it name
    // what it stands in.
    if (!site.of) continue;
    const { declaration, at: of } = site.of;
    const path = nameTokens(of);
    path.forEach((leaf, i) => {
      if (leaf.text !== name) return;
      const last = i === path.length - 1;
      if (
        last
          ? declaration === target
          : AstUtils.hasContainerOfType(declaration, (n) => n === target)
      )
        push(leaf);
    });
    if (memberNamed(declaration, name) !== target) continue;
    for (const left of site.except) if (left.name === name) push(left.at.$cstNode);
  }
  for (const node of writtenNodes(root)) {
    if (!node.$cstNode) continue; // macro-written: no source token
    if (isMacroCall(node)) {
      // `with <capability>` names the declaration by its call name.
      if (target.$type === "Capability" && node.name === name) push(at(node, "name"));
      const params = lookupMacro(node.name)?.params ?? {};
      for (const arg of node.args) {
        const param = arg.name ? params[arg.name] : undefined;
        if (param?.kind === "fields") {
          const of = node.args.find((a) => a.name === "of")?.value;
          const agg = of && isMacroArgRef(of) ? of.ref.split(".").pop() : undefined;
          const value = arg.value;
          // `searchFields(of: Task)`
          if (isMacroArgCall(value) && isAggregate(target))
            for (const { value: v } of value.args)
              if (isMacroArgRef(v) && names(v.ref)) push(nameIn(at(v, "ref")));
          // `[title]`, `except: [title]`: a field of the aggregate, or of each one.
          const owner = AstUtils.getContainerOfType(target, isAggregate);
          if (!isProperty(target) || (agg !== undefined && owner?.name !== agg)) continue;
          if (AstUtils.getContainerOfType(node, isBoundedContext) !== owner?.$container) continue;
          const lists = isMacroArgCall(value) ? value.args.map((a) => a.value) : [value];
          for (const list of lists)
            if (isMacroArgRefList(list))
              list.refs.forEach((r, i) => {
                if (r === name) push(nameIn(at(list, "refs", i)));
              });
          continue;
        }
        if (!param || (param.kind !== "ref" && param.kind !== "refList")) continue;
        const kinds = [param.of].flat() as string[];
        const types = kinds.map((k) => (isCatalogueKind(k) ? `${k}Decl` : k));
        if (!types.includes(target.$type)) continue;
        if (isMacroArgRef(arg.value) && names(arg.value.ref)) push(nameIn(at(arg.value, "ref")));
        if (isMacroArgRefList(arg.value)) {
          arg.value.refs.forEach((r, i) => {
            if (names(r)) push(nameIn(at(arg.value, "refs", i)));
          });
        }
      }
    } else if (isNameRef(node)) {
      const written = (node as { $sourceName?: string }).$sourceName ?? node.name;
      const names = isPage(target)
        ? isLinkPosition(node) && pageNavigatedTo(node, name) === target
        : denotes(node, written, target);
      if (written === name && names) push(at(node, "name"));
    } else if (isPostfixChain(node) && (isPage(target) || isArea(target))) {
      const link = resolvePageLink(node);
      const named = link && declarationsOnPath(link.ui, link.path);
      const i = named?.findIndex((d) => d === target) ?? -1;
      if (i >= 0) push(nameTokens(node)[i]);
    } else if (
      isLValue(node) &&
      !node.thisRef &&
      node.head === name &&
      lvalueDecl(node) === target
    ) {
      // `state := "sent"` in a workflow or a fold
      push(at(node, "head"));
    } else if (isLValue(node) && node.call && !node.thisRef) {
      const written = (node as { $sourceName?: string }).$sourceName ?? node.head;
      if (
        written === name &&
        (STATIC_KINDS.has(target.$type) || isApi(target)) &&
        denotes(node, written, target)
      )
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
    } else if (isProjection(node) && node === target.$container) {
      if (node.key === name && memberNamed(node, name) === target) push(at(node, "key"));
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
      const spelled = recordSpelling(record, target, newName);
      if (spelled) push(at(node, "record"), spelled);
      if (isSendRhs(node.$container))
        for (const field of node.$container.fields)
          if (field.name === name && carries(record, name, target)) push(at(field, "name"));
    } else if (isRecordRef(node)) {
      // `route POST "/orders/{id}/ship" send Ordering.ShipOrder`
      const record = sentRecord(node);
      const spelled = record && recordSpelling(record, target, newName);
      if (spelled) push(at(node, "record"), spelled);
      // `{ payload: raw body }` fills a field of the record
      if (record && isRoute(node.$container))
        for (const bind of node.$container.binds)
          if (bind.field === name && carries(record, name, target)) push(at(bind, "field"));
      // `{task}` in the path of a route fills the field of that name, unless it is the wire
      // name of a binding (`job: path "task"`)
      const route = node.$container;
      if (record && isRoute(route) && carries(record, name, target)) {
        const path = at(route, "path");
        const wire = route.binds.some((b) => b.source === "path" && b.wire === name);
        if (path && !wire) {
          const text = path.text.replaceAll(`{${name}}`, `{${newName}}`);
          if (text !== path.text) push(path, text);
        }
      }
    } else if (isCallArg(node)) {
      const built = node.name === name && factoryReceiver(node);
      if (built && inputNamed(built, name) === target) push(at(node, "name"));
    } else if (isApiStatus(node)) {
      // `httpStatus OutOfStock -> 409`, `httpStatus CreateItem -> 201`
      if (node.error === name && isPayloadDecl(target)) push(at(node, "error"));
    } else if (isResource(node)) {
      // `shape: { Cart: document }`, `inheritanceUsing: { Base: sharedTable }`,
      // `index: [Cart.(code, label)]`
      const stored = (node.context?.ref?.members ?? [])
        .filter(isAggregate)
        .flatMap((a) => [a, ...a.members.filter(isEntityPart)]);
      for (const entry of [...node.shapes, ...node.layouts])
        if (entry.aggregate === name && stored.some((e) => e === target))
          push(at(entry, "aggregate"));
      for (const spec of node.indexes) {
        const entity = stored.find((e) => e.name === spec.entity);
        if (!entity) continue;
        if (entity === target) push(at(spec, "entity"));
        const column = isAggregate(entity)
          ? chainProperties(entity).find((f) => f.name === name)
          : memberNamed(entity, name);
        if (column !== target) continue;
        spec.columns.forEach((c, i) => {
          if (c === name) push(at(spec, "columns", i));
        });
      }
    } else if (isSeedRow(node)) {
      // `seed raw` writes columns; any other row is what the aggregate's create takes
      const built = node.aggregate?.ref;
      const raw = isSeed(node.$container) && node.$container.raw;
      for (const field of node.value?.fields ?? []) {
        const input =
          built && (raw ? memberNamed(built, field.name) : inputNamed(built, field.name));
        if (!input) continue;
        if (input === target) push(at(field, "name"));
        valueSites(field.value, declaredType(input), target, newName, push);
      }
    } else if (isBuilderCall(node)) {
      const built =
        projectDecl(node, node.type, "EntityPart") ??
        projectDecl(node, node.type, "ValueObject") ??
        projectDecl(node, node.type, "PayloadDecl") ??
        contextValueObjects(node).at(0);
      if (built === target)
        push(
          at(node, "type"),
          node.type.replace(/[^.]*$/, () => newName),
        );
      for (const entry of node.entries)
        if (built && entry.name === name && memberNamed(built, name) === target)
          push(at(entry, "name"));
    } else if (isWithExpr(node)) {
      const type = typingFor(node).synthAt(node);
      const decl = type && changeableDecl(type);
      if (decl && memberNamed(decl, name) === target)
        for (const change of node.changes)
          for (const field of change.fields) if (field.name === name) push(at(field, "name"));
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
  return [...out, ...collectApiCallSites(root, target, newName)];
}

/** The routes of `root` whose path has a `{newName}` that the field of the record
 *  they send that is `target`, or is written from it, does not fill: under that name the placeholder would fill it. */
export function routesTaking(root: AstNode, target: AstNode, newName: string): AstNode[] {
  const name = (target as { name?: unknown }).name;
  if (typeof name !== "string") return [];
  const filled = (route: Route): boolean => {
    const record = sentRecord(route.sends);
    return record !== undefined && carries(record, name, target);
  };
  return AstUtils.streamAst(root)
    .filter(isRoute)
    .filter(
      (route) =>
        !!route.$cstNode && // macro-written: its path follows the new name
        route.path.includes(`{${newName}}`) &&
        filled(route) &&
        !route.binds.some((b) => b.field === name && b.source === "path" && b.wire === newName),
    )
    .toArray();
}

/** The names a dotted path starts with, one token each. */
const nameTokens = (path: AstNode): CstNode[] =>
  path.$cstNode
    ? CstUtils.flattenCst(path.$cstNode)
        .filter((leaf) => leaf.text !== "." && !leaf.hidden)
        .toArray()
    : [];

/** The page a bare `navigate(Board)` opens: of several of that name, the last. */
export function pageNavigatedTo(node: AstNode, name: string): AstNode | undefined {
  const ui = AstUtils.getContainerOfType(node, isUi);
  return (
    ui &&
    AstUtils.streamAllContents(ui)
      .filter((n) => isPage(n) && n.name === name)
      .toArray()
      .at(-1)
  );
}

function isCatalogueKind(kind: string): boolean {
  return kind === "Policy" || kind === "Permission" || kind === "Role";
}

/** The `command` / `query` record a `send [Ctx.]Record` names: the qualified
 *  context's, else the one its own context sees.  The record a workflow's positional
 *  `create` starts on is declared nowhere, so that `create` stands for it. */
export function sentRecord(
  send: SendTarget | RecordRef,
): PayloadDecl | WorkflowCreateDecl | undefined {
  const context = send.context
    ? send.context.ref
    : AstUtils.getContainerOfType(send, isBoundedContext);
  const own = context?.members.find(
    (m): m is PayloadDecl => isPayloadDecl(m) && m.name === send.record,
  );
  const declared =
    own ?? (send.context ? undefined : projectDecl(send, send.record, "PayloadDecl"));
  if (declared) return declared as PayloadDecl;
  return (context?.members ?? [])
    .filter(isWorkflow)
    .flatMap((w) => w.members.filter(isWorkflowCreateDecl))
    .find((c) => startRecordName(c.$container.name, c.name) === send.record);
}

/** How a use of `record` reads once `target` is called `newName`; `undefined` where its
 *  name does not say `target`'s. */
function recordSpelling(
  record: PayloadDecl | WorkflowCreateDecl,
  target: AstNode,
  newName: string,
): string | undefined {
  if (isPayloadDecl(record)) return record === target ? newName : undefined;
  if (record === target) return startRecordName(record.$container.name, newName);
  return record.$container === target ? startRecordName(newName, record.name) : undefined;
}

/** What the input `name` of the factory of `built` is: the parameter of its create that
 *  the author wrote, else the field. */
const inputNamed = (built: AstNode, name: string): AstNode | undefined =>
  (isAggregate(built) ? declaredCreateParams(built)?.find((p) => p.name === name) : undefined) ??
  memberNamed(built, name);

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

/** Whether the field `name` of the request `record` is `target`, or is written from it (the
 *  command of an operation has a field per parameter). */
function carries(record: AstNode, name: string, target: AstNode): boolean {
  const field = memberNamed(record, name);
  return field !== undefined && namedAfter(field) === target;
}

function typeRefTarget(type: unknown): AstNode | undefined {
  const base = (type as { base?: { target?: { ref?: AstNode } } } | undefined)?.base;
  return base?.target?.ref;
}

function memberNamed(record: AstNode, name: string): AstNode | undefined {
  const members =
    (record as { members?: AstNode[] }).members ??
    (record as { fields?: AstNode[] }).fields ??
    (record as { params?: AstNode[] }).params ??
    [];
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
    isRecordRef(node) ||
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
