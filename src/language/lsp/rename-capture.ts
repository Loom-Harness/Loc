// ---------------------------------------------------------------------------
// The uses a rename would silently change: spelled with the new name they still
// validate, but name something else.  A rename that has one is refused.
// ---------------------------------------------------------------------------

import { type AstNode, AstUtils } from "langium";
import {
  isArea,
  isLValue,
  isNameRef,
  isPage,
  isPostfixChain,
  isProjection,
  isStore,
  isUi,
  isUiFunction,
  isWorkflow,
} from "../generated/ast.js";
import { declarationsOnPath, isLinkPosition, resolvePageLink } from "../page-link.js";
import { envForNode } from "../type-system.js";
import { apisInScope } from "../ui-apis.js";
import { pageNavigatedTo } from "./name-refs.js";
import type { Problem } from "./rename-check.js";

/** The uses in `root` that change their meaning when `target` is called `newName`. */
export function capturedUses(root: AstNode, target: AstNode, newName: string): Problem[] {
  const captures = isPage(target)
    ? pageUse(target, newName)
    : isArea(target)
      ? areaUse(target, newName)
      : isWorkflow(target.$container) || isProjection(target.$container)
        ? fieldUse(target, target.$container, newName)
        : undefined;
  if (!captures) return [];
  const uri = AstUtils.getDocument(root).uri.toString();
  return AstUtils.streamAst(root)
    .filter((n) => !!n.$cstNode && captures(n))
    .map((n) => ({
      message: `'${n.$cstNode!.text}' would name another '${newName}'`,
      line: n.$cstNode!.range.start.line + 1,
      uri,
    }))
    .toArray();
}

type Captures = (use: AstNode) => boolean;

const nameOf = (n: AstNode): unknown => (n as { name?: unknown }).name;

/** A bare `navigate(Board)` finds a page of any area, so a second page of the new name
 *  makes it ambiguous in both directions; a link `Board()` yields to a ui function. */
function pageUse(target: AstNode, newName: string): Captures | undefined {
  const ui = AstUtils.getContainerOfType(target, isUi);
  if (!ui) return undefined;
  const taken = AstUtils.streamAllContents(ui).some((n) => isPage(n) && n.name === newName);
  const called = ui.members.some((m) => isUiFunction(m) && m.name === newName);
  return (use) => {
    if (AstUtils.getContainerOfType(use, isUi) !== ui) return false;
    if (isNameRef(use))
      return (
        taken &&
        isLinkPosition(use) &&
        (use.name === newName || pageNavigatedTo(use, use.name) === target)
      );
    if (!called || !isPostfixChain(use)) return false;
    const link = resolvePageLink(use);
    return link?.path.length === 1 && link.page === target;
  };
}

/** `Help.Faq()` starts at a store or an api of the ui before it starts at an area. */
function areaUse(target: AstNode, newName: string): Captures | undefined {
  const ui = target.$container;
  if (!isUi(ui)) return undefined;
  const taken =
    ui.members.some((m) => isStore(m) && m.name === newName) ||
    apisInScope(ui).some((a) => a.name === newName);
  if (!taken) return undefined;
  return (use) => {
    const link = isPostfixChain(use) ? resolvePageLink(use) : undefined;
    return !!link && declarationsOnPath(link.ui, link.path)?.[0] === target;
  };
}

/** A local hides a state field of its name, and the field hides what is declared
 *  outside `owner`. */
function fieldUse(target: AstNode, owner: AstNode, newName: string): Captures {
  const within = (n: AstNode | undefined): boolean =>
    !!n && AstUtils.hasContainerOfType(n, (c) => c === owner);
  return (use) => {
    if (!isNameRef(use) && !(isLValue(use) && !use.thisRef)) return false;
    const written =
      (use as { $sourceName?: string }).$sourceName ?? (isNameRef(use) ? use.name : use.head);
    if (!within(use)) return false;
    const env = envForNode(use);
    if (written === newName) return !within(env.resolve(newName)?.origin);
    return (
      written === nameOf(target) &&
      env.resolve(written)?.origin === target &&
      within(env.resolve(newName)?.origin)
    );
  };
}
