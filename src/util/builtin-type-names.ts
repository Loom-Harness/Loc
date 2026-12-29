// The names Loom ships as built-in types and declarations.  The language
// itself reserves them: an authored declaration with one of these names fails
// with `loom.parse-error#built-in-name`, so no author can shadow a built-in and
// no feature mints its own reserved-name check.  The toolchain's built-in
// libraries (`src/language/builtin-libraries.ts`) declare them; they live
// outside every user model, so the refusal never sees them.
//
// This is the ONE list.  `test/language/builtin-type-names-census.test.ts`
// pins the `PrimitiveType` keyword alternation in `ddd.langium` and the
// built-in libraries' declarations against it, so a new built-in
// name lands here or the census fails.
//
// Not this list: the target-language identifiers generated code binds (the
// per-target reserved-name table), and `Done` / `Rejected` / `Exhausted`,
// which are soft keywords meaningful only as the arms of a `match` on a
// `send` — an author may still declare a type with those names.
//
// Pure data, zero dependencies beyond the name constants.

import { QUEUE_STATS_TYPE } from "./queue-stats.js";

/** Built-in names that stand in a type position (`f: File`,
 *  `int or ParseError`).  The ones the grammar spells as keywords of
 *  `PrimitiveType` are `BUILTIN_TYPE_KEYWORDS`. */
export const BUILTIN_TYPE_NAMES = ["File", "AuditEntry", "bytes", "ParseError"] as const;

/** The built-in type names that are keywords of the `PrimitiveType` rule. */
export const BUILTIN_TYPE_KEYWORDS = ["File", "AuditEntry", "bytes"] as const;

/** The parse service's enums and the service itself — declarations a context
 *  that parses text sees. */
export const PARSE_DECLARATION_NAMES = ["ParseTarget", "ParseFailure", "TextParser"] as const;

/** The grantee-kind enum every `<X>Share` aggregate's `granteeKind` field is
 *  typed by — seen by a context holding an aggregate `has sharing`. */
export const SHARE_GRANTEE_KIND = "ShareGranteeKind";

/** The capability of an aggregate whose rows can be shared; `has sharing`
 *  writes it on its host. */
export const SHAREABLE_CAPABILITY = "shareable";

/** The share aggregate's name for the shareable aggregate `x`. */
export const shareAggregateName = (x: string): string => `${x}Share`;

/** `ShareGranteeKind`'s values, each the share's field that names the grantee: a
 *  partner tenant (`partner`) or one person (`user`). */
export const SHARE_GRANTEE_KINDS = ["Partner", "User"] as const;

/** The sharing library's declarations. */
export const SHARING_DECLARATION_NAMES = [SHARE_GRANTEE_KIND] as const;

/** The money library: the ISO 4217 `Currency` enum and the `Money` value
 *  object (`amount: money`, `currency: Currency`) — seen by a context that
 *  names either. */
export const MONEY = "Money";
export const CURRENCY = "Currency";
export const MONEY_DECLARATION_NAMES = [MONEY, CURRENCY] as const;

/** The record a permission query answers, `{ allowed: bool }` — seen by a
 *  context that names it. */
export const CAN_RESULT = "CanResult";
export const PERMISSION_QUERY_DECLARATION_NAMES = [CAN_RESULT] as const;

/** The record a queue's `stats()` answers (`src/util/queue-stats.ts`) — seen by a
 *  context that calls it. */
export const QUEUE_STATS_DECLARATION_NAMES = [QUEUE_STATS_TYPE] as const;

/** A value object or enum the money library lowers into every context that
 *  names it.  Each copy is the same declaration, so no one context owns it and
 *  two contexts on one deployable do not collide over it. */
export function isBuiltinShared(name: string): boolean {
  return (MONEY_DECLARATION_NAMES as readonly string[]).includes(name);
}

/** The dead-letter built-in aggregate, its plural (free for an author to declare),
 *  its repository (a name no source spells) and its read record — seen by a context that publishes on a durable channel
 *  (`src/util/builtin-aggregates.ts`). */
export const DEAD_LETTER = "DeadLetter";
export const DEAD_LETTERS = "DeadLetters";
export const DEAD_LETTER_REPOSITORY = "DeadLetterRepository";
export const DEAD_LETTER_RESPONSE = "DeadLetterResponse";

/** The audit store: the built-in aggregate every audit line is a row of, its
 *  ambient repository, its read record and the enum typing its `kind`.  The
 *  aggregate's name is also the keyword of the history entry's record type
 *  (`BUILTIN_TYPE_KEYWORDS`). */
export const AUDIT_ENTRY_AGGREGATE = "AuditEntry";
export const AUDIT_ENTRIES = "AuditEntries";
export const AUDIT_ENTRY_REPOSITORY = "AuditEntryRepository";
export const AUDIT_ENTRY_RESPONSE = "AuditEntryResponse";
export const AUDIT_KIND = "AuditKind";
/** `AuditKind`'s values: a change to a row, a read of one, a disclosure of one,
 *  and an entry into another tenant (`with currentTenant`). */
export const AUDIT_KINDS = ["change", "read", "disclosure", "override"] as const;

/** The access record: the built-in aggregate a switch of the operating tenant into
 *  a foreign tenant writes, its ambient repository and its read record. */
export const ACCESS_RECORD = "AccessRecord";
export const ACCESS_RECORDS = "AccessRecords";
export const ACCESS_RECORD_REPOSITORY = "AccessRecordRepository";
export const ACCESS_RECORD_RESPONSE = "AccessRecordResponse";

/** The built-in aggregates' declarations: each aggregate, its repository, its
 *  response record and the enums its fields name. */
export const BUILTIN_AGGREGATE_DECLARATION_NAMES = [
  DEAD_LETTER,
  DEAD_LETTER_REPOSITORY,
  DEAD_LETTER_RESPONSE,
  AUDIT_ENTRY_AGGREGATE,
  AUDIT_ENTRY_REPOSITORY,
  AUDIT_ENTRY_RESPONSE,
  AUDIT_KIND,
  ACCESS_RECORD,
  ACCESS_RECORD_REPOSITORY,
  ACCESS_RECORD_RESPONSE,
] as const;

/** Built-in declarations that are not types in position. */
const BUILTIN_DECLARATION_NAMES = [
  ...PARSE_DECLARATION_NAMES,
  ...SHARING_DECLARATION_NAMES,
  ...MONEY_DECLARATION_NAMES,
  ...PERMISSION_QUERY_DECLARATION_NAMES,
  ...QUEUE_STATS_DECLARATION_NAMES,
  ...BUILTIN_AGGREGATE_DECLARATION_NAMES,
] as const;

/** Every name only the toolchain may declare. */
export const RESERVED_BUILTIN_NAMES: ReadonlySet<string> = new Set<string>([
  ...BUILTIN_TYPE_NAMES,
  ...BUILTIN_DECLARATION_NAMES,
]);
