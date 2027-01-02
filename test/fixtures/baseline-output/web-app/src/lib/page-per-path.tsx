// Auto-generated.  Do not edit by hand.
import {
  type ComponentType,
  createContext,
  type LazyExoticComponent,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import {
  type NavigateOptions,
  type To,
  useNavigate as useRouterNavigate,
  useParams,
} from "react-router";

/** One stay of the user on a page: over once they are on another path. */
interface Visit {
  over: boolean;
}

/** Outside a page (a frame), no visit ends. */
const VisitContext = createContext<Visit>({ over: false });

function OneVisit({ children }: { children: ReactNode }) {
  const [visit] = useState<Visit>(() => ({ over: false }));
  useEffect(() => {
    visit.over = false;
    return () => {
      visit.over = true;
    };
  }, [visit]);
  return <VisitContext.Provider value={visit}>{children}</VisitContext.Provider>;
}

/** `Page`, started anew when a parameter of its path changes: what was typed
 *  for one record is not carried to the next.  A changed query string keeps it. */
export function pagePerPath(Page: LazyExoticComponent<ComponentType>): ComponentType {
  return function PagePerPath() {
    return (
      <OneVisit key={JSON.stringify(useParams())}>
        <Page />
      </OneVisit>
    );
  };
}

/** `to` when it is an address inside the app, else `undefined`: a computed text may
 *  name another site (`https:`, `//host`) or a script.  It is read as the browser
 *  reads it, which drops tabs and line breaks and, before the query, takes
 *  `\\` for `/`. */
function appPath(to: unknown): string | undefined {
  if (typeof to !== "string") return undefined;
  const text = to
    .trim()
    .replace(/[\t\r\n]/g, "")
    .replace(/^[^?#]*/, (path) => path.replaceAll("\\", "/"));
  const { origin, href } = window.location;
  if (!URL.canParse(text, href)) return undefined;
  const url = new URL(text, href);
  if (url.origin !== origin || url.pathname.startsWith("//")) return undefined;
  return text.startsWith("/") || text.includes("://") ? url.pathname + url.search + url.hash : text;
}

/** The router's `navigate` for as long as the page is open.  A slow write that
 *  goes on to another page does not pull the user off the one they have moved to.
 *  An address outside the app is not followed. */
export function useNavigate(): (to: To, options?: NavigateOptions) => void {
  const navigate = useRouterNavigate();
  const visit = useContext(VisitContext);
  return (to, options) => {
    const inside = typeof to === "string" ? appPath(to) : to;
    if (!visit.over && inside !== undefined) void navigate(inside, options);
  };
}
