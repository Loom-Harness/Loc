// The event-stream read — `let e = Accounts.events(id)` — and the built-in
// union its elements belong to.
//
// An event-sourced aggregate (`persistedAs: eventLog`) keeps its stored events
// as its truth.  `<Repo>.events(id)` reads one page of one row's stream, oldest
// first.  Each element is one arm of the aggregate's built-in `<Aggregate>Event`
// union, whose arms are the events the aggregate's appliers fold.  On the wire
// an element is flat, like every discriminated union (`type` names the event,
// the event's fields sit beside it), plus the two facts the log row keeps about
// the event: when it was stored (`occurredAt`) and its place in the stream
// (`version`, 1 for the first event of a row).
//
// Pure data and naming, no dependencies: the macro layer (which splices the
// union), typing, the IR and the emitters all read these names from here.

/** The repository verb that reads a row's event stream. */
export const EVENT_STREAM_VERB = "events";

/** The built-in union an event-sourced aggregate's stream reads as. */
export function eventStreamUnionName(aggregate: string): string {
  return `${aggregate}Event`;
}

/** The members every stream element carries beside its event's own fields, in
 *  wire order.  An event folded by an event-sourced aggregate cannot declare a
 *  field of either name (`loom.event-stream-field-reserved`). */
export const EVENT_STREAM_META_FIELDS: readonly {
  readonly name: string;
  readonly type: "datetime" | "int";
  readonly doc: string;
}[] = [
  { name: "occurredAt", type: "datetime", doc: "when the event was stored" },
  { name: "version", type: "int", doc: "the event's place in the row's stream, from 1" },
];

/** The names `EVENT_STREAM_META_FIELDS` reserves on a folded event. */
export const EVENT_STREAM_META_NAMES: ReadonlySet<string> = new Set(
  EVENT_STREAM_META_FIELDS.map((f) => f.name),
);
