// Typed page links — `Board()` names a page declared directly in the
// enclosing `ui`, `Admin.Users()` a page inside `area Admin`, and
// `Customers.Detail(c.id)` passes the page's declared parameters.  A link is a
// call written where a link target goes: `Anchor { to: … }`,
// `Button { to: … }` and the first argument of `navigate(…)`.
//
// One resolver serves the AST validator (phase ④, `validators/page-link.ts`)
// and lowering (phase ⑤, which turns a resolved link into the page's route
// string), so the two can never disagree about which page a link names.
//
// A name the ui already gives another meaning keeps it: a component or a ui
// function wins over a top-level page of the same name, and a store wins over
// an area of the same name.  A page element is written with braces, so
// `Chart()` can only be the page.  Where a link target is written only a ui
// function can mean something else (it returns a value; a component returns
// markup), so there the name of a component is the page's.

import { type AstNode, AstUtils } from "langium";
import {
  type Area,
  type BuilderCall,
  type CallArg,
  type Expression,
  isArea,
  isBinaryChain,
  isBuilderCall,
  isBuilderEntry,
  isCallArg,
  isCallSuffix,
  isComponent,
  isLValue,
  isMemberSuffix,
  isNameRef,
  isPage,
  isPostfixChain,
  isStore,
  isStringLit,
  isUi,
  isUiFunction,
  type Page,
  type PostfixChain,
  type Ui,
} from "./generated/ast.js";
import { apisInScope } from "./ui-apis.js";

/** The shape of a link: the dotted path written and the call's arguments.
 *  `Admin.Users(x)` → `{ path: ["Admin", "Users"], args: [x] }`. */
export interface PageLinkShape {
  path: string[];
  args: CallArg[];
}

/** A link that names a page of its ui. */
export interface ResolvedPageLink extends PageLinkShape {
  page: Page;
  ui: Ui;
}

/** The path and arguments of a `Name(…)` / `A.B.Name(…)` chain, or undefined
 *  when the chain is not that shape (a trailing member access, a call in the
 *  middle, a non-name head). */
export function pageLinkShape(chain: PostfixChain): PageLinkShape | undefined {
  if (!isNameRef(chain.head)) return undefined;
  const path = [chain.head.name];
  const suffixes = chain.suffixes;
  if (suffixes.length === 0) return undefined;
  for (let i = 0; i < suffixes.length; i++) {
    const s = suffixes[i]!;
    const last = i === suffixes.length - 1;
    if (isCallSuffix(s)) {
      if (!last || path.length !== 1) return undefined;
      return { path, args: s.args };
    }
    if (!isMemberSuffix(s) || s.sorted || s.throwKind) return undefined;
    path.push(s.member);
    if (s.call !== last) return undefined;
    if (last) return { path, args: s.args };
  }
  return undefined;
}

/** What each segment of a dotted page path names in `ui`: the nested areas, then the
 *  page.  Undefined where there is no such page. */
export function declarationsOnPath(
  ui: Ui,
  path: readonly string[],
): [...areas: Area[], page: Page] | undefined {
  const areas: Area[] = [];
  let members: readonly AstNode[] = ui.members;
  for (let i = 0; i < path.length - 1; i++) {
    const area = members.find((m): m is Area => isArea(m) && m.name === path[i]);
    if (!area) return undefined;
    areas.push(area);
    members = area.members;
  }
  const name = path[path.length - 1];
  const page = members.find((m): m is Page => isPage(m) && m.name === name);
  return page && [...areas, page];
}

/** True when `head` names a top-level area of `ui`, and no store or api. */
export function namesArea(ui: Ui, head: string): boolean {
  if (ui.members.some((m) => isStore(m) && m.name === head)) return false;
  if (apisInScope(ui).some((a) => a.name === head)) return false;
  return ui.members.some((m) => isArea(m) && m.name === head);
}

/** True when `Name(…)` renders markup: a component of the ui. */
export function rendersMarkup(ui: Ui, name: string): boolean {
  return ui.members.some((m) => isComponent(m) && m.name === name);
}

/** True when a one-segment `Name(…)` already means something else in `ui`;
 *  `linkTarget` says the call is written where a link target goes. */
function nameTaken(ui: Ui, name: string, linkTarget: boolean): boolean {
  if (!linkTarget && rendersMarkup(ui, name)) return true;
  return ui.members.some((m) => isUiFunction(m) && m.name === name);
}

