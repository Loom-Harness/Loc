// ---------------------------------------------------------------------------
// Linker — identical to Langium's, minus one `console.warn`.
//
// `DefaultLinker.createLinkingError` warns on stderr when a reference is
// resolved before its document reaches `ComputedScopes`:
//
//     Attempted reference resolution before document reached ComputedScopes
//     state (file:///…/main.ddd).
//
// In a stock Langium language that IS a bug hint, which is why it is there.
// In Loom it is expected, and it is expected BY DESIGN: the macro expander
// (`src/macros/expander.ts`) runs as a `DocumentState.IndexedContent` hook —
// deliberately before scope computation, so the members it synthesises are
// in the tree the scope pass then walks.  Reading a macro argument's
// reference there is precisely "resolution before ComputedScopes", and any
// `.ddd` whose macro arguments do not all resolve prints the warning once per
// probe.  On the field-test corpus a single mistyped type (`str` for
// `string`) printed it three times ahead of the one real diagnostic.
//
// The warning is therefore noise about a decision this codebase already made,
// and it goes to stderr where it cannot be filtered by the caller.  The
// linking ERROR it accompanies is untouched — same message, same range, same
// diagnostic.  If early resolution ever does become a bug here, the failing
// reference still reports itself.
// ---------------------------------------------------------------------------

import {
  type AstNode,
  type AstNodeDescription,
  AstUtils,
  type Cancellation,
  DefaultLinker,
  type LangiumDocument,
  type LinkingError,
  type ReferenceInfo,
} from "langium";
import { AUDIT_ENTRY_TYPE } from "../util/audit-names.js";
import {
  isAggregate,
  isChannelSource,
  isEntityPart,
  isEnumDecl,
  isEventDecl,
  isPayloadDecl,
  isValueObject,
  isVariantArm,
  isVariantStmtArm,
  type VariantArm,
  type VariantStmtArm,
} from "./generated/ast.js";
import { nearestType, primitiveTypeNames, typeAliasFor } from "./type-catalogue.js";

/** The reference type every TYPE position resolves through.  `NamedDecl` is
 *  used in exactly two grammar rules, `NamedType` (`target=[NamedDecl:ID]`) and
 *  `IdType` (`target=[NamedDecl:ID] 'id'`), so an unresolved one is always a
 *  user writing a type that does not exist — never some other broken link. */
const TYPE_REFERENCE = "NamedDecl";

export class DddLinker extends DefaultLinker {
  /** Links every reference of `document`, also one that was read before: a request of the
   *  editor may read it while the build has the declarations of a file out of the index, and
   *  what it found then, or did not find, would stay. */
  override async link(
    document: LangiumDocument,
    cancelToken?: Cancellation.CancellationToken,
  ): Promise<void> {
    this.unlink(document);
    await super.link(document, cancelToken);
  }

  protected override createLinkingError(
    refInfo: ReferenceInfo,
    targetDescription?: AstNodeDescription,
  ): LinkingError {
    const referenceType = this.reflection.getReferenceType(refInfo);
    const name = refInfo.reference.$refText;
    return {
      info: refInfo,
      message:
        referenceType === TYPE_REFERENCE
          ? unknownTypeMessage(name, refInfo.container)
          : isChannelSource(refInfo.container) && refInfo.property === "channel"
            ? `channelSource '${refInfo.container.name}' binds \`for: ${name}\`, but no channel named '${name}' is declared.`
            : `Could not resolve reference to ${referenceType} named '${name}'.`,
      targetDescription,
    };
  }
}

/** The message a TYPE position gets instead of Langium's internal one.
 *
 *  `length: duration` reported "Could not resolve reference to NamedDecl named
 *  'duration'." — which names an internal grammar type, does not say the
 *  position is a type at all, and offers nothing to try.  (`docs/language.md`
 *  does say "there is no duration field type on the wire"; the compiler did
 *  not.)  This says what kind of thing was expected, what exists, and — when
 *  the name is a near miss, the far more common case (`strng` for `string`) —
 *  which one was probably meant. */
