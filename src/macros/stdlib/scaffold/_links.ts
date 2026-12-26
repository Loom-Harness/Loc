// The links a scaffolded page writes to other pages of its ui.
//
// On the reference pair a link names the page (`to: Orders.List()`), so
// renaming or removing the page fails the check of the link and not the user's
// click.  On any other host it keeps the page's path.

import { AstUtils } from "langium";
import { headerCalls } from "../../../language/decl-header.js";
import { type Area, isArea, isPage, type Page } from "../../../language/generated/ast.js";
import { pageRoute } from "../../../language/page-link.js";
import { uiReadsThroughApis } from "../../../language/ui-hosts.js";
import type { Expression, Ui } from "../../api/index.js";
import { callChain, callExpr, memberAccess, nameRefExpr } from "../../api/index.js";

/** The `to:` of an `Anchor` or a `Button`. */
type LinkTarget = { name: "to"; value: Expression };

export interface SiteLinks {
  /** The page at the dotted `path`, which the same scaffold writes; `route` is
   *  its path, `args` its parameters. */
  to(path: readonly string[], route: Expression, args?: Expression[]): LinkTarget;
  /** The landing page, or nothing where a typed link finds none. */
  home(route: Expression): LinkTarget | undefined;
  /** The index of the workflows, or nothing where a typed link finds none. */
  workflows(route: Expression): LinkTarget | undefined;
}

export function siteLinks(ui: Ui): SiteLinks {
  const typed = uiReadsThroughApis(ui);
  const to: SiteLinks["to"] = (path, route, args = []) => ({
    name: "to",
    value: typed ? pageLink(path, args) : route,
  });
  return {
    to,
    home(route) {
      const path = typed ? landingPage(ui) : ["Home"];
      return path && to(path, route);
    },
    workflows(route) {
      return typed && !hasWorkflowsIndex(ui) ? undefined : to([WORKFLOWS_INDEX], route);
    },
  };
}

const WORKFLOWS_INDEX = "WorkflowsIndex";

/** Whether the ui has the index of its workflows: written in the ui, or by
 *  `home` or `scaffold`.  `pages(of:)` alone writes the form pages without it. */
function hasWorkflowsIndex(ui: Ui): boolean {
  return ui.members.some((m) => isPage(m) && m.name === WORKFLOWS_INDEX) || writesSingletons(ui);
}

/** Whether a header macro writes the ui's landing page and workflows index. */
function writesSingletons(ui: Ui): boolean {
  return headerCalls(ui.header).some((c) => c.name === "home" || c.name === "scaffold");
}

/** Where a click on "Home" leads: the author's page at `/`, else the one `home`
 *  or `scaffold` writes. */
function landingPage(ui: Ui): readonly string[] | undefined {
  const root = AstUtils.streamAllContents(ui)
    .filter(isPage)
    .find((p) => pageRoute(p) === "/");
  if (root) return pathOf(root);
  return writesSingletons(ui) ? ["Home"] : undefined;
}

function pathOf(page: Page): string[] {
  const out = [page.name];
  for (let at = page.$container as Area | Ui; isArea(at); at = at.$container as Area | Ui)
    out.unshift(at.name);
  return out;
}

/** `Home()`, `Orders.Detail(id)`: a typed link to the page at `path`. */
export function pageLink(path: readonly string[], args: Expression[] = []): Expression {
  const [head, ...rest] = path as [string, ...string[]];
  if (rest.length === 0) return callChain(head, args);
  const last = rest.pop()!;
  const area = rest.reduce<Expression>((e, seg) => memberAccess(e, seg), nameRefExpr(head));
  return memberAccess(area, last, { call: true, args });
}

/** One breadcrumb: a link, or its text where there is no page to open. */
export function crumb(label: Expression, to: LinkTarget | undefined): { value: Expression } {
  return { value: callExpr(to ? "Anchor" : "Text", [{ value: label }, ...(to ? [to] : [])]) };
}
