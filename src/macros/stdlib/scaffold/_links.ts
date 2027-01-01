// The links a scaffolded page writes to other pages of its ui.
//
// A link names the page (`to: Orders.List()`), so renaming or removing the page
// fails the check of the link and not the user's click.

import type { AstNode } from "langium";
import { headerCalls } from "../../../language/decl-header.js";
import { type Area, isArea, isPage, type Page } from "../../../language/generated/ast.js";
import { pageRoute } from "../../../language/page-link.js";
import { plural } from "../../../util/naming.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import type { Expression, Ui } from "../../api/index.js";
import { callChain, callExpr, memberAccess, nameRefExpr } from "../../api/index.js";

/** The `to:` of an `Anchor` or a `Button`. */
type LinkTarget = { name: "to"; value: Expression };

export interface SiteLinks {
  /** The page at the dotted `path`, which the same macros write, with `args` its
   *  parameters. */
  to(path: readonly string[], args?: Expression[]): LinkTarget;
  /** The landing page, or nothing where there is none. */
  home(): LinkTarget | undefined;
  /** The index of the workflows, or nothing where there is none. */
  workflows(): LinkTarget | undefined;
}

export function siteLinks(ui: Ui): SiteLinks {
  const to: SiteLinks["to"] = (path, args = []) => ({ name: "to", value: pageLink(path, args) });
  return {
    to,
    home() {
      const path = landingPage(ui);
      return path && to(path);
    },
    workflows() {
      const own = pagesIn(ui.members).find((p) => p.name === "WorkflowsIndex");
      return own || writesHome(ui) ? to(own ? pathOf(own) : ["WorkflowsIndex"]) : undefined;
    },
  };
}

/** Where a click on "Home" leads: the author's page at `/`, else the one `home`
 *  writes. */
function landingPage(ui: Ui): readonly string[] | undefined {
  const root = pagesIn(ui.members).find((p) => pageRoute(p) === "/");
  if (root) return pathOf(root);
  return writesHome(ui) ? ["Home"] : undefined;
}

/** The page that lists the aggregate `name`, which a page leaves for once its record is
 *  gone: `Orders.List`, else the author's page at `/orders`. */
export function listPageOf(ui: Ui, name: string): readonly string[] | undefined {
  const pages = pagesIn(ui.members);
  const own = `${plural(name)}.List`;
  const page =
    pages.find((p) => pathOf(p).join(".") === own) ??
    pages.find((p) => pageRoute(p) === `/${routeSegmentFor(name)}`);
  return page && pathOf(page);
}

/** `has home` writes the landing page and the index of the workflows. */
const writesHome = (ui: Ui): boolean => headerCalls(ui.header).some((c) => c.name === "home");

/** The pages among `members`, those of their areas included. */
function pagesIn(members: readonly AstNode[]): Page[] {
  return members.flatMap((m) => (isPage(m) ? [m] : isArea(m) ? pagesIn(m.members) : []));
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
