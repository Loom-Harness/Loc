// The registry behind `name-slot-census.test.ts`: one row per unlinked
// grammar slot (`<AstType>.<property>`), in the partition files under
// `name-slot-census.rows/`, plus the argument rows for macros and capabilities.
//
// A row is exactly one of:
//
//   { declares }  the slot introduces a declaration's name; nothing to resolve.
//   { binds }     a local binder or alias that introduces a name for its scope.
//   { free }      an opaque literal (title, URL, SQL, label) — not a reference.
//   { resolves }  EVERY site of the slot refuses an unknown name with `code`.
//                 `fixture.source` must produce exactly `{code}` among its
//                 errors, and the diagnostic's range must cover `fixture.at`
//                 (the slot's text in the fixture).  `wrongKind` is the same
//                 for a name that exists but is the wrong kind of declaration.
//   { gap }       a slot where some site accepts an unknown name silently.  The
//                 fixture must still parse clean; the issue must be open (a
//                 fence file in test/_helpers/live-fences/); the deferral
//                 expires.  The day the fix lands the row fails and is promoted.

/** A `.ddd` source and the text of the slot under test inside it. */
export interface Fixture {
  source: string;
  at: string;
  /** Load the source as a project entry file (imports resolve against the
   *  file system) instead of validating it in memory. */
  project?: boolean;
}

export const fx = (source: string, at: string): Fixture => ({ source, at });

/** A fixture that needs the file-system project loader. */
export const projectFx = (source: string, at: string): Fixture => ({ source, at, project: true });

export type SlotRow =
  | { declares: string }
  | { binds: string }
  | { free: string }
  | { resolves: string; fixture: Fixture; wrongKind?: Fixture }
  | {
      gap: `#${number}`;
      fixture: Fixture;
      deferred: string;
      reviewUntil: string;
      blockedBy?: `#${number}`;
    };

export type ArgRow =
  | { resolves: string; fixture: Fixture }
  | {
      gap: `#${number}`;
      fixture: Fixture;
      deferred: string;
      reviewUntil: string;
      blockedBy?: `#${number}`;
    };
