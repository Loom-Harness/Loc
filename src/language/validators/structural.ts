// Structural checks: cross-aggregate type references, containment
// sanity, aggregate / entity-part / value-object structural rules.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isInferredContainment } from "../containment.js";
import type {
  Aggregate,
  BoundedContext,
  Containment,
  Create,
  DerivedProp,
  Destroy,
  EntityPart,
  Model,
  Property,
  Unique,
  ValueObject,
  Workflow,
} from "../generated/ast.js";
import {
  isAggregate,
  isApply,
  isAssignOrCallStmt,
  isContainment,
  isCreate,
  isDerivedProp,
  isDestroy,
  isEmitStmt,
  isEntityPart,
  isEnumDecl,
  isEventDecl,
  isFunctionDecl,
  isIdType,
  isInvariant,
  isNamedType,
  isOnDecl,
  isOperation,
  isPayloadDecl,
  isPreconditionStmt,
  isPrimitiveType,
  isProperty,
  isReturnStmt,
  isUnique,
  isValueObject,
  isWorkflow,
  isWorkflowCreateDecl,
  type WorkflowCreateDecl,
} from "../generated/ast.js";
import { armLocalLetReads, inMatchArm, terminalMatchReturns } from "../handler-return.js";
import { positionAdmits, typeRefPosition } from "../type-positions.js";
import {
  envForNode,
  isAssignable,
  resolveTypeRef,
  type Ty,
  typeOf,
  typeToString,
} from "../type-system.js";
import { canPromoteLiteralTo, envForAggregate, envForPart, envForValueObject } from "./_shared.js";
import { modelContents } from "./model-contents.js";
import {
  checkConstructionArgTypes,
  checkCreate,
  checkDestroy,
  checkEmit,
  checkExprCallArgs,
  checkOperation,
  checkWorkflowBodyCallStmts,
} from "./statements.js";
import {
  checkDerived,
  checkFunction,
  checkInvariant,
  checkParameterDefault,
  checkPropertyCheck,
  checkPropertyDefault,
  checkPropertyMask,
} from "./types.js";

/** `slot` is a UI-only element-shaped param marker — meaningful only
 *  on a `component`'s parameter list (where the caller supplies JSX
 *  for the slot and the body renders it via a bare ref).  Anywhere
 *  else (aggregate field, value-object field, page param, operation
 *  param, …) the type has no runtime meaning and the backend
 *  emitters throw on it.  Flag the misuse at parse time with the
 *  same precision as `checkTypeReferences`. */
export function checkSlotTypePosition(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (node.$type !== "SlotType") continue;
    // SlotType lives inside a TypeRef which lives inside the
    // declaring node (Parameter / Property / etc.).  Walk one level
    // up to find the holder; `slot` is valid only when the holder is
    // a Parameter directly owned by a Component.
    const typeRef = node.$container;
    const holder = typeRef?.$container;
    const enclosing = holder?.$container;
    if (typeRef && positionAdmits("slot", typeRefPosition(typeRef))) continue;
    const where = enclosing?.$type ?? holder?.$type ?? "<unknown>";
    accept("error", diagMessage("loom.slot-out-of-position", { where }), {
      node,
      code: "loom.slot-out-of-position",
    });
  }
}

/** `action` is the function-valued sibling of `slot`
 *  (extern-component-escape-hatch.md, Tier 2) — a behaviour the caller
 *  passes as a lambda, fired by the component.  Same position rule as
 *  `slot`: only meaningful on a `component`'s parameter list.  The
 *  callback's argument type (`action(Order)`) additionally may not
 *  itself be a `slot` / `action` (no higher-order nesting in v1). */
export function checkActionTypePosition(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (node.$type !== "ActionType") continue;
    const a = node as import("../generated/ast.js").ActionType;
    const typeRef = a.$container;
    const holder = typeRef?.$container;
    const enclosing = holder?.$container;
    if (!typeRef || !positionAdmits("action", typeRefPosition(typeRef))) {
      const where = enclosing?.$type ?? holder?.$type ?? "<unknown>";
      accept("error", diagMessage("loom.action-out-of-position", { where }), {
        node: a,
        code: "loom.action-out-of-position",
      });
      continue;
    }
    const argBase = a.arg?.base?.$type;
    if (argBase === "SlotType" || argBase === "ActionType") {
      accept(
        "error",
        diagMessage("loom.action-nested-marker", {
          argBase: argBase === "SlotType" ? "slot" : "action",
        }),
        { node: a, property: "arg", code: "loom.action-nested-marker" },
      );
    }
  }
}

export function checkTypeReferences(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (node.$type !== "NamedType") continue;
    // Only fire on storage/wire-data positions — Property fields,
    // event/storage UserFields, and operation/function/page Parameters.
    // Find/Function return types and Derived/State projections may
    // legitimately reference an aggregate as a domain object.
    const typeRef = node.$container;
    const holder = typeRef?.$container;
    if (!holder) continue;
    // Storage / wire-data slots: aggregate Property fields, event
    // UserFields, and Operation/Function/Find/Workflow Parameters
    // (domain-side signatures).  UI Parameters (Page/Component) and
    // Find/Function return types may legitimately reference an
    // aggregate as a domain object reference.
    let isStoragePos: boolean;
    switch (holder.$type) {
      case "Property":
      case "UserField":
        isStoragePos = true;
        break;
      case "Parameter": {
        const owner = holder.$container?.$type;
        isStoragePos =
          owner === "Operation" ||
          owner === "FunctionDecl" ||
          owner === "Find" ||
          owner === "Workflow" ||
          // `create`/`destroy` action params are domain-side signatures too:
          // `create(c: Customer)` must spell the cross-aggregate link `Customer
          // id`, same as an operation param (C2).
          owner === "Create" ||
          owner === "Destroy";
        break;
      }
      default:
        isStoragePos = false;
    }
    if (!isStoragePos) continue;
    const target = (node as { target?: { ref?: AstNode } }).target?.ref;
    if (!target) continue;
    // Bare aggregate name in type position: must be spelt `X id`.
    if (isAggregate(target)) {
      const aggName = target.name;
      accept("error", diagMessage("loom.bare-aggregate-in-type", { aggName }), {
        node,
        property: "target",
        code: "loom.bare-aggregate-in-type",
      });
      continue;
    }
    // Entity-part from a different aggregate: must go through the root.
    if (isEntityPart(target)) {
      const enclosing = AstUtils.getContainerOfType(node, isAggregate);
      const owner = AstUtils.getContainerOfType(target, isAggregate);
      if (enclosing && owner && enclosing !== owner) {
        accept(
          "error",
          diagMessage("loom.cross-aggregate-entity-part", {
            name: target.name,
            ownerName: owner.name,
          }),
          { node, property: "target", code: "loom.cross-aggregate-entity-part" },
        );
      }
    }
  }
}

