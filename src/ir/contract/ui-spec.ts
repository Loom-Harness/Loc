// The UI half of the Frontend Contract: what of a page, component, store and
// their resolved expression trees a frontend target receives.
//
// The expression and statement trees ship resolved — every ref carries its
// `refKind`, every member its receiver and member type, every call its
// `callKind` — so a target never re-resolves.  Types are nominal (`TypeIR`
// names a declaration), so an edge points at a wire record in the contract's
// other half rather than embedding a domain node.  What a UI body cannot
// legitimately hold — a repository read, a domain-service or workflow call, a
// capability filter, provenance capture — is denied, not dropped: its
// presence means lowering put a domain fact where the client would see it.
// Source origins are dropped: they name local files.

import type {
  ActionIR,
  ComponentIR,
  DerivedIR,
  ExprIR,
  FrameIR,
  MenuMetaIR,
  MessageIR,
  PageApiForm,
  PageApiFormSubject,
  PageApiSent,
  PageIR,
  PageMetadataIR,
  ParamIR,
  PathIR,
  RefetchTargetIR,
  ReturnVariantIR,
  StateFieldIR,
  StmtIR,
  StoreIR,
  StyleIR,
  SubframeIR,
  TypeIR,
  UiApiParamIR,
  UiFunctionIR,
  UiIR,
  UiNotificationIR,
  UiReadModelListenerIR,
} from "../types/loom-ir.js";
import { lit } from "../types/loom-ir.js";
import { isPrincipalIsSystem } from "../util/system-principal.js";
import {
  deny,
  drop,
  FrontendContractError,
  keep,
  lazy,
  list,
  oneOf,
  type Rule,
  record,
  type Spec,
  union,
} from "./allowlist.js";

const DOMAIN_READ = "a domain read never ships to a frontend";

export const typeRule: Rule = union<TypeIR>("TypeIR", {
  primitive: { name: keep, max: keep, precision: keep, scale: keep },
  id: { targetName: keep, context: keep, typeName: drop, unchecked: keep },
  enum: { name: keep, context: keep, declaredAs: keep },
  valueobject: { name: keep, context: keep, declaredAs: keep },
  entity: { name: keep, context: keep, declKind: keep, createAnswer: keep },
  array: { element: lazy(() => typeRule) },
  optional: { inner: lazy(() => typeRule) },
  genericInstance: { ctor: keep, arg: lazy(() => typeRule) },
  union: { variants: list(lazy(() => typeRule)) },
  none: {},
  slot: {},
  action: { arg: lazy(() => typeRule) },
});

/** A browser user is never the system principal, and the session carries no
 *  such claim, so a gate's `currentUser.isSystem` ships as the `false` it is. */
const expr: Rule = (value, at) =>
  exprRule(value && isPrincipalIsSystem(value as ExprIR) ? lit("bool", "false") : value, at);
const exprs = list(expr);
const stmts: Rule = list(lazy(() => stmtRule));
const named = list(
  record<{ name: string; value: ExprIR }>("NamedExpr", { name: keep, value: expr }),
);
const style = record<StyleIR>("StyleIR", {
  entries: list(record<StyleIR["entries"][number]>("StyleEntry", { key: keep, value: expr })),
});

/** Call kinds a UI body may make: its own functions, value-object
 *  constructors, sibling and store actions, ambient resource verbs and the
 *  unresolved free calls the walker renders as primitives. */
const UI_CALL_KINDS = [
  "function",
  "value-object-ctor",
  "action",
  "store-action",
  "page-api-op",
  "resource-op",
  "free",
];

type ExprCase<K extends ExprIR["kind"]> = Extract<ExprIR, { kind: K }>;
type MatchArm = ExprCase<"match">["arms"][number];
type VariantArm = ExprCase<"match">["variantArms"][number];
type ResourceOp = Extract<ExprCase<"call">, { callKind: "resource-op" }>["resourceOp"];
type PageApiOp = Extract<ExprCase<"call">, { callKind: "page-api-op" }>["pageApiOp"];
type StoreAction = Extract<ExprCase<"call">, { callKind: "store-action" }>["storeAction"];

