// Typed page links (`Board()`, `Admin.Users()`, `Customers.Detail(c.id)`) —
// the link names a page of its ui and passes exactly the parameters the page
// declares.  A page whose route has `:placeholders` declares them as
// parameters; a link to it is checked against that declaration.  The resolver
// is shared with lowering (`../page-link.ts`).

import type { ValidationAcceptor } from "langium";
import { AstUtils } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isWalkerPrimitive } from "../../util/walker-primitive-names.js";
import {
  type Expression,
  isBuilderEntry,
  isCallArg,
  isPostfixChain,
  isUi,
  type Model,
  type Ui,
} from "../generated/ast.js";
import {
  isLinkPosition,
  namesArea,
  pageLinkShape,
  pageRoute,
  pathLink,
  rendersMarkup,
  resolvePageLink,
  routePlaceholders,
} from "../page-link.js";
import { envForNode, isAssignable, resolveTypeRef, typeToString } from "../type-system.js";
import { uiReadsThroughApis } from "../ui-hosts.js";
import { canPromoteLiteralTo } from "./_shared.js";
import { misfit } from "./branch-values.js";
import { modelContents } from "./model-contents.js";

/** `to: "/orders"` breaks without a word when the page moves, so where typed
 *  links render only an anchor of the page or an absolute URL is a string. */
function checkPathLink(to: Expression, accept: ValidationAcceptor): void {
  const path = pathLink(to);
  const ui = path && AstUtils.getContainerOfType(to, isUi);
  if (!ui || !uiReadsThroughApis(ui)) return;
  accept("error", diagMessage("loom.link-path-string", { path: path.text, link: path.link }), {
    node: to,
    code: "loom.link-path-string",
    ...(path.link ? { data: { suggestion: path.link } } : {}),
  });
}

/** `name` is an element or a component of the ui: written as a link target, it was
 *  meant as a page. */
const meansMarkup = (ui: Ui, name: string): boolean =>
  isWalkerPrimitive(name) || rendersMarkup(ui, name);

export function checkPageLinks(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if ((isBuilderEntry(node) || isCallArg(node)) && node.name === "to") {
      if (isLinkPosition(node.value)) checkPathLink(node.value, accept);
      continue;
    }
    if (!isPostfixChain(node)) continue;
    const link = resolvePageLink(node);
    if (!link) {
      // `Admin.Nope()` — the head names an area, so the author meant a page.
      const shape = pageLinkShape(node);
      const ui = shape && AstUtils.getContainerOfType(node, isUi);
      // …and so did one who links a primitive or component that no page is
      // named like: its markup is not a target.
      const meansPage =
        !!ui &&
        (shape.path.length > 1 ? namesArea(ui, shape.path[0]!) : meansMarkup(ui, shape.path[0]!));
      if (shape && ui && meansPage && isLinkPosition(node)) {
        accept(
          "error",
          diagMessage("loom.link-unknown-page", { link: shape.path.join("."), ui: ui.name }),
          { node, code: "loom.link-unknown-page" },
        );
      }
      continue;
    }
    const name = link.path.join(".");
    if (!isLinkPosition(node)) {
      accept("error", diagMessage("loom.link-position", { link: name }), {
        node,
        code: "loom.link-position",
      });
      continue;
    }
    const route = pageRoute(link.page);
    if (route === undefined) {
      accept("error", diagMessage("loom.link-no-route", { link: name }), {
        node,
        code: "loom.link-no-route",
      });
      continue;
    }
    const params = link.page.params ?? [];
    const placeholders = routePlaceholders(route);
    if (params.length === 0 && placeholders.length > 0) {
      accept(
        "error",
        diagMessage("loom.link-params-undeclared", {
          link: name,
          page: link.page.name,
          route,
          placeholders: placeholders.join(", "),
        }),
        { node, code: "loom.link-params-undeclared" },
      );
      continue;
    }
    if (link.args.some((a) => a.name) || link.args.length !== params.length) {
      accept(
        "error",
        diagMessage("loom.link-args", {
          link: name,
          expected: params.map((p) => p.name).join(", "),
          count: params.length,
        }),
        { node, code: "loom.link-args" },
      );
      continue;
    }
    link.args.forEach((arg, i) => {
      const param = params[i]!;
      const declared = resolveTypeRef(param.type);
      if (declared.kind === "unknown") return;
      const bad = misfit(
        arg.value,
        envForNode(arg.value),
        (t, e) => isAssignable(t, declared) || canPromoteLiteralTo(e, declared),
      );
      if (bad) {
        accept(
          "error",
          diagMessage("loom.link-arg-type", {
            link: name,
            param: param.name,
            actual: typeToString(bad.type, declared),
            declared: typeToString(declared, bad.type),
            branch: bad.branch,
          }),
          { node: arg, code: "loom.link-arg-type" },
        );
      }
    });
  }
}