// Cross-aggregate entity-part reference ambiguity (full-review remediation
// §B8, audit finding under "Language & macros").
//
// `DddScopeComputation` exports every entity part to the document's GLOBAL
// scope by its bare name (ddd-scope.ts).  When two aggregates each declare an
// `entity Line`, an `X id` link written `l: Line id` resolves to whichever
// part the index happened to order first — silently, with no diagnostic — so
// the FK points at an arbitrary one of the two.
//
// This flags the ambiguity at the REFERENCE site (`IdType.target`), which is
// the one position that resolves entity parts through the un-scoped global
// map.  It cannot false-positive on same-aggregate references:
//   • `Containment.partType` is scoped to `localParts(aggregate)` (never
//     global), so a containment naming a local part is unambiguous.
//   • `NamedType.target` resolves entity parts only within the enclosing
//     aggregate (`localTypeScope`), so a bare-name field type is unambiguous.
// Only the `X id` form reaches the global scope, and we report only when the
// resolved target's bare name is shared by 2+ entity parts in the document —
// a single same-named part (even if it's a local one) is never flagged.
export function checkAmbiguousPartRefs(model: Model, accept: ValidationAcceptor): void {
  // Index every entity part by bare name → the aggregates that own one.
  const ownersByName = new Map<string, Set<string>>();
  for (const node of modelContents(model)) {
    if (!isEntityPart(node)) continue;
    const owner = AstUtils.getContainerOfType(node, isAggregate);
    const bucket = ownersByName.get(node.name) ?? new Set<string>();
    bucket.add(owner?.name ?? "<anonymous>");
    ownersByName.set(node.name, bucket);
  }

  for (const node of modelContents(model)) {
    if (!isIdType(node)) continue;
    const target = node.target?.ref;
    if (!target || !isEntityPart(target)) continue;
    const owners = ownersByName.get(target.name);
    // 2+ distinct owning aggregates → the bare `X id` link is ambiguous.
    if (!owners || owners.size < 2) continue;
    const names = [...owners].sort();
    const list =
      names.length === 2
        ? `aggregates '${names[0]}' and '${names[1]}'`
        : `aggregates ${names.map((n) => `'${n}'`).join(", ")}`;
    accept(
      "error",
      diagMessage("loom.ambiguous-part-ref", { name: target.name, list, names: names[0] }),
      { node, property: "target", code: "loom.ambiguous-part-ref" },
    );
  }
}

// `unchecked` belongs on a reference field of an aggregate or an entity part:
// the one place a save probes and a table constrains.  Anywhere else it would
// silently do nothing.
export function checkUncheckedPlacement(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isProperty(node) || !node.unchecked) continue;
    const owner = node.$container;
    const why = !(isAggregate(owner) || isEntityPart(owner))
      ? "is outside an aggregate or an entity part"
      : !isIdType(node.type.base) || node.type.alternatives.length > 0
        ? "is not on an `X id` field"
        : undefined;
    if (why === undefined) continue;
    accept("error", diagMessage("loom.unchecked-position", { name: node.name, why }), {
      node,
      property: "unchecked",
      code: "loom.unchecked-position",
    });
  }
}

// `X id` names an identity: only an aggregate (abstract bases included) or an
// entity part declares one.  `IdType.target` shares the `NamedDecl` cross-ref
// type with bare type positions, so a value object, enum, event, payload
// record or workflow resolves there too — and without this check lowering
// turned `Pt id` into a strong id of a type that has no id column, no `<Pt>Id`
// class and no table to reference.  The scope provider still resolves such a
// name (it prefers an identity-bearing declaration on a name collision), so
// the error names the kind the user actually wrote rather than reporting an
// unresolved reference.
export function checkIdTargets(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isIdType(node)) continue;
    const target = node.target?.ref;
    // Unresolved: the linker already reports it.
    if (!target || isAggregate(target) || isEntityPart(target)) continue;
    const kind = idTargetKindLabel(target);
    const hint =
      isValueObject(target) || isEnumDecl(target)
        ? `, or hold the value itself: '${target.name}'`
        : "";
    accept("error", diagMessage("loom.id-target-not-identity", { name: target.name, kind, hint }), {
      node,
      property: "target",
      code: "loom.id-target-not-identity",
    });
  }
}

/** The article-qualified source keyword of a non-identity `NamedDecl`. */
function idTargetKindLabel(target: AstNode): string {
  if (isValueObject(target)) return "a value object";
  if (isEnumDecl(target)) return "an enum";
  if (isEventDecl(target)) return "an event";
  if (isWorkflow(target)) return "a workflow";
  if (isPayloadDecl(target)) return `${/^[aeiou]/.test(target.kind) ? "an" : "a"} ${target.kind}`;
  return `a ${target.$type}`;
}

export function checkContext(ctx: BoundedContext, accept: ValidationAcceptor): void {
  for (const member of ctx.members) {
    if (isAggregate(member)) checkAggregate(member, accept);
    else if (isValueObject(member)) checkValueObject(member, accept);
    else if (isWorkflow(member)) checkWorkflow(member, accept);
  }
}