/** An awaited write's request and answer. */
export const pageApiSentRule: Rule = record<PageApiSent>("PageApiSent", {
  params: list(
    record<PageApiOp["params"][number]>("PageApiSentParam", {
      name: keep,
      location: keep,
      type: typeRule,
      wire: keep,
    }),
  ),
  context: keep,
  answer: typeRule,
  idObject: keep,
  ifMatch: keep,
  form: record<PageApiForm>("PageApiForm", {
    record: keep,
    stored: keep,
    subjects: list(
      record<PageApiFormSubject>("PageApiFormSubject", { param: keep, aggregate: keep }),
    ),
  }),
});

export const exprRule: Rule = union<ExprIR>("ExprIR", {
  literal: { lit: keep, value: keep, typeNameOf: drop, origin: drop },
  this: { origin: drop },
  id: { origin: drop },
  ref: {
    name: keep,
    // Only a workflow or handler body names a binding apart.
    written: drop,
    type: typeRule,
    refKind: keep,
    enumName: keep,
    enumCandidates: keep,
    resourceName: keep,
    resourceKind: keep,
    resourceApiName: keep,
    storeName: keep,
    wfScope: deny("a workflow helper never ships to a frontend"),
    origin: drop,
  },
  member: {
    receiver: expr,
    member: keep,
    receiverType: typeRule,
    memberType: typeRule,
    origin: drop,
  },
  "method-call": {
    receiver: expr,
    member: keep,
    args: exprs,
    receiverType: typeRule,
    isCollectionOp: keep,
    isIntrinsicMatcher: keep,
    throwKind: keep,
    argNames: keep,
    awaited: keep,
    bypassRead: deny(DOMAIN_READ),
    resultType: typeRule,
    origin: drop,
  },
  call: {
    name: keep,
    args: exprs,
    argNames: keep,
    awaited: keep,
    style,
    context: drop,
    moneyZero: drop,
    withCopy: drop,
    stdlibSnapshot: drop,
    stdlibMatches: drop,
    resultType: typeRule,
    callKind: oneOf(UI_CALL_KINDS, "a UI body calls no domain code"),
    wfScope: deny("a workflow helper never ships to a frontend"),
    targetPrivate: deny("a private operation never ships to a frontend"),
    called: deny("a UI body calls no domain code"),
    on: deny("a UI body calls no domain code"),
    part: deny("a UI body calls no domain code"),
    resourceOp: record<ResourceOp>("ResourceOp", {
      resourceName: keep,
      resourceKind: keep,
      verb: keep,
      capability: keep,
      interface: keep,
      boundApi: keep,
    }),
    remoteApiOp: deny("a service-to-service call never ships to a frontend"),
    pageApiOp: record<PageApiOp>("PageApiOp", {
      apiName: keep,
      operationId: keep,
      method: keep,
      path: keep,
      params: list(
        record<PageApiOp["params"][number]>("PageApiOpParam", {
          name: keep,
          location: keep,
          type: typeRule,
          wire: keep,
        }),
      ),
      errorStatuses: keep,
      tenantLink: keep,
      sortColumns: keep,
      sent: pageApiSentRule,
      kind: keep,
      aggregate: keep,
      verb: keep,
      responseType: typeRule,
      bare: keep,
      startsWorkflow: keep,
      creates: keep,
      destroys: keep,
      paged: keep,
    }),
    serviceRef: deny("a domain-service call never ships to a frontend"),
    portRef: deny("a port call never ships to a frontend"),
    repoRead: deny(DOMAIN_READ),
    storeAction: record<StoreAction>("StoreAction", { store: keep, action: keep, awaits: keep }),
    origin: drop,
  },
  "action-ref": {
    actionName: keep,
    paramType: typeRule,
    callArgs: exprs,
    storeName: keep,
    awaits: keep,
    origin: drop,
  },
  lambda: { param: keep, body: expr, block: stmts, origin: drop },
  new: { partName: keep, fields: named, nested: keep, origin: drop },
  object: { fields: named, absent: drop, withCopy: drop, record: keep, origin: drop },
  list: { elements: exprs, elementType: typeRule, origin: drop },
  "authz-filter": { deny: "a capability filter never ships to a frontend" },
  exists: { deny: DOMAIN_READ },
  paren: { inner: expr, can: drop, typed: drop, exposed: drop, origin: drop },
  unary: { op: keep, operand: expr, origin: drop },
  binary: {
    op: keep,
    left: expr,
    right: expr,
    leftType: typeRule,
    rightType: typeRule,
    resultType: typeRule,
    origin: drop,
  },
  ternary: {
    cond: expr,
    // biome-ignore lint/suspicious/noThenProperty: `then` is the IR ternary's branch field, not a thenable.
    then: expr,
    otherwise: expr,
    origin: drop,
  },
  coalesce: { left: expr, fallback: expr, leftType: typeRule, origin: drop },
  convert: { target: keep, from: keep, value: expr, optional: keep, origin: drop },
  duration: { unit: keep, amount: expr, origin: drop },
  i18nFormat: { inner: expr, format: keep, origin: drop },
  modelText: {
    key: keep,
    defaultText: keep,
    values: deny("the frontend that renders it finds a text's placeholders itself"),
    origin: drop,
  },
  match: {
    arms: list(record<MatchArm>("MatchArm", { cond: expr, value: expr })),
    otherwise: expr,
    overEnum: drop,
    subject: expr,
    subjectType: typeRule,
    subjectShape: keep,
    variantArms: list(
      record<VariantArm>("VariantArm", {
        varType: typeRule,
        binding: keep,
        written: drop,
        value: expr,
        isError: keep,
        ok: keep,
      }),
    ),
    origin: drop,
  },
});

