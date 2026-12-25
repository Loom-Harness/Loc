// Where a ui is hosted.  Read by the page macros, which run before linking.

import { AstUtils } from "langium";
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
