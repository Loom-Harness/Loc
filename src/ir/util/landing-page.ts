import type { PageIR } from "../types/loom-ir.js";
import { classifyPage } from "./page-kind.js";

const NO_NAMES = { aggregateNames: [], workflowNames: [] };

/** The page a reader lands on, whose static title and metadata go into the app's
 *  `index.html`: the one mounted at `/` (a generated `Home` yields that route to a page
 *  of the author's), else the first page. */
export function landingPage(pages: readonly PageIR[]): PageIR | undefined {
  const roots = pages.filter((p) => p.route === "/");
  return roots.find((p) => classifyPage(p, NO_NAMES).kind !== "home") ?? roots[0] ?? pages[0];
}
