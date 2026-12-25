// Cells that validate clean and do not compile, each group owned by an issue.
//
// The list only shrinks.  A fix deletes its group in the same change: a cell
// that no longer fails the way its group says fails the gate.  A new failure is
// fixed, or refused with a `loom.*` diagnostic, not added here.  A cell can be
// in two groups when two defects meet in it.

import type { KnownFailure } from "./register.js";

export const KNOWN_FAILURES: readonly KnownFailure[] = [
  // ── Node: a type name the modules it lands in already hold ──────────────
  {
    issue: "#8065",
    what: "an author's type named like one the workflows module also holds",
    error: /^(?:host\/app|host\/boot|host\/workflows)\.ts:\d+ TS\d+ /,
    cells: ["landing/event.NoopDomainEventDispatcher"],
  },
];