export const messageRule = record<MessageIR>("MessageIR", { key: keep, text: keep });
const path = record<PathIR>("PathIR", { segments: keep, into: drop });
const PROVENANCE = "provenance capture is server-side";

type StmtCase<K extends StmtIR["kind"]> = Extract<StmtIR, { kind: K }>;
type VariantStmtArm = StmtCase<"variant-match">["arms"][number];

const stmtRule: Rule = union<StmtIR>("StmtIR", {
  precondition: { expr, source: keep, message: messageRule, origin: drop },
  requires: {
    expr,
    source: keep,
    maskWriteOf: deny("mask enforcement is server-side"),
    maskWriteIfSent: deny("mask enforcement is server-side"),
    maskLookup: deny("mask enforcement is server-side"),
    calledOp: deny("a called operation's gate is judged server-side"),
    origin: drop,
  },
  let: { name: keep, expr, type: typeRule, origin: drop },
  assign: { target: path, value: expr, targetType: typeRule, prov: deny(PROVENANCE), origin: drop },
  add: {
    target: path,
    value: expr,
    elementType: typeRule,
    collection: keep,
    prov: deny(PROVENANCE),
    origin: drop,
  },
  remove: {
    target: path,
    value: expr,
    elementType: typeRule,
    collection: keep,
    prov: deny(PROVENANCE),
    origin: drop,
  },
  emit: { deny: "a domain event is raised server-side" },
  append: { deny: "a row is appended server-side" },
  "for-each": { deny: "a UI body holds no loop" },
  call: {
    // A UI body has no operations in scope: lowering gives a page effect
    // (`toast`, `navigate`) or an extern ui function the `private-operation`
    // target when nothing else resolves the name, and never a private one.
    target: oneOf(
      ["function", "action", "store-action", "private-operation"],
      "a UI body calls no domain code",
    ),
    name: keep,
    args: exprs,
    store: keep,
    awaits: keep,
    targetPrivate: (v, at) => {
      if (v === true)
        throw new FrontendContractError(at, "a private operation never ships to a frontend");
      return v;
    },
    called: deny("a UI body calls no domain code"),
    origin: drop,
  },
  expression: { expr, origin: drop },
  "variant-match": {
    subject: expr,
    subjectType: typeRule,
    subjectShape: keep,
    arms: list(
      record<VariantStmtArm>("VariantStmtArm", {
        varType: typeRule,
        binding: keep,
        written: drop,
        body: stmts,
        isError: keep,
        ok: keep,
      }),
    ),
    elseBody: stmts,
    origin: drop,
  },
  if: { overEnum: drop, cond: expr, thenBody: stmts, elseBody: stmts, origin: drop },
  return: {
    value: expr,
    variantTag: keep,
    variantShape: keep,
    armVariants: list(
      record<ReturnVariantIR>("ReturnVariantIR", {
        variantTag: keep,
        variantShape: keep,
        arms: keep,
      }),
    ),
    origin: drop,
  },
});

