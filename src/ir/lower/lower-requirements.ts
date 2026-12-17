// -------------------------------------------------------------------------
// Requirement / solution / test-case lowering (traceability layer) — the
// top-level `requirement`/`solution`/`testCase` members + code-ref kind
// classification.  Pure leaf consumed by lowerProject in ./lower.ts.
// -------------------------------------------------------------------------

import type { Reference } from "langium";
import type {
  Expression,
  ListLit,
  Requirement,
  Solution,
  Targetable,
  TestCase,
} from "../../language/generated/ast.js";
import type {
  CodeRefIR,
  CodeRefKind,
  RequirementIR,
  RequirementStatus,
  RequirementType,
  SolutionIR,
  TestCaseIR,
} from "../types/loom-ir.js";

// ---------------------------------------------------------------------------
// Traceability lowering
// ---------------------------------------------------------------------------

const REQUIREMENT_TYPES: ReadonlySet<string> = new Set<RequirementType>([
  "UserStory",
  "UseCase",
  "AcceptanceCriteria",
  "BusinessReq",
  "Quality",
  "Constraint",
]);

const REQUIREMENT_STATUSES: ReadonlySet<string> = new Set<RequirementStatus>([
  "Draft",
  "Approved",
  "InProgress",
  "Done",
]);

/** Reads a scalar value out of a requirement prop-bag entry.  Bare
 *  identifiers (`UserStory`) lower to a NameRef whose `.name` we want;
 *  quoted titles to a StringLit; priorities to an IntLit.  Returns the
 *  raw string / number, or undefined for shapes we don't recognise
 *  (the validator reports those). */
function requirementPropValue(expr: Expression | undefined): string | number | undefined {
  if (!expr) return undefined;
  switch (expr.$type) {
    case "NameRef":
      return (expr as { name: string }).name;
    case "StringLit":
      return (expr as { value: string }).value;
    case "IntLit":
      return (expr as { value: number }).value;
    default:
      return undefined;
  }
}

export function lowerRequirement(r: Requirement): RequirementIR {
  let type: RequirementType = "UserStory";
  let title = "";
  let status: RequirementStatus | undefined;
  let priority: number | undefined;
  for (const p of r.props) {
    const v = requirementPropValue(p.value);
    switch (p.name) {
      case "type":
        if (typeof v === "string" && REQUIREMENT_TYPES.has(v)) type = v as RequirementType;
        break;
      case "title":
        if (typeof v === "string") title = v;
        break;
      case "status":
        if (typeof v === "string" && REQUIREMENT_STATUSES.has(v)) status = v as RequirementStatus;
        break;
      case "priority":
        if (typeof v === "number") priority = v;
        break;
    }
  }
  const text = (key: string): string | undefined => {
    const v = requirementPropValue(r.props.find((p) => p.name === key)?.value);
    return typeof v === "string" ? v : undefined;
  };
  const list = (key: string): string[] | undefined => {
    const e = r.props.find((p) => p.name === key)?.value;
    if (!e) return undefined;
    const items = e.$type === "ListLit" ? (e as ListLit).elements : [e];
    const out = items
      .map((i) => requirementPropValue(i))
      .filter((v): v is string => typeof v === "string");
    return out.length > 0 ? out : undefined;
  };
  return {
    id: r.name,
    type,
    title,
    status,
    priority,
    description: text("description"),
    rationale: text("rationale"),
    source: list("source"),
    owner: text("owner"),
    tags: list("tags"),
    parentId: r.parent?.ref?.name,
  };
}

export function lowerSolution(s: Solution): SolutionIR {
  return {
    id: s.name,
    forRequirement: s.requirement?.ref?.name ?? "",
    title: s.title ?? "",
    entitles: lowerCodeRefs(s.entitles),
  };
}

export function lowerTestCase(t: TestCase): TestCaseIR {
  return {
    id: t.name,
    verifies: t.requirement?.ref?.name ?? "",
    title: t.title ?? "",
    covers: lowerCodeRefs(t.covers),
  };
}

function lowerCodeRefs(refs: readonly Reference<Targetable>[]): CodeRefIR[] {
  const out: CodeRefIR[] = [];
  for (const ref of refs) {
    const node = ref.ref;
    if (!node) continue; // unresolved — reported by the linker/validator
    out.push({ qualifiedName: ref.$refText, kind: codeRefKindOf(node) });
  }
  return out;
}

/** Kind per Targetable AST type.  Keyed by the full union, so a type
 *  added to `Targetable` fails to typecheck here until it has a kind. */
const CODE_REF_KIND: Record<Targetable["$type"], CodeRefKind> = {
  Subdomain: "subdomain",
  BoundedContext: "context",
  Aggregate: "aggregate",
  EntityPart: "entity",
  ValueObject: "valueobject",
  EnumDecl: "enum",
  EnumValue: "enumValue",
  EventDecl: "event",
  PayloadDecl: "payload",
  Repository: "repository",
  Retrieval: "retrieval",
  Create: "create",
  Destroy: "destroy",
  Operation: "operation",
  Property: "field",
  Containment: "containment",
  DerivedProp: "derived",
  Invariant: "invariant",
  PreconditionStmt: "precondition",
  FunctionDecl: "function",
  PolicyDecl: "policy",
  PermissionDecl: "permission",
  CommandHandler: "commandHandler",
  QueryHandler: "queryHandler",
  Projection: "projection",
  Criterion: "criterion",
  DomainService: "domainService",
  DomainServiceOperation: "domainServiceOperation",
  PortDecl: "port",
  PortOperation: "portOperation",
  Adapter: "adapter",
  Channel: "channel",
  ChannelSource: "channelSource",
  Storage: "storage",
  Resource: "resource",
  Store: "store",
  StateField: "stateField",
  TimerSource: "timerSource",
  Workflow: "workflow",
  WorkflowCreateDecl: "workflowCreate",
  StepStmt: "step",
  Deployable: "deployable",
  Api: "api",
  Ui: "ui",
  Area: "area",
  Page: "page",
  Component: "component",
  ActionDecl: "action",
  UiFunction: "uiFunction",
  Layout: "layout",
  LayoutNamedSlot: "layoutSlot",
  Capability: "capability",
  UserField: "userField",
};

function codeRefKindOf(node: Targetable): CodeRefKind {
  if (node.$type === "PayloadDecl") return node.kind as CodeRefKind;
  return CODE_REF_KIND[node.$type];
}
