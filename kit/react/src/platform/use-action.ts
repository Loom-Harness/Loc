import { useRef, useState } from "react";

/** A handler of a page action.  `busy` is true while a run awaits its answer,
 *  so the control that starts it can be disabled and marked `aria-busy`. */
export type ActionHandler<Args extends unknown[] = []> = ((...args: Args) => void) & {
  readonly busy?: boolean;
};

/** One run at a time: a start while a run awaits its answer does nothing.  The
 *  ref refuses a second start that comes before React has rendered `busy`. */
export function useAction<Args extends unknown[]>(
  run: (...args: Args) => Promise<void>,
): ((...args: Args) => void) & { readonly busy: boolean } {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const start = (...args: Args): void => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    void run(...args).finally(() => {
      running.current = false;
      setBusy(false);
    });
  };
  return Object.assign(start, { busy });
}
