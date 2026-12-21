// The `frame:` clause and the primitives that build a frame and its menus.
//
//   - one `frame:` per ui and per area (`loom.frame-duplicate`);
//   - an area's `subframe:` is `Subframe { side?, top?, loading? }`: one per area,
//     not beside a `frame:` in the same area, never on a ui, no `notFound:` or
//     `error:` region (`loom.frame-subframe-*`), and `Subframe` appears nowhere
//     else (`loom.frame-misplaced`);
//   - its value is `Frame { … }`, the bare name `none` or `extern from "<path>"`
//     (`loom.frame-value`),
//     and `Frame` appears nowhere else (`loom.frame-misplaced`) — the frame
//     outlives navigation, so it is the shell's, never a page's;
//   - `banner:` names the `start` / `center` / `end` regions only
//     (`loom.frame-banner-field`);
//   - an area's frame has no not-found region (`loom.frame-not-found-area`):
//     an area adds no route prefix, so no unknown address belongs to it;
//   - a frame region holds no local state (`loom.frame-local-state`): the frame
//     stays mounted across navigation, so state there would outlive every page;
//     state that does is a `store`;
//   - `NavLink { Page() }` names a page without parameters
//     (`loom.link-navlink-target`, `loom.link-navlink-params`) and has a label:
//     its own `label:` or the page's constant title (`loom.link-navlink-label`).

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  type Area,
  type Component,
  isArea,
  isBuilderCall,
  isComponent,
  isFrameClause,
  isNameRef,
  isObjectLit,
  isPostfixChain,
  isStateBlock,
  isSubframeClause,
  isUi,
  type Model,
  type Ui,
} from "../generated/ast.js";
import { constantPageTitle, NAV_LINK, navLinkTarget } from "../page-link.js";
import { modelContents } from "./model-contents.js";

const FRAME = "Frame";
const SUBFRAME = "Subframe";
const BANNER_FIELDS: ReadonlySet<string> = new Set(["start", "center", "end"]);

export function checkFrames(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isUi(node) || isArea(node)) checkScope(node, accept);
    if (isBuilderCall(node) && node.type === FRAME) checkFrameCall(node, accept);
    if (isBuilderCall(node) && node.type === SUBFRAME) checkSubframeCall(node, accept);
    if (isBuilderCall(node) && (node.type === FRAME || node.type === SUBFRAME))
      checkRegionState(model, node, accept);
    if (isBuilderCall(node) && node.type === NAV_LINK) checkNavLink(node, accept);
  }
}

function checkScope(scope: Ui | Area, accept: ValidationAcceptor): void {
  const clauses = (scope.members as readonly AstNode[]).filter(isFrameClause);
  for (const extra of clauses.slice(1)) {
    accept("error", diagMessage("loom.frame-duplicate", { scope: scopeName(scope) }), {
      node: extra,
      code: "loom.frame-duplicate",
    });
  }
  checkSubframes(scope, clauses.length > 0, accept);
  for (const clause of clauses) {
    if (clause.extern) continue;
    const v = clause.value;
    const none = isNameRef(v) && v.name === "none";
    if (none) continue;
    if (!v || !isBuilderCall(v) || v.type !== FRAME) {
      accept("error", diagMessage("loom.frame-value", {}), {
        node: clause,
        property: "value",
        code: "loom.frame-value",
      });
      continue;
    }
    const notFound = v.entries.find((e) => e.name === "notFound");
    if (notFound && isArea(scope)) {
      accept("error", diagMessage("loom.frame-not-found-area", { area: scope.name }), {
        node: notFound,
        code: "loom.frame-not-found-area",
      });
    }
  }
}

function checkSubframes(scope: Ui | Area, hasFrame: boolean, accept: ValidationAcceptor): void {
  const clauses = (scope.members as readonly AstNode[]).filter(isSubframeClause);
  if (isUi(scope)) {
    for (const clause of clauses) {
      accept("error", diagMessage("loom.frame-subframe-ui", { ui: scope.name }), {
        node: clause,
        code: "loom.frame-subframe-ui",
      });
    }
    return;
  }
  for (const extra of clauses.slice(1)) {
    accept(
      "error",
      diagMessage("loom.frame-duplicate", { scope: scopeName(scope), clause: "subframe" }),
      { node: extra, code: "loom.frame-duplicate" },
    );
  }
  if (hasFrame && clauses.length > 0) {
    accept("error", diagMessage("loom.frame-subframe-with-frame", { area: scope.name }), {
      node: clauses[0]!,
      code: "loom.frame-subframe-with-frame",
    });
  }
  for (const clause of clauses) {
    if (isBuilderCall(clause.value) && clause.value.type === SUBFRAME) continue;
    accept("error", diagMessage("loom.frame-subframe-value", {}), {
      node: clause,
      property: "value",
      code: "loom.frame-subframe-value",
    });
  }
}