function unknownTypeMessage(name: string, container: AstNode): string {
  if (name === "duration") return DURATION_NOT_A_TYPE;
  const enumArm = enumValueArmMessage(name, container);
  if (enumArm) return enumArm;
  // Declared TYPES reachable from this document, so the hint can land on a
  // user's own `valueobject` / `enum` as readily as on a primitive.
  //
  // Type declarations ONLY — not "every named node".  The walk runs over the
  // MACRO-EXPANDED tree, so a `name` harvested indiscriminately also picks up
  // the operations `has crud` synthesises and the page state
  // `has scaffold` synthesises: `occurredOn: date` was answered with
  // "Did you mean 'update'?" (a crud operation) and, once a scaffolded
  // `ui` was present, "Did you mean 'data'?" (a page state variable).  Both
  // are confidently wrong — they name something that can never stand in a
  // type position, so following the hint replaces one error with another.
  const declared = new Set<string>();
  const root = AstUtils.findRootNode(container);
  if (root) {
    for (const node of AstUtils.streamAllContents(root)) {
      if (
        !isEnumDecl(node) &&
        !isValueObject(node) &&
        !isEventDecl(node) &&
        !isPayloadDecl(node) &&
        !isAggregate(node) &&
        !isEntityPart(node)
      )
        continue;
      const n = (node as { name?: unknown }).name;
      if (typeof n === "string" && n.length > 0) declared.add(n);
    }
  }
  // `AuditEntry` is a built-in return type, not a field type; `bytes` stands
  // only on a request record.
  const primitives = primitiveTypeNames().filter((p) => p !== AUDIT_ENTRY_TYPE && p !== "bytes");
  // `time` (a time-of-day with no date) is DECLINED, not missing: without a
  // date it has no defined ordering across a DST change, so the message says
  // so instead of offering a near miss.
  if (name === "time" && !declared.has(name)) {
    return (
      `Unknown type 'time'.  Loom has no time-of-day type: a time without a date has no ` +
      `defined ordering across a daylight-saving change.  Use 'datetime' for an instant, or ` +
      `'date' for a calendar day.`
    );
  }
  // A near miss first (`strng`); failing that, a spelling borrowed from another
  // language (`boolean`, `integer`, `uuid`) that no edit distance would bridge.
  const near = nearestType(name, [...primitives, ...declared]);
  const hints = near ? [near] : typeAliasFor(name);
  const hint = hints.map((h) => `'${h}'`).join(" or ");
  return (
    `Unknown type '${name}'.${hint ? ` Did you mean ${hint}?` : ""}  Field types are: ` +
    `${primitives.join(", ")} — or an enum / valueObject declared in scope; a reference ` +
    `to another aggregate is spelled '<Aggregate> id'.`
  );
}

/** `duration` is a real expression type (`hours(4)`, `a - b` over datetimes)
 *  but has no storage or wire form, so it is never a field / parameter /
 *  return type.  Said directly, because the generic "Unknown type" list reads
 *  as though the author misspelled something. */
const DURATION_NOT_A_TYPE =
  "'duration' cannot be written as a type: a duration exists only inside expressions " +
  "(`hours(4)`, `openedAt + days(2)`, `now - openedAt`) and has no field, parameter or " +
  "return form, because it has no wire or storage shape. Carry the amount as an 'int' " +
  "in a fixed unit instead (`function slaHours(p: Priority): int`) and build the " +
  "duration where it is used (`openedAt + hours(slaHours(priority))`).";

/** An enum VALUE written as an arm of a `match` whose subject is not of that
 *  enum.  (Over an enum subject the arm is no type reference, and its name is
 *  never reported here.)  The bare "Unknown type 'Urgent'" would send the author
 *  hunting for a missing declaration.  The first such arm gets the explanation;
 *  each later arm points back to it, so one mistake reads as one. */
function enumValueArmMessage(name: string, container: AstNode): string | undefined {
  const arm = AstUtils.getContainerOfType(
    container,
    (n): n is VariantArm | VariantStmtArm => isVariantArm(n) || isVariantStmtArm(n),
  );
  if (!arm) return undefined;
  const root = AstUtils.findRootNode(container);
  const enumOf = new Map<string, string>();
  for (const node of AstUtils.streamAllContents(root)) {
    if (!isEnumDecl(node)) continue;
    for (const v of node.values) if (!enumOf.has(v.name)) enumOf.set(v.name, node.name);
  }
  const enumName = enumOf.get(name);
  if (!enumName) return undefined;
  const arms =
    (arm.$container as { varArms?: readonly (VariantArm | VariantStmtArm)[] }).varArms ?? [];
  const firstEnumArm = arms.find((a) => {
    const ref = (a.varType?.base as { target?: { $refText?: string } } | undefined)?.target;
    return ref?.$refText !== undefined && enumOf.has(ref.$refText);
  });
  if (firstEnumArm && firstEnumArm !== arm) {
    return `'${name}' is a value of enum '${enumName}', not a type — see the first arm of this match.`;
  }
  return (
    `'${name}' is a value of enum '${enumName}', but this 'match' is not on a '${enumName}' ` +
    `value. Match on one, or name the variants of the subject's union.`
  );
}
