// Shared naming for the disclosures read scaffold.  `scaffoldDisclosures`
// (context-targeted) emits the criterion, query record and paged handler;
// `scaffoldDisclosuresApi` (api-targeted) emits the route that sends the query
// record, so the two MUST agree on every derived name and the path.

import { upperFirst } from "../../../util/naming.js";
import { collectionPath } from "./_handlers-shared.js";

/** The criterion over the audit store: the entries of one row of `agg` that are
 *  not changes (reads and disclosures). */
export function disclosuresCriterionName(agg: string): string {
  return `DisclosuresOf${upperFirst(agg)}`;
}

/** The paged handler: `List<Agg>Disclosures`. */
export function disclosuresHandlerName(agg: string): string {
  return `List${upperFirst(agg)}Disclosures`;
}

/** The route path: the aggregate collection route plus `/disclosures`; the
 *  row's id rides the query string as `row`. */
export function disclosuresRoutePath(agg: string): string {
  return `${collectionPath(agg)}/disclosures`;
}

/** The query record's one field: the id of the row whose entries are read. */
export const DISCLOSURES_ROW_PARAM = "row";
