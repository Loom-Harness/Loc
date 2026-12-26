// `has scaffold(…)` on a ui whose pages call apis: `pages(of: [Api])` and
// `home` are the page macros there.  A ui a frozen target renders keeps
// `scaffold(…)`, because it renders no api call.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isUi, type Model } from "../generated/ast.js";
import { apiDeclarationsFor, pagesReplacement, replacedPageCalls } from "../scaffold-api.js";
import { uiReadsThroughApis } from "../ui-hosts.js";
import { modelContents } from "./model-contents.js";

export function checkRemovedScaffold(model: Model, accept: ValidationAcceptor): void {
  for (const ui of modelContents(model)) {
    if (!isUi(ui)) continue;
    const [call] = replacedPageCalls(ui);
    if (!call || !uiReadsThroughApis(ui)) continue;
    const { items, unrouted, ambiguous, added } = pagesReplacement(ui);
    const names = (xs: readonly { name: string }[]): string =>
      xs.map((x) => `'${x.name}'`).join(", ");
    accept(
      "error",
      diagMessage("loom.removed-scaffold", {
        ui: ui.name,
        name: call.name,
        items,
        unrouted: names(unrouted),
        declare: apiDeclarationsFor(unrouted),
        ambiguous: names(ambiguous),
        added: added.map((n) => `'${n}'`).join(", "),
      }),
      { node: call, property: "name", code: "loom.removed-scaffold" },
    );
  }
}