// `on(e: Event) [by <expr>] { … }` reactor discipline
// (workflow-and-applier.md).  Each inbound event routes to exactly one reactor,
// so two `on(...)` members for the same event type are almost certainly a
// mistake.  Until the `by` correlation clause is type-checked against the
// workflow's correlation field (a later slice), this is a warning rather than
// an error — intentional alternates distinguished only by `by` are still
// allowed.  Mirrors the applier "one applier per event type" rule above.
function checkWorkflow(wf: Workflow, accept: ValidationAcceptor): void {
  const reactors = wf.members.filter(isOnDecl);
  const eventName = (o: (typeof reactors)[number]): string => o.event.ref?.name ?? o.event.$refText;
  const counts = new Map<string, number>();
  for (const o of reactors) counts.set(eventName(o), (counts.get(eventName(o)) ?? 0) + 1);
  for (const o of reactors) {
    if ((counts.get(eventName(o)) ?? 0) > 1) {
      accept(
        "warning",
        diagMessage("loom.on-duplicate-subscription", { name: wf.name, o: eventName(o) }),
        { node: o, property: "event", code: "loom.on-duplicate-subscription" },
      );
    }
  }
  checkWorkflowEventSourcedDiscipline(wf, accept);

  // `requires Expr` authorization gate (authorization.md §11.3) on a workflow
  // `create` trigger: a bool pre-check (403) over `currentUser` +
  // the trigger's command params (a saga starter has no aggregate
  // `this`).  Types to bool exactly like the in-body `requires` it lowers to;
  // `envForNode` resolves the enclosing create params.
  for (const m of wf.members) {
    if (!isWorkflowCreateDecl(m)) continue;
    if (!m.gate) continue;
    const gt = typeOf(m.gate, envForNode(m.gate));
    if (gt.kind !== "primitive" || gt.name !== "bool") {
      accept("error", diagMessage("loom.requires-not-bool", { actual: typeToString(gt) }), {
        node: m,
        property: "gate",
        code: "loom.requires-not-bool",
      });
    }
  }

  // M-T6.18 gap #3 — a workflow's create / on / apply bodies and its
  // create param defaults are never fed to the statement walk (that fires
  // only for aggregate operations + create/destroy), so their record
  // constructions (`X { … }`), free/member call args, emit-field types, and
  // param defaults went unchecked — a wrong-typed one compiled the .ddd and only
  // failed the emitted backend. Wire the SAME shared checks the aggregate body
  // gets, under each executable member's lexical env (`envForNode` binds its
  // params + threaded lets). Emit statements can nest inside if/for blocks, so
  // they're found by streaming the member. (`Agg.create(…)` create-input
  // VALUES are already covered model-wide by `checkFactoryCreateFieldTypes`.)
  for (const m of wf.members) {
    if (isWorkflowCreateDecl(m) || isOnDecl(m) || isApply(m)) {
      const env = envForNode(m);
      checkConstructionArgTypes(m, env, accept);
      checkExprCallArgs(m, env, accept);
      // Bare operation/function-call STATEMENTS (`o.bump(x)`) — an LValue, not a
      // PostfixChain, so `checkExprCallArgs` above doesn't see them.  Now that a
      // factory-loaded receiver types as its aggregate, these resolve.
      checkWorkflowBodyCallStmts(m, accept);
      for (const n of AstUtils.streamAst(m)) {
        if (isEmitStmt(n)) checkEmit(n, envForNode(n), accept);
      }
    }
    if (isWorkflowCreateDecl(m)) {
      for (const p of m.params) checkParameterDefault(p, envForNode(p), accept);
    }
    if (isWorkflowCreateDecl(m)) checkWorkflowCreateReturn(m, accept);
  }

  // Workflow `function` members are the aggregate-parity pure helper — both the
  // expression form (`function f(...): T = expr`) and the pure block form
  // (`{ let … precondition … return … }`, domain-services.md rev. 4) are
  // allowed, exactly as on an aggregate.  Purity (no mutation / emit /
  // side-effecting call) is enforced at the IR layer (`loom.function-block-impure`),
  // and the no-`this` rule (a workflow helper is emitted at module/static scope)
  // by `loom.workflow-function-uses-state`.
}

/** True for a `Ty` naming an `error` payload. */
function isErrorTy(t: Ty): boolean {
  return t.kind === "record" && t.shape.of === "payload" && t.shape.ref.kind === "error";
}

/** One result a routed command entry point can answer identically on all five
 *  backends: an `X id` and the four scalars every backend serialises to the
 *  same JSON token, a payload record, an aggregate (answered as its
 *  `<Agg>Response`), and — for a workflow `create` — its own workflow (the
 *  instance state the instance-read route serves).  A value-object / decimal /
 *  money / datetime result needs a per-backend wire projection the route does
 *  not have yet — refused honestly, not mis-serialised. */
function isSupportedResultArm(t: Ty, wf: Workflow | undefined): boolean {
  if (t.kind === "id") return true;
  if (t.kind === "primitive") {
    return t.name === "string" || t.name === "int" || t.name === "long" || t.name === "bool";
  }
  if (t.kind !== "record") return false;
  if (t.shape.of === "aggregate") return true;
  if (t.shape.of === "payload") return t.shape.ref.variants.length === 0;
  return t.shape.of === "workflow" && wf !== undefined && t.shape.ref === wf;
}

/** A routed entry point's declared result is supported when it is a scalar /
 *  id or (a create's) its own workflow, or a union of supported values with at
 *  least one `error` variant (an expected failure the route answers at its
 *  mapped status), whose success variants may also be payloads and
 *  aggregates. */
export function isSupportedEntryResult(t: Ty, wf: Workflow | undefined): boolean {
  if (t.kind !== "union") {
    // A plain result: a scalar / id, or the create's own workflow.
    if (t.kind === "record") return t.shape.of === "workflow" && t.shape.ref === wf;
    return isSupportedResultArm(t, wf);
  }
  if (!t.variants.some(isErrorTy)) return false;
  return t.variants.every((v) => isErrorTy(v) || isSupportedResultArm(v, wf));
}

/** True when the declared result is a union with an `error` variant. */
export function declaresExpectedFailure(t: Ty): boolean {
  return t.kind === "union" && t.variants.some(isErrorTy);
}

