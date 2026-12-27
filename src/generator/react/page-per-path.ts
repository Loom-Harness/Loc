// `src/lib/page-per-path.tsx` — one page instance per path.
//
// The router keeps a page mounted when only a parameter of its path changes, so
// `/invoices/<a>` would inherit what was typed on `/invoices/<b>`: an open
// dialog, a form, the page's `state`, each written to the record the path names
// now.  Every page is keyed by the parameters of its path instead.  The same
// instance is the user's visit: a page's own `navigate` ends with it.

export const PAGE_PER_PATH_PATH = "src/lib/page-per-path.tsx";

export const PAGE_PER_PATH_TSX = `// Auto-generated.  Do not edit by hand.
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

/** \`Page\`, started anew when a parameter of its path changes: what was typed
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

/** The router's \`navigate\` for as long as the page is open.  A slow write that
 *  goes on to another page does not pull the user off the one they have moved to. */
export function useNavigate(): (to: To, options?: NavigateOptions) => void {
  const navigate = useRouterNavigate();
  const visit = useContext(VisitContext);
  return (to, options) => {
    if (!visit.over) void navigate(to, options);
  };
}
`;
