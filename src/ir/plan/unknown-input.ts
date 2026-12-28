// The refusal of a query key or JSON field a route does not declare (RS-50).
//
// The node runtime answers it (`kit/node/platform/known-input.ts`, which a test
// holds to these codes); a frozen backend drops the key.  Only an HTTP request is
// refused: an event and a stored row may come from another version of the app.

export const UNKNOWN_INPUT = {
  code: "field.unknown",
  /** The text a client shows; the answer's own message also lists what is accepted. */
  text: "{field} is not accepted here",
} as const;

/** The refusal of a field the record has and this route does not write. */
export const READ_ONLY_INPUT = {
  code: "field.read-only",
  text: "{field} cannot be set here",
} as const;
