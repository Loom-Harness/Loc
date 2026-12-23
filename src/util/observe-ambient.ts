// The names an `observe` body reads besides `this` and `persisted`, shared by
// the typing layer (which binds them), lowering (which resolves them) and the
// IR checks.  Lives in `src/util/` so `src/language/` and `src/ir/` read one
// spelling.
//
//   - `command` is the invocation the observed write runs in: `command.name`
//     names the entry invoked (`commandName`, `src/ir/plan/entry-surface.ts`),
//     `command.id` is one uuid per invocation, shared by every row it writes,
//     and `command.isPublic` is true for every entry that has a caller and
//     false for a write no entry makes (a first-boot seed).
//   - `currentUser.copy` is the copy of the caller (`principalCopy`,
//     `src/ir/plan/principal-copy.ts`) as one json value, or null when no
//     principal is bound.
//
// Both are bound in an `observe` body only; anywhere else `command` is an
// ordinary name and `copy` is not a claim.

/** The invocation an observer runs in. */
export const COMMAND_NAME = "command";

/** The members of `command`, with their scalar types. */
export const COMMAND_MEMBERS = {
  name: "string",
  id: "string",
  isPublic: "bool",
} as const;

export type CommandMember = keyof typeof COMMAND_MEMBERS;

export function isCommandMember(name: string): name is CommandMember {
  return Object.hasOwn(COMMAND_MEMBERS, name);
}

/** What a read observer's body reads in place of `this`: one served row.
 *  `observe onRead` runs once per row an answer serves; `observe onDisclose`
 *  once per row and data subject, over the tagged fields served in clear.
 *
 *   - `served.shape` names the aggregate, projection or workflow;
 *   - `served.id` is the row's id (a projection's or an instance's key);
 *   - `served.fields` is the json list of field names: every field served, or
 *     in `onDisclose` the disclosed ones;
 *   - `served.subjectType` / `served.subjectId` name whose data was disclosed
 *     (`src/ir/plan/disclosures.ts`), in an `onDisclose` body only. */
export const SERVED_NAME = "served";

export const SERVED_MEMBERS = {
  shape: "string",
  id: "string",
  fields: "json",
  subjectType: "string",
  subjectId: "string",
} as const;

export type ServedMember = keyof typeof SERVED_MEMBERS;

export function isServedMember(name: string): name is ServedMember {
  return Object.hasOwn(SERVED_MEMBERS, name);
}

/** The members that name the data subject: bound in `onDisclose` only. */
export const SERVED_SUBJECT_MEMBERS: ReadonlySet<string> = new Set<ServedMember>([
  "subjectType",
  "subjectId",
]);

/** The read join points, as written. */
export const READ_OBSERVE_EVENTS = ["onRead", "onDisclose"] as const;

/** Does an `observe` member listing `events` run at a response?  The one
 *  question that tells a read observer from a write observer in the AST. */
export function observesReads(events: readonly string[]): boolean {
  return events.some((e) => (READ_OBSERVE_EVENTS as readonly string[]).includes(e));
}

/** `currentUser.copy`: the copy of the caller, as json. */
export const PRINCIPAL_COPY_MEMBER = "copy";