// `create(…): T { … return <expr> }` — a command-triggered starter's result
// (the commandHandler twin).  The pairing rules are positional, so they live
// here where the statement list is still visible:
//   - a `: T` on an event-triggered (`by …`) starter has no caller to answer;
//   - a `: T` needs a terminal `return`, and a `return` needs a `: T`;
//   - the `return` is the LAST top-level statement (it is lowered apart from
//     the body, so a mid-body or nested one would silently reorder effects) —
//     or, for an expected-failure result (`T or E`), the last statement of
//     every arm of a terminal `match` (`terminalMatchReturns`), whose value
//     reads only the arm's binding and the lets declared before the `match`;
//   - the returned value must be assignable to `T`, and `T` must be a type the
//     route can serialise identically on all five backends.
// Whether the create is the one the command route serves (a NAMED command
// create that is not the facade has no route) is an IR-level fact — the same
// `loom.workflow-return-no-caller` covers it in `workflow-checks.ts`.
function checkWorkflowCreateReturn(c: WorkflowCreateDecl, accept: ValidationAcceptor): void {
  const label = c.name ?? "create";
  const wf = AstUtils.getContainerOfType(c, isWorkflow);
  const wfName = wf?.name ?? "";
  if (c.returnType && c.correlation) {
    accept(
      "error",
      diagMessage("loom.workflow-return-no-caller", { workflow: wfName, create: label }),
      { node: c, property: "returnType", code: "loom.workflow-return-no-caller" },
    );
    return;
  }
  // An event-sourced (`persistedAs: eventLog`) workflow's command route appends events and folds them;
  // its body may only `emit`, so there is no state for a result to read and
  // the event-sourced route emitters have no result path.
  if (c.returnType && wf?.eventSourced) {
    accept(
      "error",
      diagMessage("loom.workflow-return-event-sourced", {
        workflow: wfName,
        create: label,
      }),
      { node: c, property: "returnType", code: "loom.workflow-return-event-sourced" },
    );
    return;
  }
  const declared = c.returnType ? resolveTypeRef(c.returnType) : undefined;
  const armForm =
    declared && declaresExpectedFailure(declared) ? terminalMatchReturns(c.body) : undefined;
  const allowed = new Set<AstNode>(armForm?.returns ?? []);
  const last = c.body[c.body.length - 1];
  if (last && isReturnStmt(last)) allowed.add(last);
  for (const n of AstUtils.streamAst(c)) {
    if (!isReturnStmt(n) || allowed.has(n)) continue;
    accept(
      "error",
      inMatchArm(n)
        ? diagMessage("loom.workflow-return-not-last#match-arm", {
            workflow: wfName,
            create: label,
          })
        : diagMessage("loom.workflow-return-not-last", { workflow: wfName, create: label }),
      { node: n, code: "loom.workflow-return-not-last" },
    );
  }
  if (armForm) {
    for (const ret of armForm.returns) {
      const arm = armForm.match.varArms.find((a) => a.body.includes(ret));
      const stmts = arm ? arm.body : armForm.match.elseBody;
      for (const name of armLocalLetReads(ret, stmts)) {
        accept(
          "error",
          diagMessage("loom.workflow-return-not-last#arm-local-let", {
            workflow: wfName,
            create: label,
            name,
          }),
          { node: ret, property: "value", code: "loom.workflow-return-not-last" },
        );
      }
    }
  }
  const returns = armForm ? armForm.returns : last && isReturnStmt(last) ? [last] : [];
  if (!c.returnType || !declared) {
    for (const ret of returns) {
      accept(
        "error",
        diagMessage("loom.workflow-return-untyped", { workflow: wfName, create: label }),
        { node: ret, code: "loom.workflow-return-untyped" },
      );
    }
    return;
  }
  if (declared.kind !== "unknown" && !isSupportedEntryResult(declared, wf)) {
    accept(
      "error",
      diagMessage("loom.workflow-return-type-unsupported", {
        workflow: wfName,
        create: label,
        declared: typeToString(declared),
      }),
      { node: c, property: "returnType", code: "loom.workflow-return-type-unsupported" },
    );
  }
  if (returns.length === 0) {
    accept(
      "error",
      diagMessage("loom.workflow-return-missing", { workflow: wfName, create: label }),
      { node: c, property: "returnType", code: "loom.workflow-return-missing" },
    );
    return;
  }
  for (const ret of returns) {
    const actual = typeOf(ret.value, envForNode(ret.value));
    if (
      declared.kind !== "unknown" &&
      actual.kind !== "unknown" &&
      !isAssignable(actual, declared) &&
      !canPromoteLiteralTo(ret.value, declared)
    ) {
      accept(
        "error",
        diagMessage("loom.workflow-return-type-mismatch", {
          workflow: wfName,
          create: label,
          actual: typeToString(actual),
          declared: typeToString(declared),
        }),
        { node: ret, property: "value", code: "loom.workflow-return-type-mismatch" },
      );
    }
  }
}

// Event-sourcing discipline for workflows (workflow-and-applier.md A2-S5b) —
// the AST-level mirror of the aggregate `checkEventSourcedDiscipline` below.
// An event-sourced (`persistedAs: eventLog`) workflow folds its emitted events into state via
// `apply(...)`; its handler bodies (`on(...)` + legacy statements) may only
// `emit`, and every emitted event needs an applier.
function checkWorkflowEventSourcedDiscipline(wf: Workflow, accept: ValidationAcceptor): void {
  const appliers = wf.members.filter(isApply);
  const eventOf = (a: (typeof appliers)[number]): string => a.event.ref?.name ?? a.event.$refText;

  // Rule 1 — appliers require an event-sourced workflow.
  if (!wf.eventSourced) {
    for (const ap of appliers) {
      accept(
        "error",
        wf.members.some(isProperty)
          ? diagMessage("loom.workflow-applier-on-non-event-sourced", { name: wf.name })
          : diagMessage("loom.workflow-applier-on-non-event-sourced#stateless", {
              name: wf.name,
            }),
        { node: ap, code: "loom.workflow-applier-on-non-event-sourced" },
      );
    }
    return;
  }

  // Rule 5 — one applier per event type.
  const counts = new Map<string, number>();
  for (const ap of appliers) counts.set(eventOf(ap), (counts.get(eventOf(ap)) ?? 0) + 1);
  for (const ap of appliers) {
    if ((counts.get(eventOf(ap)) ?? 0) > 1) {
      accept(
        "error",
        diagMessage("loom.workflow-duplicate-applier", { name: wf.name, ap: eventOf(ap) }),
        { node: ap, property: "event", code: "loom.workflow-duplicate-applier" },
      );
    }
  }

  // Rules 2 + 3 — handler bodies are emit-only; emitted events must be folded.
  const appliedEvents = new Set(appliers.map(eventOf));
  const handlerBodies: AstNode[][] = [
    ...wf.members.filter(isOnDecl).map((o) => o.body),
    wf.members.filter(isAssignOrCallStmt),
    wf.members.filter(isEmitStmt),
  ];
  for (const body of handlerBodies) {
    for (const stmt of body) {
      if (isAssignOrCallStmt(stmt) && stmt.op) {
        accept("error", diagMessage("loom.workflow-event-sourced-mutation", { name: wf.name }), {
          node: stmt,
          code: "loom.workflow-event-sourced-mutation",
        });
      } else if (isEmitStmt(stmt)) {
        const ev = stmt.event.ref?.name ?? stmt.event.$refText;
        if (!appliedEvents.has(ev)) {
          accept(
            "error",
            diagMessage("loom.workflow-emitted-event-no-applier", { ev, name: wf.name }),
            { node: stmt, code: "loom.workflow-emitted-event-no-applier" },
          );
        }
      }
    }
  }
}

