// A page has a body and a route, which starts with `/`, writes a parameter as
// `:id`, and has exactly the page's parameters.  The browser router matches the text as it
// stands, so `"/orders/{id}"` is a page nobody reaches and a parameter without
// a placeholder is never set.

import { AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isBodyProp, isPage, isUi, type Model, type Page } from "../generated/ast.js";
import { pageRoute, routePlaceholders } from "../page-link.js";
import { uiReadsThroughApis } from "../ui-hosts.js";
import { modelContents } from "./model-contents.js";

const SEGMENT = /^(?::[A-Za-z_]\w*|[^:{}?#*\s]*)$/;

/** The route as the page has to write it, where the slip is only in the spelling. */
function respelled(route: string): string {
  const colons = route.replace(/\{(\w+)\}/g, ":$1");
  return colons.startsWith("/") ? colons : `/${colons}`;
}

const quoted = (names: readonly string[]): string => names.map((n) => `'${n}'`).join(", ");

function checkPage(page: Page, accept: ValidationAcceptor): void {
  if (!page.props.some(isBodyProp))
    accept("error", diagMessage("loom.page-missing-body", { page: page.name }), {
      node: page,
      property: "name",
      code: "loom.page-missing-body",
    });
  const route = pageRoute(page);
  if (route === undefined) {
    accept(
      "error",
      diagMessage("loom.page-missing-route", {
        page: page.name,
        params: page.params.map((p) => `/:${p.name}`).join(""),
      }),
      {
        node: page,
        property: "name",
        code: "loom.page-missing-route",
      },
    );
    return;
  }
  const at = { node: page.props.find((p) => p.$type === "RouteProp")! };
  const params = page.params.map((p) => p.name);
  if (!route.startsWith("/") || !route.split("/").every((s) => SEGMENT.test(s))) {
    const wanted = respelled(route);
    const valid = wanted !== route && wanted.split("/").every((s) => SEGMENT.test(s));
    accept(
      "error",
      diagMessage("loom.page-route-invalid", { route, wanted: valid ? wanted : undefined }),
      { ...at, code: "loom.page-route-invalid" },
    );
    return;
  }
  const placeholders = routePlaceholders(route);
  const unset = params.filter((p) => !placeholders.includes(p));
  const undeclared = placeholders.filter((p) => !params.includes(p));
  const twice = placeholders.find((p, i) => placeholders.indexOf(p) !== i);
  if (twice !== undefined)
    accept("error", diagMessage("loom.page-route-params#twice", { route, name: twice }), {
      ...at,
      code: "loom.page-route-params",
    });
  if (unset.length > 0)
    accept(
      "error",
      diagMessage("loom.page-route-params#unset", { page: page.name, route, names: quoted(unset) }),
      {
        ...at,
        code: "loom.page-route-params",
      },
    );
  const ui = AstUtils.getContainerOfType(page, isUi);
  if (undeclared.length > 0 && ui && uiReadsThroughApis(ui))
    accept(
      "error",
      diagMessage("loom.page-route-params#undeclared", {
        page: page.name,
        route,
        names: quoted(undeclared),
        params: undeclared.map((n) => `${n}: …`).join(", "),
      }),
      { ...at, code: "loom.page-route-params" },
    );
}

export function checkPageRoutes(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) if (isPage(node)) checkPage(node, accept);
}
