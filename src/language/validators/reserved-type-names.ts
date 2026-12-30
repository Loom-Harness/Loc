// `loom.reserved-type-name` — a domain type named like a name the generated
// code binds where no emitter can re-spell it.
//
// The emitters alias or qualify a framework or runtime name a domain type
// shares, so `aggregate Page` or `aggregate Request` builds.  What is left is
// a name the generated code binds on its own account: a TypeScript global the
// emitted code calls (`Promise`), a generated module an aggregate of the name
// would overwrite (`app/kernel/errors.py` for `Errors`), a generated member a
// type of the name cannot hold (the .NET factory `Create`).  Two bindings of
// one simple name do not build, so the name is refused here, on every target
// alike, and the model stays portable across the backend matrix; nothing is
// renamed or escaped.  A context named `permissions` is refused under the same
// code for language ambiguity (`Ctx.permissions.x`).  The table and its
// completeness gates live in `src/util/reserved-type-names.ts`.
//
// `loom.reserved-event-field` is the member-level case: an event field named
// like the tag every emitted event carries.  `loom.reserved-union-field` is the
// same clash on a union: a variant that is a record or an aggregate is written
// with its fields beside the tag `type`, which names the variant.

import type { AstNode, ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { reservedContextName, reservedTypeName } from "../../util/reserved-type-names.js";
import {
  isAggregate,
  isBoundedContext,
  isDomainService,
  isEntityPart,
  isEnumDecl,
  isEventDecl,
  isNamedType,
  isPayloadDecl,
  isProperty,
  isTypeRef,
  isValueObject,
  type Model,
  type NamedDecl,
  type Property,
  type TypeAtom,
  type TypeRef,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

/** The member every emitted event carries its own name in: the discriminant of
 *  the `DomainEvent` union and of the event's wire form.  A field of that name
 *  would be a second member of it. */
const EVENT_TAG = "type";
/** What the names of the keys start with that a delivery adds to its stored event
 *  (`DELIVERY_ENVELOPE`). */
const RUNTIME_KEY = "__";

/** The member a union variant carries its own name in, and a problem document
 *  its URI (RFC 7807), so an `error` never declares it. */
const UNION_TAG = "type";

/** The field of a declaration that clashes with the union tag. */
function tagField(decl: NamedDecl | undefined): Property | undefined {
  if (!decl) return undefined;
  if (isPayloadDecl(decl)) return decl.fields.find((f) => f.name === UNION_TAG);
  if (isAggregate(decl) || isValueObject(decl))
    return [...decl.members].find((m): m is Property => isProperty(m) && m.name === UNION_TAG);
  return undefined;
}

/** The variants of a union type or a named union; none for any other node. */
function unionVariants(node: AstNode): readonly (TypeRef | TypeAtom)[] {
  if (isTypeRef(node) && node.alternatives.length > 0) return [node, ...node.alternatives];
  if (isPayloadDecl(node)) return node.variants;
  return [];
}

function checkUnionTags(node: AstNode, accept: ValidationAcceptor): void {
  if (isPayloadDecl(node) && node.kind === "error") {
    const field = tagField(node);
    if (field)
      accept("error", diagMessage("loom.reserved-union-field#error", { name: node.name }), {
        node: field,
        property: "name",
        code: "loom.reserved-union-field",
      });
  }
  for (const v of unionVariants(node)) {
    // A list or a paged variant is carried under its own key beside the tag.
    if (v.array || v.ctors.length > 0 || !isNamedType(v.base)) continue;
    const decl = v.base.target?.ref;
    // An error is reported once, where it is declared.
    if (!tagField(decl) || (isPayloadDecl(decl) && decl.kind === "error")) continue;
    accept("error", diagMessage("loom.reserved-union-field", { name: decl!.name }), {
      node: v.base,
      code: "loom.reserved-union-field",
    });
  }
}

/** The declaration kinds that become a generated type, by the keyword that
 *  declares them (a payload reports its own `command` / `query` / … kind). */
function typeKeyword(node: unknown): string | undefined {
  if (isAggregate(node)) return "aggregate";
  if (isEntityPart(node)) return "entity";
  if (isValueObject(node)) return "valueobject";
  if (isEnumDecl(node)) return "enum";
  if (isEventDecl(node)) return "event";
  if (isPayloadDecl(node)) return node.kind;
  if (isDomainService(node)) return "domainService";
  return undefined;
}

export function checkReservedTypeNames(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    checkUnionTags(node, accept);
    if (isBoundedContext(node)) {
      const ctx = reservedContextName(node.name);
      if (ctx) {
        accept(
          "error",
          diagMessage("loom.reserved-type-name#context", { name: node.name, reason: ctx.reason }),
          { node, property: "name", code: "loom.reserved-type-name" },
        );
      }
      continue;
    }
    if (isEventDecl(node)) {
      for (const field of node.fields) {
        if (field.name === EVENT_TAG)
          accept("error", diagMessage("loom.reserved-event-field", { event: node.name }), {
            node: field,
            property: "name",
            code: "loom.reserved-event-field",
          });
        else if (field.name.startsWith(RUNTIME_KEY))
          accept(
            "error",
            diagMessage("loom.reserved-event-field#runtime-key", {
              event: node.name,
              field: field.name,
            }),
            { node: field, property: "name", code: "loom.reserved-event-field" },
          );
      }
    }
    const keyword = typeKeyword(node);
    if (keyword === undefined) continue;
    const name = (node as { name?: unknown }).name;
    if (typeof name !== "string") continue;
    const entry = reservedTypeName(name);
    if (!entry) continue;
    accept(
      "error",
      diagMessage("loom.reserved-type-name", {
        keyword,
        name,
        binders: entry.bindings.map((b) => `${b.binder} (${b.target})`).join(", "),
      }),
      { node, property: "name", code: "loom.reserved-type-name" },
    );
  }
}
