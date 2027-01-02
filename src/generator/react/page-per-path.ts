// `src/lib/page-per-path.tsx` — one page instance per path.
//
// The router keeps a page mounted when only a parameter of its path changes, so
// `/invoices/<a>` would inherit what was typed on `/invoices/<b>`: an open
// dialog, a form, the page's `state`, each written to the record the path names
// now.  Every page is keyed by the parameters of its path instead.  The same
// instance is the user's visit: a page's own `navigate` ends with it.
//
// The browser tab says which page it is: a page's own `title:`, else the page's
// main heading, which on a record's page is the record's name.
//
// The file also holds the one rule for a computed target (`appPath`): a route
// parameter, url state or a stored text names a place inside the app or nothing.

export const PAGE_PER_PATH_PATH = "src/lib/page-per-path.tsx";

export const PAGE_PER_PATH_TSX = `// Auto-generated.  Do not edit by hand.
import {
  type ComponentType,
  createContext,
  type LazyExoticComponent,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import {
  Link,
  type LinkProps,
  type NavigateOptions,
  type To,
  useNavigate as useRouterNavigate,
  useParams,
} from "react-router";

/** One stay of the user on a page: over once they are on another path. */
interface Visit {
  over: boolean;
  /** The page gives its tab a title of its own. */
  titled: boolean;
}

/** Outside a page (a frame), no visit ends. */
const VisitContext = createContext<Visit>({ over: false, titled: false });

/** The title of the app itself, as \`index.html\` has it. */
let appTitle: string | undefined;

/** What \`children\` show is one stay: a page, or the app's word for an address that
 *  has none. */
export function OneVisit({ children }: { children: ReactNode }) {
  const [visit] = useState<Visit>(() => ({ over: false, titled: false }));
  useEffect(() => {
    visit.over = false;
    return () => {
      visit.over = true;
    };
  }, [visit]);
  useLayoutEffect(() => {
    appTitle ??= document.title;
    const read = () => {
      if (visit.titled) return;
      const main = document.querySelector("main h1") ?? document.querySelector("main h2");
      const heading = main?.textContent?.trim();
      const title = heading || appTitle || "";
      if (document.title !== title) document.title = title;
    };
    read();
    // The heading of a record's page comes with the record.
    const seen = new MutationObserver(read);
    seen.observe(document.querySelector("main") ?? document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => seen.disconnect();
  }, [visit]);
  return <VisitContext.Provider value={visit}>{children}</VisitContext.Provider>;
}

/** \`Page\`, started anew when a parameter of its path changes: what was typed
 *  for one record is not carried to the next.  A changed query string keeps it. */
export function pagePerPath(
  Page: ComponentType | LazyExoticComponent<ComponentType>,
): ComponentType {
  return function PagePerPath() {
    return (
      <OneVisit key={JSON.stringify(useParams())}>
        <Page />
      </OneVisit>
    );
  };
}

/** Gives the tab the page's own title. */
export function usePageTitle(title: string): void {
  const visit = useContext(VisitContext);
  useEffect(() => {
    visit.titled = true;
    document.title = title;
  }, [visit, title]);
}

/** \`to\` when it is an address inside the app, else \`undefined\`: a computed text may
 *  name another site (\`https:\`, \`//host\`) or a script.  It is read as the browser
 *  reads it, which drops tabs and line breaks and, before the query, takes
 *  \`\\\\\` for \`/\`. */
function appPath(to: unknown): string | undefined {
  if (typeof to !== "string") return undefined;
  const text = to
    .trim()
    .replace(/[\\t\\r\\n]/g, "")
    .replace(/^[^?#]*/, (path) => path.replaceAll("\\\\", "/"));
  const { origin, href } = window.location;
  if (!URL.canParse(text, href)) return undefined;
  const url = new URL(text, href);
  if (url.origin !== origin || url.pathname.startsWith("//")) return undefined;
  return text.startsWith("/") || text.includes("://") ? url.pathname + url.search + url.hash : text;
}

/** A link to a computed address: one outside the app is no link, only its text. */
export function AppLink({ to, children, ...rest }: Omit<LinkProps, "to"> & { to: unknown }) {
  const inside = appPath(to);
  return inside === undefined ? (
    <span data-testid={(rest as { "data-testid"?: string })["data-testid"]}>{children}</span>
  ) : (
    <Link to={inside} {...rest}>
      {children}
    </Link>
  );
}

/** The router's \`navigate\` for as long as the page is open.  A slow write that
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
`;
