// What `published` opens and what it requires.
//
// A context's event, enum, value object or record is internal to the context
// unless it carries `published`; every aggregate's id is published without a
// word.  Three rules keep that boundary honest:
//
//   - `loom.published-carries-internal` — a published declaration may carry
//     only built-ins, ids, root-level (shared-kernel) types and published
//     types.  A field (or a union arm, or an element of a list / optional)
//     naming an internal type of its own context would leak that type to every
//     context that uses the declaration.
//   - `loom.published-root-level` (a warning) — a root-level declaration is
//     the shared kernel, visible everywhere already; `published` on it is
//     redundant.
//   - `loom.foreign-internal-declaration` — inside a context, naming an event,
//     enum, value object or record that another context keeps internal (a
//     type, an `on(e: …)` subscription, a `send`) is refused.
//
// References a macro synthesises carry no source text and are not checked; a
// built-in library declaration is never internal.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { builtinDocumentOf } from "../builtin-libraries.js";
import {
  type BoundedContext,
  type EnumDecl,
  type EventDecl,
  isBoundedContext,
  isEnumDecl,
  isEventDecl,
  isNamedType,
  isOnDecl,
  isPayloadDecl,
  isProjectionOn,
  isProperty,
  isSendTarget,
  isValueObject,
  type Model,
  type PayloadDecl,
  type ValueObject,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

type Publishable = EventDecl | EnumDecl | ValueObject | PayloadDecl;

function isPublishable(node: AstNode): node is Publishable {
  return isEventDecl(node) || isEnumDecl(node) || isValueObject(node) || isPayloadDecl(node);
}

/** The source keyword a declaration is written with. */
function keywordOf(decl: Publishable): string {
  if (isEventDecl(decl)) return "event";
  if (isEnumDecl(decl)) return "enum";
  if (isValueObject(decl)) return "valueobject";
  return decl.kind;
}

/** The nodes whose types a declaration carries across a context boundary: its
 *  fields, and a named union's arms. */
function carriedTypeRoots(decl: Publishable): AstNode[] {
  if (isEventDecl(decl)) return decl.fields;
  if (isValueObject(decl)) return decl.members.filter(isProperty);
  if (isPayloadDecl(decl)) return [...decl.fields, ...decl.variants];
  return [];
}

function contextOf(node: AstNode): BoundedContext | undefined {
  return AstUtils.getContainerOfType(node, isBoundedContext);
}

export function checkPublished(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isPublishable(node) || !node.published || !node.$cstNode) continue;
    const home = contextOf(node);
    if (!home) {
      accept(
        "warning",
        diagMessage("loom.published-root-level", { kind: keywordOf(node), name: node.name }),
        { node, keyword: "published", code: "loom.published-root-level" },
      );
      continue;
    }
    for (const carrier of carriedTypeRoots(node)) {
      for (const t of AstUtils.streamAllContents(carrier)) {
        if (!isNamedType(t)) continue;
        const target = t.target.ref;
        if (!target || builtinDocumentOf(target)) continue;
        if (contextOf(target)?.name !== home.name) continue;
        if (!isPublishable(target) || target.published) continue;
        accept(
          "error",
          diagMessage("loom.published-carries-internal", {
            kind: keywordOf(node),
            decl: `${home.name}.${node.name}`,
            name: target.name,
            context: home.name,
            keyword: keywordOf(target),
          }),
          { node: t, property: "target", code: "loom.published-carries-internal" },
        );
      }
    }
  }
}

/** The reference slots a foreign event, enum, value object or record is
 *  named in, by container type.  An `X id` is not listed: every aggregate's
 *  id is published. */
function foreignReference(
  node: AstNode,
): { target: AstNode | undefined; property: string } | undefined {
  if (isNamedType(node)) return { target: node.target.ref, property: "target" };
  if (isOnDecl(node) || isProjectionOn(node)) return { target: node.event.ref, property: "event" };
  if (isSendTarget(node) && node.context?.ref) {
    const ctx = node.context.ref;
    const record = ctx.members.find((m) => isPayloadDecl(m) && m.name === node.record);
    return { target: record, property: "record" };
  }
  return undefined;
}

export function checkForeignInternal(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!node.$cstNode) continue;
    const ref = foreignReference(node);
    const target = ref?.target;
    if (!ref || !target || !isPublishable(target) || target.published || builtinDocumentOf(target))
      continue;
    const here = contextOf(node);
    const home = contextOf(target);
    if (!here || !home || home.name === here.name) continue;
    accept(
      "error",
      diagMessage("loom.foreign-internal-declaration", {
        here: here.name,
        name: `${home.name}.${target.name}`,
        context: home.name,
        keyword: keywordOf(target),
        bare: target.name,
      }),
      { node, property: ref.property as never, code: "loom.foreign-internal-declaration" },
    );
  }
}
