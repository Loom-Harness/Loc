// The payload of a stored event whose fields a mask hides from some callers.  The column
// type reads it where no caller is in sight, so there every masked field is redacted, and
// the repository asks again for the caller of its `work`:
//
//   fromDriver: (v) => maskedPayload(v, (copy, currentUser) => { … })     // the column
//   payload: payloadFor(row.payload, stampedBy(work.caller).currentUser)   // the repository
//
// A reader that does not ask is shown what nobody may see hidden.

type Payload = Record<string, unknown>;

const stored = new WeakMap<object, (viewer: unknown) => Payload>();
const viewers = new WeakMap<object, unknown>();

/** `payload` as nobody may read it.  `redact` clears, on a copy, what `viewer` may not. */
export function maskedPayload<User>(
  payload: Readonly<Payload>,
  redact: (copy: Payload, viewer: User | null) => void,
): Payload {
  const shownTo = (viewer: User | null): Payload => {
    const copy = { ...payload };
    redact(copy, viewer);
    stored.set(copy, shownTo as (viewer: unknown) => Payload);
    viewers.set(copy, viewer);
    return copy;
  };
  return shownTo(null);
}

/** The payload a masked column answered, as `viewer` may read it. */
export function payloadFor(payload: unknown, viewer: object | null): unknown {
  const shownTo = typeof payload === "object" && payload !== null ? stored.get(payload) : undefined;
  return shownTo === undefined ? payload : shownTo(viewer);
}

/** Whom `payload` was read for: what records a read asks it whether an empty field was
 *  shown empty or hidden. */
export function viewerOf<User>(payload: unknown): User | null {
  return ((typeof payload === "object" && payload !== null ? viewers.get(payload) : null) ?? null) as User | null;
}
