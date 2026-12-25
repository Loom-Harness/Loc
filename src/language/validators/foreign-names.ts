// A declaration of another context is named with its context (`loom.foreign-name-unqualified`).
//
// Inside a context, a type, an `X id`, a projection's `from` / `join` and an
// `on(e: …)` subscription that name a declaration of ANOTHER context spell it
// `Context.Name`, so the dependency on that context is visible where it is
// used.  A bare name stays legal for a declaration of the enclosing context,
// for a root-level declaration (the shared kernel), for a built-in library
// declaration, and at system level, outside every context.  References a macro
// synthesises carry no source text of their own and are not checked.
//
// A type of another context keeps its bare name in what this context
// generates, so one context cannot hold two of that name: `P.Kind` beside a
// local `Kind`, or beside `F.Kind`, is refused (`loom.foreign-name-clash`).
// So is `P.Order id` beside a local aggregate `Order`: the id type and the
// table its foreign key references are found by that name.
//
// A subscription is matched by the event's bare name too, so one context cannot
// subscribe to a foreign event that shares its name with a local event or with a
// subscribed event of a third context, and one ui cannot listen to two of a name.

import { type AstNode, AstUtils, type Reference, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { builtinDocumentOf } from "../builtin-libraries.js";
import {
  type BoundedContext,
  isAggregate,
  isBoundedContext,
  isDeployable,
  isEntityPart,
  isEnumDecl,
  isEventDecl,
  isNamedType,
  isOnDecl,
  isParameter,
  isPayloadDecl,
  isProjection,
  isProjectionOn,
  isUiNotification,
  isValueObject,
  isWorkflow,
  isWorkflowCreateDecl,
  type Model,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

/** The reference slots a foreign declaration is named in, by container type. */
const SLOTS: Readonly<Record<string, string>> = {
  NamedType: "target",
  IdType: "target",
  ProjectionJoin: "aggregate",
  Projection: "source",
  OnDecl: "event",
  ProjectionOn: "event",
};

function isTypeDeclaration(n: AstNode) {
  return (
    isAggregate(n) ||
    isEntityPart(n) ||
    isValueObject(n) ||
    isEnumDecl(n) ||
    isEventDecl(n) ||
    isPayloadDecl(n) ||
    isProjection(n) ||
    isWorkflow(n)
  );
}

/** The types `ctx` declares, entity parts included, by name. */
function typesOf(ctx: BoundedContext): Map<string, AstNode> {
  const out = new Map<string, AstNode>();
  const members = ctx.members.flatMap((m): AstNode[] =>
    isAggregate(m) ? [m, ...m.members.filter(isEntityPart)] : [m],
  );
  for (const m of members) if (isTypeDeclaration(m)) out.set(m.name, m);
  return out;
}

export function checkForeignNames(model: Model, accept: ValidationAcceptor): void {
  const types = new Map<BoundedContext, Map<string, AstNode>>();
  for (const node of modelContents(model)) {
    const property = SLOTS[node.$type];
    if (!property || !node.$cstNode) continue;
    const ref = Reflect.get(node, property) as Reference<AstNode> | undefined;
    const target = ref?.ref;
    if (!ref || !target) continue;
    if (ref.$refText.includes(".")) {
      checkNameClash(node, target, types, accept);
      continue;
    }
    const here = AstUtils.getContainerOfType(node, isBoundedContext);
    if (!here) continue;
    const home = AstUtils.getContainerOfType(target, isBoundedContext);
    if (!home || home.name === here.name || builtinDocumentOf(target)) continue;
    accept(
      "error",
      diagMessage("loom.foreign-name-unqualified", {
        name: ref.$refText,
        context: home.name,
        here: here.name,
      }),
      {
        node,
        property: property as never,
        code: "loom.foreign-name-unqualified",
        data: { context: home.name },
      },
    );
  }
}

/** The event `node` subscribes to, and the reference slot naming it: an
 *  `on(e: …)` reactor or fold, an event-typed workflow `create` parameter, or a
 *  ui `on Ctx.Event(e)` handler. */
function subscribedEvent(node: AstNode): { target: AstNode; property: string } | undefined {
  if (isOnDecl(node) || isProjectionOn(node) || isUiNotification(node)) {
    const target = node.event?.ref;
    return target && { target, property: "event" };
  }
  if (!isNamedType(node)) return undefined;
  const param = node.$container?.$container;
  if (!isParameter(param) || !isWorkflowCreateDecl(param.$container)) return undefined;
  const target = node.target?.ref;
  return isEventDecl(target) ? { target, property: "target" } : undefined;
}

/** Refuse a subscription whose event shares its bare name with another event of
 *  the same subscriber: a context (its own events, then what its workflows and
 *  projections subscribe to, in source order) or a ui. */
export function checkSubscriptionNameClashes(model: Model, accept: ValidationAcceptor): void {
  const seen = new Map<AstNode, Map<string, AstNode>>();
  for (const node of modelContents(model)) {
    const sub = subscribedEvent(node);
    if (!sub) continue;
    const ui = isUiNotification(node) ? node.$container : undefined;
    const here = AstUtils.getContainerOfType(node, isBoundedContext);
    const subscriber = ui ?? here;
    const home = AstUtils.getContainerOfType(sub.target, isBoundedContext);
    const name = (sub.target as { name?: string }).name;
    if (!subscriber || !home || !name) continue;
    let known = seen.get(subscriber);
    if (!known) {
      known = new Map();
      for (const m of here?.members ?? []) if (isEventDecl(m)) known.set(m.name, m);
      seen.set(subscriber, known);
    }
    const holder = known.get(name);
    if (!holder) known.set(name, sub.target);
    const other = holder && AstUtils.getContainerOfType(holder, isBoundedContext);
    if (!other || other === home) continue;
    const property = sub.property as never;
    if (ui) {
      accept(
        "error",
        diagMessage("loom.foreign-name-clash#ui-events", {
          name,
          ui: (ui as { name?: string }).name,
          first: other.name,
          context: home.name,
        }),
        { node, property, code: "loom.foreign-name-clash" },
      );
      continue;
    }
    accept(
      "error",
      other === here || home === here
        ? diagMessage("loom.foreign-name-clash#local-event", {
            name,
            here: here?.name,
            context: home === here ? other.name : home.name,
          })
        : diagMessage("loom.foreign-name-clash#two-events", {
            name,
            here: here?.name,
            first: other.name,
            context: home.name,
          }),
      { node, property, code: "loom.foreign-name-clash" },
    );
  }
}

/** The same rule over what one deployable hosts: its events share one
 *  dispatcher, so a listener takes the event of its own declaration and every
 *  other hosted event of that bare name.  A clash inside one context is
 *  `checkSubscriptionNameClashes`'s. */
export function checkHostedSubscriptionNameClashes(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isDeployable(node)) continue;
    const hosted = node.contextRefs.flatMap((r) => (r.ref ? [r.ref] : []));
    // What each bare name means on this deployable: an event a hosted context
    // raises, else the first one a hosted context listens to.
    const known = new Map<string, { event: AstNode; by: BoundedContext }>();
    for (const ctx of hosted) {
      for (const m of ctx.members) if (isEventDecl(m)) known.set(m.name, { event: m, by: ctx });
    }
    const reported = new Set<string>();
    for (const ctx of hosted) {
      for (const inner of AstUtils.streamAllContents(ctx)) {
        const sub = subscribedEvent(inner);
        const home = sub && AstUtils.getContainerOfType(sub.target, isBoundedContext);
        const name = (sub?.target as { name?: string } | undefined)?.name;
        if (!sub || !home || !name) continue;
        const holder = known.get(name);
        if (!holder) {
          known.set(name, { event: sub.target, by: ctx });
          continue;
        }
        const other = AstUtils.getContainerOfType(holder.event, isBoundedContext);
        if (!other || other === home || holder.by === ctx || other === ctx) continue;
        if (reported.has(name)) continue;
        reported.add(name);
        accept(
          "error",
          diagMessage("loom.foreign-name-clash#hosted-events", {
            name,
            deployable: node.name,
            listener: ctx.name,
            context: home.name,
            other: other.name,
          }),
          { node, property: "name", code: "loom.foreign-name-clash" },
        );
      }
    }
  }
}