/** The page `chain` links to, when it is a typed page link of its ui. */
export function resolvePageLink(chain: PostfixChain): ResolvedPageLink | undefined {
  const shape = pageLinkShape(chain);
  if (!shape) return undefined;
  const ui = AstUtils.getContainerOfType(chain, isUi);
  if (!ui) return undefined;
  if (shape.path.length === 1) {
    if (nameTaken(ui, shape.path[0]!, isLinkPosition(chain))) return undefined;
  } else if (!namesArea(ui, shape.path[0]!)) {
    return undefined;
  }
  const page = declarationsOnPath(ui, shape.path)?.at(-1) as Page | undefined;
  return page ? { ...shape, page, ui } : undefined;
}

/** The route of a page, as written in its `route:`. */
export function pageRoute(page: Page): string | undefined {
  for (const prop of page.props) if (prop.$type === "RouteProp") return prop.value;
  return undefined;
}

/** The `:name` placeholders of a route, in order. */
export function routePlaceholders(route: string): string[] {
  return route
    .split("/")
    .filter((seg) => seg.startsWith(":"))
    .map((seg) => seg.slice(1));
}

/** Every page of `ui` with the dotted path that names it. */
function* pagesOf(
  members: readonly AstNode[],
  area: readonly string[] = [],
): Generator<{ page: Page; path: readonly string[] }> {
  for (const m of members) {
    if (isPage(m)) yield { page: m, path: [...area, m.name] };
    else if (isArea(m)) yield* pagesOf(m.members, [...area, m.name]);
  }
}

/** A `to:` written as a path of the app (`"/orders"`, `"/orders/" + o.id`), with
 *  the typed link that opens the same page when there is one. */
export function pathLink(to: Expression): { text: string; link?: string } | undefined {
  const joined = isBinaryChain(to) && to.ops.every((op) => op === "+");
  const head = joined ? to.head : to;
  if (!isStringLit(head) || /^(#|[a-z][a-z\d+.-]*:|\/\/)/i.test(head.value)) return undefined;
  const ui = AstUtils.getContainerOfType(to, isUi);
  const arg = joined && to.rest.length === 1 ? to.rest[0]!.$cstNode?.text : undefined;
  if (!ui || (joined && arg === undefined)) return { text: head.value };
  for (const { page, path } of pagesOf(ui.members)) {
    const route = pageRoute(page);
    const matches = joined
      ? route !== undefined &&
        /^:\w+$/.test(route.slice(head.value.length)) &&
        route.startsWith(head.value)
      : route === head.value;
    if (matches && !(path.length === 1 && nameTaken(ui, path[0]!, true)))
      return { text: head.value, link: `${path.join(".")}(${arg ?? ""})` };
  }
  return { text: head.value };
}

/** The page title as constant text — `title: "About"` — or undefined when
 *  the title is computed or absent.  A `NavLink` defaults its label to it. */
export function constantPageTitle(page: Page): string | undefined {
  for (const prop of page.props) {
    if (prop.$type === "TitleProp" && isStringLit(prop.value)) return prop.value.value;
  }
  return undefined;
}

/** The page a `NavLink { Page() }` names: its one positional entry, when that
 *  is a typed page link. */
export function navLinkTarget(call: BuilderCall): ResolvedPageLink | undefined {
  if (call.type !== NAV_LINK) return undefined;
  const entry = call.entries.find((e) => e.name === undefined);
  return entry && isPostfixChain(entry.value) ? resolvePageLink(entry.value) : undefined;
}

/** The primitive whose one positional is a page link. */
export const NAV_LINK = "NavLink";

/** True when `expr` sits where a link target goes: the `to:` of an `Anchor`
 *  or `Button` (brace or call form), the positional of a `NavLink`, or the
 *  first argument of `navigate(…)` (an expression or a statement). */
export function isLinkPosition(expr: Expression): boolean {
  const parent = expr.$container;
  if (isBuilderEntry(parent) && parent.name === "to") {
    const call = parent.$container;
    return isBuilderCall(call) && LINK_PRIMITIVES.has(call.type);
  }
  if (isBuilderEntry(parent) && parent.name === undefined) {
    const call = parent.$container;
    return isBuilderCall(call) && call.type === NAV_LINK;
  }
  if (isCallArg(parent)) {
    const suffix = parent.$container;
    // `navigate(Board())` as a statement in an action body.
    if (isLValue(suffix)) {
      return (
        suffix.head === "navigate" &&
        !suffix.thisRef &&
        suffix.tail.length === 0 &&
        !parent.name &&
        suffix.args[0] === parent
      );
    }
    if (!isCallSuffix(suffix)) return false;
    const chain = suffix.$container;
    if (!isNameRef(chain.head) || chain.suffixes[0] !== suffix) return false;
    if (parent.name === "to") return LINK_PRIMITIVES.has(chain.head.name);
    return chain.head.name === "navigate" && !parent.name && suffix.args[0] === parent;
  }
  return false;
}

const LINK_PRIMITIVES: ReadonlySet<string> = new Set(["Anchor", "Button"]);
