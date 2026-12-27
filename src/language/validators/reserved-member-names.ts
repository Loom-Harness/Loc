// `loom.reserved-member-name` — a member named like one every JavaScript object
// already has.  The generated node code escapes such a name as a class member,
// but it cannot escape a wire key:
//
//   - `constructor`: a request body that leaves the key out still answers
//     `Object` for `body.constructor`, so an omitted optional value is refused
//     as a mistyped one;
//   - `__proto__`: an object literal's `__proto__` key sets the object's
//     prototype and declares nothing, so an enum value or a service operation of
//     the name is missing at run time;
//   - `toString`, `valueOf`, `hasOwnProperty`, `toLocaleString`, `isPrototypeOf`,
//     `propertyIsEnumerable`: as `constructor`, an omitted optional value reads
//     the inherited function, and MikroORM types a row with a `toString` member
//     as a primitive key, so its repository does not compile.
//
// `prototype` is a member of functions only, and works.  The names are refused
// on every platform, so a model that validates stays portable.

import type { AstNode, ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  Containment,
  Create,
  DerivedProp,
  DomainServiceOperation,
  EnumValue,
  FunctionDecl,
  isFunctionDecl,
  isParameter,
  type Model,
  Operation,
  Parameter,
  PortOperation,
  Property,
  StateField,
  UserField,
} from "../generated/ast.js";
import { isAuthorsDeclaration, isWrittenInSource } from "../macro-origin.js";
import { modelContents } from "./model-contents.js";

/** The members of `Object.prototype` a model member may not take, besides
 *  `__proto__`. */
const OBJECT_MEMBERS: ReadonlySet<string> = new Set([
  "constructor",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "toLocaleString",
  "isPrototypeOf",
  "propertyIsEnumerable",
]);

/** The declarations that name a member, by the word the message uses. */
const MEMBER_KINDS: Readonly<Record<string, string>> = {
  [Property.$type]: "field",
  [Containment.$type]: "field",
  [UserField.$type]: "field",
  [StateField.$type]: "state field",
  [DerivedProp.$type]: "derived",
  [Operation.$type]: "operation",
  [DomainServiceOperation.$type]: "operation",
  [PortOperation.$type]: "operation",
  [Create.$type]: "create",
  [FunctionDecl.$type]: "function",
  [Parameter.$type]: "parameter",
  [EnumValue.$type]: "enum value",
};

function takesObjectMemberName(node: AstNode, name: string): boolean {
  if (name === "__proto__") return true;
  if (!OBJECT_MEMBERS.has(name)) return false;
  // An enum value is an own key of its object, and a function's parameter is a
  // local that never crosses the wire.
  if (node.$type === EnumValue.$type) return false;
  return !(isParameter(node) && isFunctionDecl(node.$container));
}

export function checkReservedMemberNames(model: Model, accept: ValidationAcceptor): void {
  const hits: { node: AstNode; kind: string; name: string }[] = [];
  for (const node of modelContents(model)) {
    const kind = MEMBER_KINDS[node.$type];
    if (kind === undefined) continue;
    const name = (node as { name?: unknown }).name;
    if (typeof name !== "string" || !takesObjectMemberName(node, name)) continue;
    if (isAuthorsDeclaration(node)) hits.push({ node, kind, name });
  }
  // The request and response records a macro writes copy the members of the
  // aggregate they describe; the written member is the one to rename.
  const written = new Set(hits.filter((h) => isWrittenInSource(h.node)).map((h) => h.name));
  for (const { node, kind, name } of hits) {
    if (!isWrittenInSource(node) && written.has(name)) continue;
    accept("error", diagMessage("loom.reserved-member-name", { kind, name }), {
      node,
      property: "name" as never,
      code: "loom.reserved-member-name",
    });
  }
}