/** Refuse the type `Ctx.Name`, or the id `Ctx.Name id`, at `node` when `Name` already means another type
 *  in the context around it.  `types` holds, per context, what each name means
 *  there so far: its own declarations, then the foreign ones in source order. */
function checkNameClash(
  node: AstNode,
  target: AstNode,
  types: Map<BoundedContext, Map<string, AstNode>>,
  accept: ValidationAcceptor,
): void {
  // An event is named in a subscription, which reads it and holds no such type.
  const id = node.$type === "IdType";
  if ((node.$type !== "NamedType" && !id) || isEventDecl(target)) return;
  const here = AstUtils.getContainerOfType(node, isBoundedContext);
  const home = AstUtils.getContainerOfType(target, isBoundedContext);
  const name = (target as { name?: string }).name;
  if (!here || !home || home === here || !name) return;
  const known = types.get(here) ?? typesOf(here);
  types.set(here, known);
  const holder = known.get(name);
  const other = holder && AstUtils.getContainerOfType(holder, isBoundedContext);
  const property = "target" as never;
  if (id) {
    if (other === here && (isAggregate(holder) || isEntityPart(holder)))
      accept(
        "error",
        diagMessage("loom.foreign-name-clash#id", { name, here: here.name, context: home.name }),
        { node, property, code: "loom.foreign-name-clash" },
      );
    return;
  }
  if (!holder) known.set(name, target);
  if (!holder || holder === target) return;
  accept(
    "error",
    other && other !== here
      ? diagMessage("loom.foreign-name-clash#two-foreign", {
          name,
          here: here.name,
          first: other.name,
          context: home.name,
        })
      : diagMessage("loom.foreign-name-clash", { name, here: here.name, context: home.name }),
    { node, property, code: "loom.foreign-name-clash" },
  );
}