// Event-sourcing body discipline (D-DOCUMENT-AXIS, appliers).
// `persistedAs: eventLog` makes the event stream the source of truth, so
// command bodies decide and `emit`, and state transitions live in
// `apply(...)` folds.  This is the AST-level mirror of the IR validator
// `validateEventSourcedDiscipline`; keeping both means the contract is
// enforced both in the editor (LSP, AST) and at compile time (IR), with
// the diagnostics here attached to the precise offending node.
function checkEventSourcedDiscipline(agg: Aggregate, accept: ValidationAcceptor): void {
  const isEventSourced = agg.persistedAs === "eventLog";
  const appliers = agg.members.filter(isApply);

  // Rule 0 — `shape:` is INERT on an event-sourced aggregate, so it may not be
  // spelled.  Every backend's schema emitter short-circuits on `persistedAs ===
  // "eventLog"` BEFORE it reads `effectiveSavingShape(...)` (the Hono one at
  // `generator/typescript/emit/schema.ts`), so the knob is read nowhere: the
  // same source with and without `shape: document` generates byte-identical
  // output and `ddd parse --json` reports `errors: 0, warnings: 0`.  Snapshot
  // rehydration in a document/embedded shape is a deferred feature
  // (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/new-plan/T2-data-evolution.md) — but a deferral that ACCEPTS the
  // syntax and silently emits the OTHER shape is a silent gap, not a deferral,
  // which is exactly the case the sibling `loom.unique-on-event-sourced` gate
  // below already refuses.
  if (isEventSourced && (agg.shape === "document" || agg.shape === "embedded")) {
    accept(
      "error",
      diagMessage("loom.shape-on-event-sourced", { name: agg.name, shape: agg.shape }),
      { node: agg, property: "shape", code: "loom.shape-on-event-sourced" },
    );
  }

  // Rule 1 — appliers require an event-sourced aggregate.
  if (!isEventSourced) {
    for (const ap of appliers) {
      accept("error", diagMessage("loom.applier-on-non-event-sourced#ast", { name: agg.name }), {
        node: ap,
        code: "loom.applier-on-non-event-sourced",
      });
    }
    return;
  }

  // Rule 6 — a single canonical creator drives the `create(...)` factory +
  // POST route; more than one is ambiguous (zero is allowed — constructed
  // out-of-band, no create route).
  const creates = agg.members.filter(isCreate);
  if (creates.length > 1) {
    for (const c of creates.slice(1)) {
      accept("error", diagMessage("loom.event-sourced-multiple-creates#ast", { name: agg.name }), {
        node: c,
        code: "loom.event-sourced-multiple-creates",
      });
    }
  }

  // Rule 5 — one applier per event type.
  const eventName = (a: (typeof appliers)[number]): string => a.event.ref?.name ?? a.event.$refText;
  const seenApplier = new Map<string, number>();
  for (const ap of appliers)
    seenApplier.set(eventName(ap), (seenApplier.get(eventName(ap)) ?? 0) + 1);
  for (const ap of appliers) {
    if ((seenApplier.get(eventName(ap)) ?? 0) > 1) {
      accept(
        "error",
        diagMessage("loom.duplicate-applier#ast", { name: agg.name, ap: eventName(ap) }),
        { node: ap, property: "event", code: "loom.duplicate-applier" },
      );
    }
  }

  const appliedEvents = new Set(appliers.map(eventName));

  // Rules 2 + 3 — command bodies are emit-only; emitted events covered.
  const commands = agg.members.filter(
    (m) => isOperation(m) || isCreate(m) || isDestroy(m),
  ) as Array<{ body: AstNode[] }>;
  for (const cmd of commands) {
    for (const stmt of cmd.body) {
      if (isAssignOrCallStmt(stmt) && stmt.op) {
        accept("error", diagMessage("loom.event-sourced-command-mutation", { name: agg.name }), {
          node: stmt,
          code: "loom.event-sourced-command-mutation",
        });
      } else if (isEmitStmt(stmt)) {
        const ev = stmt.event.ref?.name ?? stmt.event.$refText;
        if (!appliedEvents.has(ev)) {
          accept("error", diagMessage("loom.emitted-event-no-applier", { ev, name: agg.name }), {
            node: stmt,
            code: "loom.emitted-event-no-applier",
          });
        }
      }
    }
  }

  // Rule 4 — applier bodies are pure, deterministic folds.
  for (const ap of appliers) {
    for (const stmt of ap.body) {
      if (isEmitStmt(stmt)) {
        accept(
          "error",
          diagMessage("loom.applier-impure#apply-must-not-emit-an", { ap: eventName(ap) }),
          { node: stmt, code: "loom.applier-impure" },
        );
      } else if (isAssignOrCallStmt(stmt) && !stmt.op) {
        accept(
          "error",
          diagMessage("loom.applier-impure#apply-must-not-call-out", { ap: eventName(ap) }),
          { node: stmt, code: "loom.applier-impure" },
        );
      } else if (isPreconditionStmt(stmt)) {
        accept(
          "error",
          diagMessage("loom.applier-impure#apply-must-not-guard-by", { ap: eventName(ap) }),
          { node: stmt, code: "loom.applier-impure" },
        );
      }
    }
  }
}

// Constructibility is NOT a defaults-based AST warning: under the invariant
// gate an aggregate with required, undefaulted fields is constructible —
// those fields just become required create params (see
// `isConstructible`).  The remaining non-constructible case (an invariant
// referencing state outside the create input) is an IR-level concern; a
// dedicated diagnostic there is a follow-up.

