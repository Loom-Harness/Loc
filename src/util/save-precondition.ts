// The two names a save-time precondition (`precondition onUpdate <expr>
// [else <Error>]`) gives meaning to, shared by the typing layer (which binds
// `persisted`), lowering (which resolves it) and the IR checks.  Lives in
// `src/util/` so `src/language/` and `src/ir/` read one spelling.

/** Inside a save-time precondition, `persisted` is the row as stored at save
 *  time; `persisted.<field>` reads its column.  Anywhere else it is an
 *  ordinary (unresolved) name. */
export const PERSISTED_NAME = "persisted";

/** The error a save-time precondition answers when it names none: the stdlib
 *  `ConcurrencyConflict` (409 by default, overridable with `httpStatus`). */
export const SAVE_PRECONDITION_DEFAULT_ERROR = "ConcurrencyConflict";
