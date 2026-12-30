// Auto-generated.
// The errors whose text this app wrote itself and that quote no value.  Only the text of
// such an error may be shown where the reader may not see every value.
const stated = new WeakSet<object>();

/** `error`, whose text is the app's own. */
export function state<E extends Error>(error: E): E {
  stated.add(error);
  return error;
}

export const isStated = (error: object): boolean => stated.has(error);
