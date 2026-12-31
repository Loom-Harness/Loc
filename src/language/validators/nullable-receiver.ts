// A member of a `T?` value is refused unless the value is narrowed first.
//
// One rule for every member: a field read (`addr.city`), a scalar property
// (`note.length`), an intrinsic or collection-op call (`note.toUpper()`,
// `tags.count`), a value-object `equals`. Every backend emits a bare
// dereference for each of them, which the generated project's own compiler
// rejects (`this._note.length` on a `string | null` is TS18047) or which
// crashes at request time. The typing pass resolves the member through the
// optional level and narrows each chain prefix a guard names, so the receiver
// type a suffix sees is already the narrowed one; this check only reads it.
//
// A masked field a page reads is such a value: the api answers `null` to a caller
// who may not see it.
//
// Four kinds of read are not refused:
//   - a FIELD read in a `ui` / `component` body: the frontends spell it
//     null-safe (`p.budget?.amount`, `_frontend/optional-member.ts`), so a
//     detail page reads an optional value object's leaves, or the `value` of an
//     optional provenanced field, without a guard;
//   - `join` on a masked list, which a page shows as an empty one;
//   - a text test over an optional column in a query condition
//     (`not this.nick.contains(q)`), which lowering guards
//     (`language/optional-column-test.ts`);
//   - anything in a `test` body: a null there fails the test, which is what an
//     assertion over the value (`expect(p.office.line1).toBe(…)`) means.  A
//     collection op on an optional list is still refused in a unit `test`: it
//     is rendered on the list's own type.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { endedNullTest } from "../ended-null-test.js";
import {
  isComponent,
  isMemberSuffix,
  isPostfixChain,
  isTestBlock,
  isTestE2E,
  isUi,
  type MemberSuffix,
  type Model,
} from "../generated/ast.js";
import { optionalColumnTest } from "../optional-column-test.js";
import { typeToString } from "../type-system.js";
import { maskedInPage, simplePathKey } from "../typing/elaborate.js";
import { typingFor } from "../typing/shared.js";
import type { Ty } from "../typing/ty.js";
import { modelContents } from "./model-contents.js";

function inFrontend(node: AstNode): boolean {
  return (
    AstUtils.getContainerOfType(node, isUi) !== undefined ||
    AstUtils.getContainerOfType(node, isComponent) !== undefined
  );
}

function isDereference(recv: Ty & { kind: "optional" }, ms: MemberSuffix, frontend: boolean) {
  const inner = recv.inner;
  const fieldRead =
    !ms.call &&
    (inner.kind === "record" ||
      inner.kind === "valueobject" ||
      inner.kind === "id" ||
      (inner.kind === "generic" && inner.ctor === "provenanced"));
  return !(frontend && fieldRead);
}

export function checkNullableReceivers(model: Model, accept: ValidationAcceptor): void {
  for (const chain of modelContents(model).filter(isPostfixChain)) {
    const inUnitTest = AstUtils.getContainerOfType(chain, isTestBlock) !== undefined;
    if (AstUtils.getContainerOfType(chain, isTestE2E)) continue;
    if (optionalColumnTest(chain) !== undefined) continue;
    const typing = typingFor(chain);
    const frontend = inFrontend(chain);
    let recv = typing.synthAt(chain.head);
    let path = simplePathKey(chain.head);
    // The field the receiver is, when a page reads it masked.
    let masked: string | undefined;
    for (const suffix of chain.suffixes) {
      const own = typing.synthAt(suffix);
      if (
        recv?.kind === "optional" &&
        isMemberSuffix(suffix) &&
        isDereference(recv, suffix, frontend) &&
        // A page shows a masked list it may not see as an empty one.
        !(masked && recv.inner.kind === "array" && suffix.member === "join") &&
        (!inUnitTest || recv.inner.kind === "array")
      ) {
        // A member that does not exist at all is reported by the member and
        // intrinsic checks; that outranks its receiver's nullability.
        if (own?.kind === "unknown" && own.cause === "unresolved-member") break;
        const ended = path === undefined ? undefined : endedNullTest(chain, path);
        accept(
          "error",
          diagMessage("loom.nullable-receiver", {
            member: suffix.call ? `.${suffix.member}()` : `.${suffix.member}`,
            recv: typeToString(recv),
            masked,
            ended: ended?.path,
            endedBy: ended?.by,
          }),
          { node: suffix, property: "member", code: "loom.nullable-receiver" },
        );
        break;
      }
      const holder = recv?.kind === "optional" ? recv.inner : recv;
      masked =
        holder?.kind === "record" && isMemberSuffix(suffix) && maskedInPage(holder.shape, suffix)
          ? suffix.member
          : undefined;
      recv = own;
      path =
        path !== undefined && isMemberSuffix(suffix) && !suffix.call
          ? `${path}.${suffix.member}`
          : undefined;
    }
  }
}