const param = record<ParamIR>("ParamIR", { name: keep, type: typeRule, default: expr });
const state = record<StateFieldIR>("StateFieldIR", {
  name: keep,
  type: typeRule,
  init: expr,
  persist: keep,
});
const derived = record<DerivedIR>("DerivedIR", { name: keep, type: typeRule, expr });
const action = record<ActionIR>("ActionIR", { name: keep, params: list(param), body: stmts });

const pageSpec: Spec<PageIR> = {
  name: keep,
  params: list(param),
  route: keep,
  title: expr,
  requires: expr,
  state: list(state),
  derived: list(derived),
  actions: list(action),
  body: expr,
  menuMeta: record<MenuMetaIR>("MenuMetaIR", { entries: named }),
  emitPath: keep,
  area: keep,
  metadata: record<PageMetadataIR>("PageMetadataIR", {
    description: keep,
    ogImage: keep,
    canonical: keep,
  }),
  origin: drop,
};

const refetchTarget = record<RefetchTargetIR>("RefetchTargetIR", {
  aggregate: keep,
  queryTag: keep,
});

const componentSpec: Spec<ComponentIR> = {
  name: keep,
  params: list(param),
  state: list(state),
  derived: list(derived),
  actions: list(action),
  body: expr,
  extern: keep,
  externPath: keep,
  origin: drop,
};

export const componentRule = record<ComponentIR>("ComponentIR", componentSpec);

export const uiRule = record<UiIR>("UiIR", {
  name: keep,
  framework: keep,
  pages: list(record<PageIR>("PageIR", pageSpec)),
  components: list(componentRule),
  stores: list(
    record<StoreIR>("StoreIR", {
      name: keep,
      lifetime: keep,
      state: list(state),
      actions: list(action),
    }),
  ),
  apiParams: list(record<UiApiParamIR>("UiApiParamIR", { name: keep, apiName: keep })),
  notifications: list(
    record<UiNotificationIR>("UiNotificationIR", {
      contextName: keep,
      eventType: keep,
      bind: keep,
      toasts: exprs,
      refetches: list(refetchTarget),
    }),
  ),
  readModelListeners: list(
    record<UiReadModelListenerIR>("UiReadModelListenerIR", {
      contextName: keep,
      source: keep,
      sourceKind: keep,
      bind: keep,
      toasts: exprs,
      refetches: list(refetchTarget),
      readModels: keep,
      workflows: keep,
    }),
  ),
  functions: list(
    record<UiFunctionIR>("UiFunctionIR", {
      name: keep,
      params: list(param),
      returnType: typeRule,
      externPath: keep,
    }),
  ),
  frames: list(record<FrameIR>("FrameIR", { area: keep, markup: expr, externPath: keep })),
  subframes: list(record<SubframeIR>("SubframeIR", { area: keep, markup: expr })),
});
