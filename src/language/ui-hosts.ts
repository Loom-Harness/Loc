// Where a ui is hosted, and whether that host is the reference pair.  Read by the
// page macros, which run before linking, and by the checks that hold there only.

import { AstUtils } from "langium";
import { hostReadsThroughApis } from "../platform/reads-through-apis.js";
import { type Deployable, isDeployable, type Ui } from "./generated/ast.js";

/** Every deployable that hosts the ui, found by name: macros run before linking. */
export function uiHosts(ui: Ui): Deployable[] {
  return AstUtils.streamAllContents(AstUtils.findRootNode(ui))
    .filter(isDeployable)
    .filter((d) =>
      [d.uiCompose?.ref, d.uiSugar?.ref, ...d.hosts].some((r) => r?.$refText === ui.name),
    )
    .toArray();
}

/** Whether the ui is rendered by the reference pair (React on the shadcn pack) in every deployable
 *  that hosts it, which renders a page's calls on an api and a link that names its page. */
export function uiReadsThroughApis(ui: Ui): boolean {
  const hosts = uiHosts(ui);
  return (
    hosts.length > 0 &&
    hosts.every((d) =>
      hostReadsThroughApis({
        platform: d.platform ?? "",
        framework: ui.framework,
        design: d.design,
      }),
    )
  );
}
