// `src/platform/use-url-state.ts` — the states of a page its address holds
// (`state persist: url { … }`).  The rules of an entry of the history are the kit's
// (`kit/react/src/platform/url-state.ts`); this is its binding to the router.

export const USE_URL_STATE_PATH = "src/platform/use-url-state.ts";

export const USE_URL_STATE_TS = `// Auto-generated.  Do not edit by hand.
import { useEffect, useLayoutEffect, useState } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router";
import { AddressedStates, type Cells, type Fields } from "./url-state";

/** The states of a page that its address holds.  The address decides: a link opens the page
 *  with the values it names, and Back and Forward bring back the ones of their entry.  Each
 *  change is one entry, whatever the number of states it sets. */
export function useUrlState<F extends Fields>(fields: F): Cells<F> {
  const location = useLocation();
  const arrivedBy = useNavigationType();
  const navigate = useNavigate();
  const [states] = useState(() => new AddressedStates(fields, location));
  const [values, show] = useState(states.now);
  const [parts] = useState(() =>
    Object.keys(fields).map((name) => {
      const set = (next: unknown): void => states.set(name, next, false);
      const typed = (next: unknown): void => states.set(name, next, true);
      const now = {
        get current() {
          return states.now[name];
        },
      };
      return { name, set: Object.assign(set, { typed }), now };
    }),
  );

  // Ahead of the paint: the values of the entry before are not shown on this one.
  useLayoutEffect(() => {
    states.show = show;
    states.navigate = navigate;
    states.arrive(location, arrivedBy);
  }, [states, location, arrivedBy, navigate]);

  useEffect(() => {
    states.open = true;
    // A click on a link leaves the input first.
    const left = (): void => states.endTyping();
    window.addEventListener("focusout", left);
    return () => {
      states.open = false;
      states.stopTyping();
      window.removeEventListener("focusout", left);
    };
  }, [states]);

  return Object.fromEntries(
    parts.map(({ name, set, now }) => [name, [values[name], set, now]]),
  ) as unknown as Cells<F>;
}
`;