function scopeName(scope: Ui | Area): string {
  return isUi(scope) ? `ui '${scope.name}'` : `area '${scope.name}'`;
}

function checkFrameCall(
  call: AstNode & { entries: { name?: string; value: AstNode }[] },
  accept: ValidationAcceptor,
): void {
  if (!isFrameClause(call.$container)) {
    accept("error", diagMessage("loom.frame-misplaced", {}), {
      node: call,
      code: "loom.frame-misplaced",
    });
  }
  const banner = call.entries.find((e) => e.name === "banner")?.value;
  if (banner === undefined) return;
  if (!isObjectLit(banner)) {
    accept("error", diagMessage("loom.frame-banner-field", { field: "" }), {
      node: banner,
      code: "loom.frame-banner-field",
    });
    return;
  }
  for (const field of banner.fields) {
    if (BANNER_FIELDS.has(field.name)) continue;
    accept("error", diagMessage("loom.frame-banner-field", { field: field.name }), {
      node: field,
      code: "loom.frame-banner-field",
    });
  }
}

function checkSubframeCall(
  call: AstNode & { entries: (AstNode & { name?: string; value: AstNode })[] },
  accept: ValidationAcceptor,
): void {
  if (!isSubframeClause(call.$container)) {
    accept("error", diagMessage("loom.frame-misplaced", { primitive: SUBFRAME }), {
      node: call,
      code: "loom.frame-misplaced",
    });
  }
  for (const entry of call.entries) {
    if (entry.name !== "notFound" && entry.name !== "error") continue;
    accept("error", diagMessage("loom.frame-subframe-region", { region: entry.name }), {
      node: entry,
      code: "loom.frame-subframe-region",
    });
  }
}

function checkNavLink(call: Parameters<typeof navLinkTarget>[0], accept: ValidationAcceptor): void {
  const positionals = call.entries.filter((e) => e.name === undefined);
  const link = navLinkTarget(call);
  if (!link || positionals.length !== 1) {
    accept("error", diagMessage("loom.link-navlink-target", {}), {
      node: call,
      code: "loom.link-navlink-target",
    });
    return;
  }
  if ((link.page.params ?? []).length > 0) {
    accept("error", diagMessage("loom.link-navlink-params", { page: link.page.name }), {
      node: positionals[0]!,
      code: "loom.link-navlink-params",
    });
    return;
  }
  const labelled = call.entries.some((e) => e.name === "label");
  if (!labelled && constantPageTitle(link.page) === undefined) {
    accept("error", diagMessage("loom.link-navlink-label", { page: link.page.name }), {
      node: call,
      code: "loom.link-navlink-label",
    });
  }
}

/** Every component a frame region renders, directly or through another
 *  component, that declares `state { … }`. */
function checkRegionState(
  model: Model,
  call: AstNode & { entries: { name?: string; value: AstNode }[] },
  accept: ValidationAcceptor,
): void {
  const components = new Map<string, Component>();
  for (const n of modelContents(model)) if (isComponent(n)) components.set(n.name, n);
  const stateful = new Map<string, boolean>();
  const holdsState = (c: Component, seen: Set<string>): boolean => {
    const known = stateful.get(c.name);
    if (known !== undefined) return known;
    if (seen.has(c.name)) return false;
    seen.add(c.name);
    const own = c.decls.some(isStateBlock);
    const nested =
      c.body !== undefined &&
      rendered(c.body).some((name) => {
        const inner = components.get(name);
        return inner !== undefined && holdsState(inner, seen);
      });
    stateful.set(c.name, own || nested);
    return own || nested;
  };
  for (const entry of call.entries) {
    for (const node of AstUtils.streamAst(entry.value)) {
      const name = renderedName(node);
      const c = name === undefined ? undefined : components.get(name);
      if (!c || !holdsState(c, new Set())) continue;
      accept(
        "error",
        diagMessage("loom.frame-local-state", { component: c.name, region: entry.name ?? "" }),
        { node, code: "loom.frame-local-state" },
      );
    }
  }
}

/** The component names an expression renders (`MainNav {}`, `MainNav()`). */
function rendered(e: AstNode): string[] {
  const out: string[] = [];
  for (const node of AstUtils.streamAst(e)) {
    const name = renderedName(node);
    if (name !== undefined) out.push(name);
  }
  return out;
}

function renderedName(node: AstNode): string | undefined {
  if (isBuilderCall(node)) return node.type;
  if (isPostfixChain(node) && isNameRef(node.head) && node.suffixes[0]?.$type === "CallSuffix")
    return node.head.name;
  return undefined;
}
