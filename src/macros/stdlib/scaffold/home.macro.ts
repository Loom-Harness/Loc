import { isFrameClause } from "../../../language/generated/ast.js";
import type { Ui } from "../../api/index.js";
import { defineMacro } from "../../api/index.js";
import { dropMenuMeta } from "./_frame.js";
import { homePages } from "./_home.js";

/** `ui Web has pages(of: [SalesApi]), home`: the landing page at `/`, with a
 *  launcher card per list page of the ui and a row of totals per aggregate
 *  whose context has a dashboard.  A ui with a run page for a workflow also
 *  gets the workflows index.
 *
 *  Home is read off the pages the ui HAS, not off the `pages(of:)` call beside
 *  it, so unfolding `pages` or writing a list page by hand leaves Home as it
 *  was.  That is why it is a `late` macro: the other items have written their
 *  pages by then.  A ui that routes its own page at `/` keeps that page. */
export default defineMacro({
  name: "home",
  target: "ui",
  apiVersion: 1,
  late: true,
  description:
    "Builds the Home page at `/`, linking the ui's list pages, and the workflows " +
    "index when the ui has a page that starts a workflow.",
  params: {},
  expand({ target, facts }) {
    const ui = target as Ui;
    const pages = homePages(ui, ui.members, facts);
    // A ui with a frame shows the frame's links, not the generated sidebar's.
    if (ui.members.some(isFrameClause)) dropMenuMeta(pages);
    return pages;
  },
});
