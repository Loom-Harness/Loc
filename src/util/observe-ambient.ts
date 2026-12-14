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

/** `currentUser.copy`: the copy of the caller, as json. */
export const PRINCIPAL_COPY_MEMBER = "copy";

/** The prelude capability that audits every row change of its host through
 *  `observe` (`src/macros/prelude.ts`). */
export const CHANGE_AUDITED_CAPABILITY = "changeAudited";
