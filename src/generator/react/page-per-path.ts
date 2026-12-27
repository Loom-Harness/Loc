// `src/lib/page-per-path.tsx` — one page instance per path.
//
// The router keeps a page mounted when only a parameter of its path changes, so
// `/invoices/<a>` would inherit what was typed on `/invoices/<b>`: an open
// dialog, a form, the page's `state`, each written to the record the path names
// now.  A page whose path takes a parameter is keyed by its parameters instead.

export const PAGE_PER_PATH_PATH = "src/lib/page-per-path.tsx";

export const PAGE_PER_PATH_TSX = `// Auto-generated.  Do not edit by hand.
import type { ComponentType, LazyExoticComponent } from "react";
import { useParams } from "react-router";

/** \`Page\`, started anew when a parameter of its path changes: what was typed
 *  for one record is not carried to the next.  A changed query string keeps it. */
export function pagePerPath(Page: LazyExoticComponent<ComponentType>): ComponentType {
  return function PagePerPath() {
    return <Page key={JSON.stringify(useParams())} />;
  };
}
`;
