// Built-in names planned after version 1, reserved now.
//
// A user declaration that shares a built-in's name is refused (the component,
// capability and type rules below).  The names here belong to built-ins that
// ship after version 1, so a version-1 model cannot take one and break when
// the built-in arrives: each set extends the rule that already refuses the
// shipped names, under the same code.  When a planned built-in ships, its name
// moves from here to the shipped set.
//
//   - UI primitives and stdlib components → `loom.component-shadows-stdlib`
//   - stdlib macros and capabilities      → `loom.capability-shadowed-by-macro`
//   - built-in types                      → `loom.reserved-type-name`

/** Page primitives and stdlib components planned after version 1. */
export const PLANNED_UI_PRIMITIVES: ReadonlySet<string> = new Set([
  "DropZone",
  "Draggable",
  "DateField",
  "DateRangeField",
  "Tooltip",
  "Popover",
  "DropdownMenu",
  "Progress",
  "Markdown",
  "Board",
  "Lane",
  "StateTrack",
  "Step",
  "Steps",
  "FilterBar",
  "DetailView",
  "MasterDetail",
  "RelatedSection",
  "ConfirmAction",
  "EmptyState",
  "StatRow",
  "TreeView",
  "Calendar",
  "CodeEditor",
  "SplitPane",
  "Frame",
]);

/** Stdlib macros and capabilities planned after version 1. */
export const PLANNED_MACRO_NAMES: ReadonlySet<string> = new Set([
  "kanban",
  "filterBar",
  "relatedList",
  "reservedBy",
  "dueBy",
  "tree",
  "retained",
  "changeFeed",
  "replica",
  "mapsFrom",
  "given",
  "diffable",
  "resultOf",
  "arenaOf",
  "walkable",
  "structural",
  "check",
  "checks",
  "diagnostic",
  "arbitrary",
  "forAll",
  "cases",
  "perTarget",
  "Subscriptions",
  "Invoicing",
  "Booking",
]);

/** Built-in types planned after version 1. */
export const PLANNED_TYPE_NAMES: ReadonlySet<string> = new Set([
  "map",
  "text",
  "markdown",
  "geo",
  "Recurrence",
]);