export function checkAggregate(agg: Aggregate, accept: ValidationAcceptor): void {
  // Event-sourcing body discipline — the AST-level mirror of
  // `validateEventSourcedDiscipline` (ir/validate), so the contract shows
  // live in the editor as you type, not only at `generate` time.
  checkEventSourcedDiscipline(agg, accept);
  // `aggregate X audited` covers every PUBLIC command action.  With none, the
  // trail is silently empty — and an empty audit trail is worse than an absent
  // one, because a history view over it still reads as authoritative.  Warn so
  // the mistake surfaces at authoring time rather than as a blank History tab.
  if (agg.audited) {
    const hasPublicCommand = agg.members.some(
      (m) => (isOperation(m) && !m.private) || isCreate(m) || isDestroy(m),
    );
    if (!hasPublicCommand) {
      accept("warning", diagMessage("loom.audited-no-command", { name: agg.name }), {
        node: agg,
        property: "audited",
        code: "loom.audited-no-command",
      });
    }
  }
  // Ensure unique part names within the aggregate
  const partNames = new Set<string>();
  let displayDerived: DerivedProp | undefined;
  let inspectDerived: DerivedProp | undefined;
  // Loop-invariant: an extern operation has no visible body and may
  // legitimately write a provenanced field, so it suppresses the
  // never-written warning below.  Compute once, not per member.
  const hasExtern = agg.members.some((x) => isOperation(x) && x.extern);
  for (const m of agg.members) {
    if (isEntityPart(m)) {
      if (partNames.has(m.name)) {
        accept(
          "error",
          diagMessage("loom.duplicate-entity-part", { name: m.name, agg: agg.name }),
          {
            node: m,
            property: "name",
            code: "loom.duplicate-entity-part",
          },
        );
      }
      partNames.add(m.name);
      checkEntityPart(m, agg, accept);
    }
    if (isContainment(m)) checkContainment(m, agg, accept);
    if (isInvariant(m)) checkInvariant(m, envForAggregate(agg), accept);
    if (isUnique(m)) checkUnique(m, agg, accept);
    if (isProperty(m)) checkInferredContainment(m, accept);
    if (isProperty(m) && m.check) checkPropertyCheck(m, envForAggregate(agg), accept);
    if (isProperty(m) && m.maskUnless) checkPropertyMask(m, envForAggregate(agg), accept);
    if (isProperty(m) && m.default) checkPropertyDefault(m, envForAggregate(agg), accept);
    // Parameter defaults on aggregate actions (`operation cancel(reason = "x")`,
    // `create(...)`) get the same type-check as field defaults — `envForAggregate`
    // binds `this` so a this-relative default resolves.
    if (isOperation(m) || isCreate(m)) {
      for (const param of m.params) {
        if (param.default) checkParameterDefault(param, envForAggregate(agg), accept);
      }
    }
    if (isDerivedProp(m)) {
      checkDerived(m, envForAggregate(agg), accept);
      // Reserved-name derived fields — `display` (user-facing label) and
      // `inspect` (developer-facing debug form).  Both must be `string`;
      // at most one of each per aggregate.
      if (m.name === "display" || m.name === "inspect") {
        const slot = m.name === "display" ? displayDerived : inspectDerived;
        if (slot) {
          accept("error", diagMessage("loom.duplicate-derived", { name: m.name, agg: agg.name }), {
            node: m,
            property: "name",
            code: "loom.duplicate-derived",
          });
        } else if (m.name === "display") {
          displayDerived = m;
        } else {
          inspectDerived = m;
        }
        const typeText = m.type?.base;
        const isString = typeText && isPrimitiveType(typeText) && typeText.name === "string";
        if (!isString) {
          accept(
            "error",
            `Reserved 'derived ${m.name}' on aggregate '${agg.name}' must have type 'string'.`,
            { node: m, property: "type", code: `loom.derived-${m.name}-not-string` },
          );
        }
      }
    }
    if (isFunctionDecl(m)) checkFunction(m, agg, undefined, accept);
    if (isOperation(m)) checkOperation(m, agg, accept);
    if (isCreate(m)) checkCreate(m, agg, accept);
    if (isDestroy(m)) checkDestroy(m, agg, accept);
    if (isProperty(m) && m.access === "token" && m.type?.optional) {
      // A `token` field is echoed by the client on every update so the
      // server can identify the target / detect concurrency conflicts.
      // A nullable token cannot serve that role — the wire contract
      // would accept `null` and silently disable the check.
      accept("error", diagMessage("loom.token-nullable", { name: m.name, aggName: agg.name }), {
        node: m,
        property: "access",
        code: "loom.token-nullable",
      });
    }
    if (isProperty(m) && m.provenanced && !hasExtern && !fieldIsWritten(agg, m.name)) {
      // A provenanced field that no operation ever assigns produces no
      // trace records.  Warn (not error), and only when the aggregate has
      // no `extern` operation — an extern handler has no visible body and
      // may legitimately be the writer.
      accept(
        "warning",
        diagMessage("loom.provenanced-never-written", { name: m.name, aggName: agg.name }),
        { node: m, property: "provenanced", code: "loom.provenanced-never-written" },
      );
    }
  }
  // Provenance is recorded where the aggregate root writes a field: the
  // lineage column lives on the root table and every backend's capture runs in
  // the root's operations.  A part field has neither, so `provenanced` there
  // would record nothing — refused instead of half-mapped.
  for (const part of agg.members.filter(isEntityPart)) {
    for (const m of part.members) {
      if (!isProperty(m) || !m.provenanced) continue;
      accept(
        "error",
        diagMessage("loom.provenanced-part-field", {
          name: m.name,
          partName: part.name,
          aggName: agg.name,
        }),
        { node: m, property: "provenanced", code: "loom.provenanced-part-field" },
      );
    }
  }
  checkContainmentCycles(agg, accept);
  checkLifecycleConflicts(agg, accept);
}

