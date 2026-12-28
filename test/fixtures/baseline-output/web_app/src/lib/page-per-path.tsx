// Auto-generated.  Do not edit by hand.
import type { ComponentType, LazyExoticComponent } from "react";
import { useParams } from "react-router";

/** `Page`, started anew when a parameter of its path changes: what was typed
 *  for one record is not carried to the next.  A changed query string keeps it. */
export function pagePerPath(Page: LazyExoticComponent<ComponentType>): ComponentType {
  return function PagePerPath() {
    return <Page key={JSON.stringify(useParams())} />;
  };
}
