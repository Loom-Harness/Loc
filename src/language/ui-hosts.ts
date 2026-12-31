// Where a ui is hosted, and whether that host is the reference pair.  Read by the
// page macros, which run before linking, and by the checks that hold there only.

import { type AstNode, AstUtils } from "langium";
import { hostReadsThroughApis } from "../platform/reads-through-apis.js";
import { projectNodes } from "./composed-roots.js";
import {
  type Deployable,
  isBoundedContext,
  isComponent,
  isDeployable,
  isUi,
  type Ui,
} from "./generated/ast.js";

/** Every deployable of the project that hosts the ui, in whatever file it is
 *  written, found by name: macros run before linking. */
export function uiHosts(ui: Ui): Deployable[] {
  return projectNodes(ui)
    .filter(isDeployable)
    .filter((d) =>
      [d.uiCompose?.ref, d.uiSugar?.ref, ...d.hosts].some((r) => r?.$refText === ui.name),
    )
    .toArray();
}

/** The backend a deployable's frontend is generated against: the one it targets, else itself. */
export const backendOf = (d: Deployable): Deployable => d.targets?.ref ?? d;

/** Whether a bare type name at `from` means the model root's declaration before a
 *  context's it is not written in: in a context, and in a frontend declaration. */
export const seesRootFirst = (from: AstNode): boolean =>
  [isBoundedContext, isUi, isComponent].some((is) => AstUtils.hasContainerOfType(from, is));

/** The names of the contexts a frontend declaration's backends host.  A root-level
 *  component is generated into every frontend.  Empty outside a frontend declaration. */
export function servedContexts(from: AstNode): ReadonlySet<string> {
  const ui = AstUtils.getContainerOfType(from, isUi);
  const uis = ui
    ? [ui]
    : AstUtils.getContainerOfType(from, isComponent)
      ? projectNodes(from).filter(isUi).toArray()
      : [];
  return new Set(
    uis.flatMap(uiHosts).flatMap((d) => backendOf(d).contextRefs.map((c) => c.$refText)),
  );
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