// ---------------------------------------------------------------------------
// `loom.containment-cycle` — an aggregate's containment graph must be a TREE.
//
// `contains` is ownership: the part row carries a `parentId` FK to its owner,
// and every backend loads a part by joining on that FK.  Two parts that contain
// each other (`entity X { contains ys: Y[] }` + `entity Y { contains xs: X[] }`)
// describe a graph with no bottom — the aggregate can be neither hydrated nor
// persisted.  Nothing rejected it: `ddd parse` reported `0 error(s)` and
// `generate system` then blew the JS stack inside the TypeScript repository
// emitter's `nestedContainLoads`, which recurses down `part.contains` with no
// cycle guard.  The user got an internal `RangeError` stack trace naming an
// `out/generator/**.js` frame and no `.ddd` line at all.
//
// The recursion is not unique to one emitter — every backend's eager-load /
// schema walk has the same shape — so the guard belongs here, at the
// declaration, where the offending `contains` clause has a source line and the
// fix (`X id` for a reference instead of ownership) can be named.
//
// Reported ONCE per cycle, at the clause that closes it, with the full path
// (`X → Y → X`).  Inferred containments (`ys: Y[]`, the `contains`-less sugar —
// `isInferredContainment`) are edges too: they lower to exactly the same
// ContainmentIR, so a cycle spelled in the sugar crashes identically.
// ---------------------------------------------------------------------------

/** One containment edge out of a part — the target part plus the AST node to
 *  hang a diagnostic on.  Covers both spellings: an explicit `contains x: P`
 *  member and an inferred `x: P[]` property. */
interface ContainEdge {
  target: EntityPart;
  node: AstNode;
  property: string;
}

function containmentEdges(part: EntityPart): ContainEdge[] {
  const out: ContainEdge[] = [];
  for (const m of part.members) {
    if (isContainment(m)) {
      const t = m.partType?.ref;
      if (t) out.push({ target: t, node: m, property: "partType" });
    } else if (isProperty(m) && isInferredContainment(m)) {
      const base = m.type?.base;
      const t = base && isNamedType(base) ? base.target?.ref : undefined;
      if (t && isEntityPart(t)) out.push({ target: t, node: m, property: "type" });
    }
  }
  return out;
}

function checkContainmentCycles(agg: Aggregate, accept: ValidationAcceptor): void {
  const parts = agg.members.filter(isEntityPart);
  if (parts.length === 0) return;
  // Colour-marking DFS: `onStack` holds the current path, `done` the parts
  // whose subtree is fully explored (so a diamond — two parts containing the
  // same leaf — is walked once, not exponentially).  `reported` dedupes by the
  // cycle's member SET, so one loop yields one diagnostic no matter how many
  // entry points reach it.
  const onStack = new Set<EntityPart>();
  const done = new Set<EntityPart>();
  const path: EntityPart[] = [];
  const reported = new Set<string>();

  const visit = (part: EntityPart): void => {
    onStack.add(part);
    path.push(part);
    for (const edge of containmentEdges(part)) {
      if (onStack.has(edge.target)) {
        const from = path.indexOf(edge.target);
        const cycle = [...path.slice(from), edge.target];
        const key = [...new Set(cycle.map((p) => p.name))].sort().join(">");
        if (!reported.has(key)) {
          reported.add(key);
          accept(
            "error",
            diagMessage("loom.containment-cycle#ast", {
              cycle: cycle.map((p) => p.name).join(" → "),
              name: agg.name,
              target: edge.target.name,
            }),
            { node: edge.node, property: edge.property, code: "loom.containment-cycle" },
          );
        }
        continue;
      }
      if (!done.has(edge.target)) visit(edge.target);
    }
    path.pop();
    onStack.delete(part);
    done.add(part);
  };

  for (const p of parts) if (!done.has(p)) visit(p);
}

/** Validate a `unique (...)` uniqueness invariant (uniqueness-and-indexes.md).
 *  AST-level checks (fast editor feedback, no type resolution needed):
 *   - every listed column resolves to a declared property field
 *     (`loom.unique-unknown-field`, with the known field list);
 *   - a column named at most once per key (`loom.unique-duplicate-column`);
 *   - a collection (`[]`) field can't back a single-column unique key
 *     (`loom.unique-collection-field`);
 *   - uniqueness needs a single table to constrain, so it is gated off
 *     event-sourced / non-relational (`document` / `embedded`) aggregates
 *     (`loom.unique-on-event-sourced`) — the v1 deferral in §7.
 *  Value-object columns (multi-column, no single physical column) are
 *  rejected at IR level, where the resolved type is available. */
function checkUnique(u: Unique, agg: Aggregate, accept: ValidationAcceptor): void {
  const props = agg.members.filter(isProperty);
  const fieldNames = new Set(props.map((p) => p.name));

  if (agg.persistedAs === "eventLog" || agg.shape === "document" || agg.shape === "embedded") {
    const how = agg.persistedAs === "eventLog" ? "event-sourced" : `${agg.shape}-shaped`;
    accept("error", diagMessage("loom.unique-on-event-sourced", { how, name: agg.name }), {
      node: u,
      code: "loom.unique-on-event-sourced",
    });
    return;
  }

  const seen = new Set<string>();
  u.columns.forEach((col, i) => {
    if (seen.has(col)) {
      accept("error", diagMessage("loom.unique-duplicate-column", { name: agg.name, col }), {
        node: u,
        property: "columns",
        index: i,
        code: "loom.unique-duplicate-column",
      });
    }
    seen.add(col);
    if (!fieldNames.has(col)) {
      const known = [...fieldNames].join(", ") || "<none>";
      accept("error", diagMessage("loom.unique-unknown-field", { name: agg.name, col, known }), {
        node: u,
        property: "columns",
        index: i,
        code: "loom.unique-unknown-field",
      });
      return;
    }
    const prop = props.find((p) => p.name === col);
    if (prop?.type?.array) {
      accept("error", diagMessage("loom.unique-collection-field", { col, name: agg.name }), {
        node: u,
        property: "columns",
        index: i,
        code: "loom.unique-collection-field",
      });
    }
  });
}

/** Name-uniqueness rules for the lifecycle `create` / `destroy`
 * keywords: at most one canonical (unnamed) of each kind, and no two
 * named actions of the same kind sharing a name (lifecycle-operations.md
 * validator rules).  Create-vs-destroy names may coincide — they route
 * to different verbs/paths — so the two kinds are checked independently. */
function checkLifecycleConflicts(agg: Aggregate, accept: ValidationAcceptor): void {
  const creates = agg.members.filter(isCreate);
  const destroys = agg.members.filter(isDestroy);
  checkActionKindConflicts(creates, agg, "create", accept);
  checkActionKindConflicts(destroys, agg, "destroy", accept);
}

