import { type SetStateAction, useCallback, useRef, useState } from "react";

/** A state whose value a handler can ask for while it runs.  A handler closes
 *  over the values of the render it was made in; `now.current` is the value the
 *  state has at that moment, also after a change of its own that is not rendered
 *  yet and after an `await`. */
export function useCell<T>(
  initial: T,
): [value: T, set: (next: SetStateAction<T>) => void, now: { readonly current: T }] {
  const [value, setValue] = useState(initial);
  const now = useRef(value);
  const set = useCallback((next: SetStateAction<T>): void => {
    now.current = typeof next === "function" ? (next as (own: T) => T)(now.current) : next;
    setValue(now.current);
  }, []);
  return [value, set, now];
}
