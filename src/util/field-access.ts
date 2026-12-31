// What the access word in front of a field says, as questions.  Every reader
// asks here, so a new word is answered in one place.  AST and IR hold the same
// words (`FieldAccess`), so both sides may ask.

/** No client sends the field, on create or update: `protected` changes by an
 *  operation, `stamped` by a `stamp` rule, `token` by the save, and `internal`
 *  is not on the wire at all. */
const NEVER_SENT: ReadonlySet<string> = new Set(["protected", "stamped", "token", "internal"]);

export const isNeverSent = (access: string | undefined): boolean =>
  access !== undefined && NEVER_SENT.has(access);

/** No client changes the field after creation. */
export const isNeverUpdated = (access: string | undefined): boolean =>
  access === "immutable" || isNeverSent(access);

/** No client reads the field, so nothing the compiler writes serves it.  A
 *  handler the author writes may answer its value. */
export const isNeverRead = (access: string | undefined): boolean =>
  access === "internal" || access === "secret";

/** The save writes the field on its own, so a change of it says nothing about
 *  what the caller did: a history leaves it out. */
export const isWrittenBySave = (access: string | undefined): boolean =>
  access === "stamped" || access === "token";

/** A `stamp` rule may set the field.  A `token` is the version a rule counts up
 *  and the client sends back. */
export const takesStamp = (access: string | undefined): boolean =>
  access === "stamped" || access === "internal" || access === "token";