function checkActionKindConflicts(
  actions: readonly (Create | Destroy)[],
  agg: Aggregate,
  kind: "create" | "destroy",
  accept: ValidationAcceptor,
): void {
  const seenNames = new Set<string>();
  let canonicalSeen = false;
  for (const a of actions) {
    if (a.name == null) {
      if (canonicalSeen) {
        accept(
          "error",
          `Aggregate '${agg.name}' declares more than one canonical (unnamed) '${kind}'; at most one is allowed.`,
          { node: a, keyword: kind, code: `loom.canonical-${kind}-conflict` },
        );
      }
      canonicalSeen = true;
      continue;
    }
    if (seenNames.has(a.name)) {
      accept(
        "error",
        `Aggregate '${agg.name}' declares two '${kind} ${a.name}' actions; names must be unique within a kind.`,
        { node: a, property: "name", code: `loom.${kind}-name-conflict` },
      );
    }
    seenNames.add(a.name);
  }
}

/** True iff some `:=`/`+=`/`-=` in this aggregate targets `field`
 *  directly (matches the v1 instrumentation scope — direct fields). */
function fieldIsWritten(agg: Aggregate, field: string): boolean {
  for (const node of AstUtils.streamAllContents(agg)) {
    if (
      isAssignOrCallStmt(node) &&
      node.op &&
      node.target?.head === field &&
      (node.target.tail?.length ?? 0) === 0
    ) {
      return true;
    }
  }
  return false;
}

export function checkEntityPart(
  part: EntityPart,
  agg: Aggregate,
  accept: ValidationAcceptor,
): void {
  for (const m of part.members) {
    if (isContainment(m)) checkContainment(m, agg, accept);
    if (isProperty(m)) checkInferredContainment(m, accept);
    if (isInvariant(m)) checkInvariant(m, envForPart(agg, part), accept);
    if (isProperty(m) && m.check) checkPropertyCheck(m, envForPart(agg, part), accept);
    if (isProperty(m) && m.maskUnless) checkPropertyMask(m, envForPart(agg, part), accept);
    if (isProperty(m) && m.default) checkPropertyDefault(m, envForPart(agg, part), accept);
    if (isDerivedProp(m)) checkDerived(m, envForPart(agg, part), accept);
    if (isFunctionDecl(m)) checkFunction(m, agg, part, accept);
  }
}

export function checkValueObject(vo: ValueObject, accept: ValidationAcceptor): void {
  for (const m of vo.members) {
    if (isContainment(m)) {
      accept("error", diagMessage("loom.valueobject-contains-entity"), {
        node: m,
        property: "name",
        code: "loom.valueobject-contains-entity",
      });
    }
    if (isInvariant(m)) checkInvariant(m, envForValueObject(vo), accept);
    if (isProperty(m) && m.check) checkPropertyCheck(m, envForValueObject(vo), accept);
    if (isProperty(m) && m.maskUnless) {
      checkPropertyMask(m, envForValueObject(vo), accept);
      accept(
        "error",
        diagMessage("loom.field-mask-on-value-object", { vo: vo.name, field: m.name }),
        { node: m, property: "maskUnless", code: "loom.field-mask-on-value-object" },
      );
    }
    if (isDerivedProp(m)) {
      checkDerived(m, envForValueObject(vo), accept);
      if (m.name === "display" || m.name === "inspect") {
        // Reserved derived names are aggregate-only — VOs don't
        // participate in `string(x)` lowering or host-language
        // `ToString()`/`Inspect` emission.
        accept("error", diagMessage("loom.reserved-derived-on-vo", { name: m.name }), {
          node: m,
          property: "name",
          code: "loom.reserved-derived-on-vo",
        });
      }
    }
  }
}

// A `contains`-less entity-typed field (`line: OrderLine`) is a containment, so
// it may carry only what `contains` carries — a name, `[]`, and `?`.  The value
// property modifiers (`provenanced` / access / `= default` / `sensitive(...)` /
// inline `check`) are meaningless on a child entity; reject them with a pointer
// to the explicit form rather than silently dropping them at lowering.  Also
// mirrors `contains`' own `[]?` rejection (an empty collection encodes absence).
export function checkInferredContainment(p: Property, accept: ValidationAcceptor): void {
  if (!isInferredContainment(p)) return;
  const part = p.type.base.$type === "NamedType" ? p.type.base.target?.ref?.name : undefined;
  const label = part ?? "the entity";
  const reject = (
    property: "provenanced" | "access" | "default" | "sensitivity" | "check",
    modifier: string,
  ) =>
    accept(
      "error",
      diagMessage("loom.entity-field-modifier", {
        name: p.name,
        label,
        modifier,
        array: p.type.array ? "[]" : "",
      }),
      { node: p, property, code: "loom.entity-field-modifier" },
    );
  if (p.provenanced) reject("provenanced", "provenanced");
  if (p.access) reject("access", p.access);
  if (p.default) reject("default", "= default");
  if (p.sensitivity) reject("sensitivity", "sensitive(...)");
  if (p.check) reject("check", "check");
  if (p.type.array && p.type.optional) {
    accept("error", diagMessage("loom.entity-field-optional-collection", { name: p.name, label }), {
      node: p,
      property: "type",
      code: "loom.entity-field-optional-collection",
    });
  }
}

export function checkContainment(c: Containment, agg: Aggregate, accept: ValidationAcceptor): void {
  // An empty collection already encodes absence, so `[]?` is redundant
  // and almost certainly a mistake — reject it with a fixit pointer.
  if (c.collection && c.optional) {
    accept("error", diagMessage("loom.containment-optional-collection", { name: c.name }), {
      node: c,
      property: "optional",
      code: "loom.containment-optional-collection",
    });
  }
  const part = c.partType?.ref;
  if (!part) return;
  // Scope provider already restricts to local parts; this is a friendly
  // double-check in case of cross-aggregate ID-link errors.
  const owner = AstUtils.getContainerOfType(part, isAggregate);
  if (owner !== agg) {
    accept(
      "error",
      diagMessage("loom.containment-foreign-part", {
        name: part.name,
        owner: owner?.name ?? "?",
      }),
      { node: c, property: "partType", code: "loom.containment-foreign-part" },
    );
  }
}
