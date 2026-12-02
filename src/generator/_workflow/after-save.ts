// Where a handler body announces the writes of an aggregate it saves at exit.
//
// A create's log line and audit row, and an operation's audit row, follow the
// save that persists the aggregate: a failed save then leaves no line and no
// row behind, and a row's `after` is the saved state.  An aggregate saved
// anywhere else (a block's own save) is announced where its statement runs.
// The statement spines render each statement's announcement in place; this
// holds back the ones an exit save owns and hands them out right after it.

/** The lines of one announcement, at an indent chosen when they are placed. */
export type Announcement = (indent: string) => string[];

export interface AfterSave {
  /** `lines` at `indent` when they run where the statement does; held back for
   *  the exit save of `subject` when the plan places them after the save. */
  place(
    subject: string,
    announce: "before" | "after",
    lines: Announcement,
    indent: string,
  ): string[];
  /** What the exit save of `subject` owes, at `indent`. */
  afterSave(subject: string, indent: string): string[];
}

/** The placement of a body whose exit saves are `saves`. */
export function afterSavePlacement(saves: readonly { readonly name: string }[]): AfterSave {
  const exitSaved = new Set(saves.map((s) => s.name));
  const held = new Map<string, Announcement[]>();
  return {
    afterSave: (subject, indent) => (held.get(subject) ?? []).flatMap((l) => l(indent)),
    place: (subject, announce, lines, indent) => {
      if (announce === "after" && exitSaved.has(subject)) {
        held.set(subject, [...(held.get(subject) ?? []), lines]);
        return [];
      }
      return lines(indent);
    },
  };
}
