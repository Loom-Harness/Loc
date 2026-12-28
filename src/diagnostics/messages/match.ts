// The `match` family of the diagnostic-message catalog: the `match` expression and statement, over conditions, a union or an enum value.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["match"] as const;

export const messages = {
  "loom.match-subject-not-simple":
    `A variant 'match' subject must be a simple reference or let-bound name — not a call. ` +
    `Bind the result to a 'let' first, then match on that name (avoids double-evaluation).`,
  "loom.match-empty": "Empty 'match { }' — must declare at least one arm or an 'else' branch.",
  "loom.match-no-else":
    "This 'match' has no value when none of its conditions holds. End it with 'else => …', " +
    "or 'else => null' where the value may be absent.",
  "loom.match-non-union-subject": (p: { subjectType: unknown }) =>
    `variant 'match' subject is not a union — its type is ${
      p.subjectType
    }. A variant match discriminates an 'or'-union value by variant.`,
  "loom.match-unknown-variant": (p: { varType: unknown; variants: unknown }) =>
    `variant 'match' arm names '${p.varType}', which is not a variant of the subject union {${p.variants}}.`,
  "loom.match-unknown-variant#no-result": (p: { varType: unknown }) =>
    `Variant 'match' arm names '${p.varType}', but the operation returns nothing, so no value of ` +
    `any type is answered.  Write its success arm \`Ok => …\`.`,
  "loom.match-unknown-variant#answer": (p: { varType: unknown; answers: unknown }) =>
    `Variant 'match' arm names '${p.varType}', but the route answers '${p.answers}'.  Write its ` +
    `success arm \`${p.answers} answer => …\`; \`else\` runs when the write fails.`,
  "loom.match-unknown-variant#ok-binding": (p: { binding: unknown }) =>
    `The \`Ok\` arm binds '${p.binding}', but the operation returns nothing.  Write \`Ok => …\`.`,
  "loom.match-unknown-variant#ok-on-value": () =>
    "`Ok => …` is the success arm of an operation that returns nothing.  This 'match' is on a " +
    "value: name each arm by its type.",
  "loom.match-duplicate-variant": (p: { varType: unknown }) =>
    `variant 'match' matches '${p.varType}' more than once — each variant may appear in at most one arm.`,
  "loom.match-non-exhaustive": (p: { missingTags: unknown }) =>
    `This 'match' has no value for ${p.missingTags}. Add an arm for each, or end it with 'else => …'.`,
  "loom.match-non-exhaustive#statement": (p: { missingTags: unknown }) =>
    `This 'match' does nothing for ${p.missingTags}. Add an arm for each, or an 'else => …'.`,
  "loom.match-await-arg-mismatch": (p: {
    where: unknown;
    aggregate: unknown;
    op: unknown;
    length: unknown;
    sig: unknown;
    paramsLength: unknown;
    length2: unknown;
  }) =>
    `\`match await ${p.aggregate}.${p.op}(…)\` passes ${p.length} ` +
    `argument(s), but operation \`${p.op}(${p.sig})\` expects ${p.paramsLength} ` +
    `(${p.length2} required).  The awaited call's ` +
    `arguments build the request payload — a mismatch ships a broken request.  Pass one argument ` +
    `per parameter, in order.`,
  "loom.match-await-arg-type": (p: {
    where: unknown;
    aggregate: unknown;
    op: unknown;
    argFam: unknown;
    value: unknown;
    name: unknown;
    type: unknown;
    paramFam: unknown;
  }) =>
    `\`match await ${p.aggregate}.${p.op}(…)\` passes a ${p.argFam} ` +
    `literal (\`${p.value}\`) for parameter \`${p.name}: ${p.type}\` ` +
    `(a ${p.paramFam} type).  The argument encodes into the request payload — pass a ${p.paramFam} value.`,
  "loom.match-unknown-variant#enum": (p: { value: unknown; enumName: unknown; values: unknown }) =>
    `'${p.value}' is not a value of enum '${p.enumName}'. Its values are ${p.values}.`,
  "loom.match-unknown-variant#enum-null": (p: { enumName: unknown }) =>
    `This 'match' is on a '${p.enumName}' that is never null, so its 'null' arm never runs. Remove it.`,
  "loom.match-unknown-variant#null": () =>
    "A 'null' arm belongs to a 'match' on an enum value that may be absent.",
  "loom.match-unknown-variant#no-type": (p: { value: unknown }) =>
    `'${p.value}' names no type. An arm of this 'match' names a variant of its subject.`,
  "loom.match-unknown-variant#enum-binding": (p: { value: unknown; binding: unknown }) =>
    `An enum value has nothing to bind. Write '${p.value} => …' without '${p.binding}'.`,
  "loom.match-duplicate-variant#enum": (p: { value: unknown }) =>
    `This 'match' has a second arm for '${p.value}', which never runs. Remove it.`,
} satisfies Record<string, MessageEntry>;
