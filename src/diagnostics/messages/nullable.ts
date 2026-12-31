// The `nullable` family of the diagnostic-message catalog: a member read, a write, a call
// or a copy of a value that may be absent.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import { endedNullTest, endedPartTest, type MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["nullable"] as const;

/** An optional part that is written or called; `ended` names a test of it that no longer holds, and
 *  `endedBy` what ended it. */
type AbsentPart = {
  path: unknown;
  holder: unknown;
  type: unknown;
  ended?: unknown;
  endedBy?: unknown;
};

export const messages = {
  "loom.nullable-receiver#write": (p: AbsentPart) =>
    `Cannot assign '${p.path}': '${p.holder}' ('${p.type}') may be absent. ` +
    (p.ended
      ? endedPartTest(p.ended, p.endedBy).trim()
      : `Write it where a test has found it: \`if ${p.holder} != null { … }\`, or after \`precondition ${p.holder} != null\`.`),
  "loom.nullable-receiver#call": (p: AbsentPart) =>
    `Cannot call '${p.path}': '${p.holder}' ('${p.type}') may be absent. ` +
    (p.ended
      ? endedPartTest(p.ended, p.endedBy).trim()
      : `Call it where a test has found it: \`if ${p.holder} != null { … }\`, or after \`precondition ${p.holder} != null\`.`),
  "loom.nullable-receiver": (p: {
    member: unknown;
    recv: unknown;
    /** The masked field the receiver is, where a page reads one. */
    masked?: unknown;
    ended?: unknown;
    endedBy?: unknown;
  }) =>
    `'${p.member}' can't be read on '${p.recv}' — ` +
    (p.masked
      ? `'${p.masked}' is masked, so the api answers null to a caller who may not see it.`
      : `the receiver may be null and every backend emits a bare dereference.`) +
    (p.ended
      ? endedNullTest(p.ended, p.endedBy)
      : ` Guard it with a null test the read depends on: '<expr> != null ? <expr>${p.member} : …', ` +
        `'<expr> != null and <expr>${p.member} …' or '<expr> == null or <expr>${p.member} …'.`),
  "loom.nullable-receiver#with": (p: {
    value: unknown;
    recv: unknown;
    ended?: unknown;
    endedBy?: unknown;
  }) =>
    `'${p.value} with { … }' needs a value to start from, and '${p.value}' is '${p.recv}', which may be null.` +
    (p.ended
      ? endedNullTest(p.ended, p.endedBy)
      : ` Guard it with a null test first, or build the value from its type.`),
  "loom.nullable-receiver#statement": (p: { where: unknown; name: unknown; use: unknown }) =>
    `'${p.where}': '${p.name}' may be null (it is bound to a read that can find no row), so ` +
    `'${p.use}' dereferences it unguarded on every backend.  Narrow it first: ` +
    `'if let x = ${p.name} { … } else { … }'.`,
} satisfies Record<string, MessageEntry>;
