// `label(…)` / `plural(…)` — the model-identity text intrinsics (i18n).
//
//   loom.model-text-unresolved     the path names no model element (or names a
//                                  type declared in several contexts without
//                                  qualifying it — `#ambiguous`)
//   loom.model-text-plural-member  `plural()` on a member, an enum or an error
//   loom.model-text-outside-ui     the call sits outside every page / component
//                                  body (domain code, a filter, a criterion)
//   loom.model-text-in-template    the call is a template hole or a `+` operand:
//                                  a placeholder carries data, never words
//
// Resolution is the shared `src/language/model-text.ts`, over every document of
// the workspace, so a cross-file `label(Task)` resolves exactly as lowering
// resolves it.

import type { AstNode, ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import type { DddServices } from "../ddd-module.js";
import { isBinaryChain, type Model, type ModelText } from "../generated/ast.js";
import { buildModelTextIndex, contextsReadBy, resolveModelText } from "../model-text.js";
import { modelContents } from "./model-contents.js";

/** The text of a call as the user wrote it, for messages. */
function spelled(node: ModelText): { call: string; path: string } {
  return { call: node.kind ?? "label", path: node.path.join(".") };
}

/** True when the call sits inside a `ui { … }` or a top-level `component`. */
function insideUi(node: AstNode): boolean {
  for (let n: AstNode | undefined = node.$container; n; n = n.$container) {
    if (n.$type === "Ui" || n.$type === "Component") return true;
  }
  return false;
}

/** True when the call (through any parentheses) is a template hole or an
 *  operand of a `+` chain. */
function insideTemplate(node: AstNode): boolean {
  let n: AstNode = node;
  while (n.$container?.$type === "ParenExpr") n = n.$container;
  const parent = n.$container;
  if (!parent) return false;
  if (parent.$type === "TemplateHole") return true;
  if (isBinaryChain(parent)) return parent.ops.includes("+");
  return false;
}

export function checkModelText(
  model: Model,
  accept: ValidationAcceptor,
  services?: DddServices,
): void {
  const calls: ModelText[] = [];
  for (const node of modelContents(model)) {
    if (node.$type === "ModelText") calls.push(node as ModelText);
  }
  if (calls.length === 0) return;
  // Resolve against THIS document first, and reach into the rest of the
  // workspace only for a type it does not declare: a workspace may hold
  // unrelated projects, and their same-named types must not make a local
  // `label(Order)` ambiguous.
  const local = buildModelTextIndex([model]);
  let workspace: ReturnType<typeof buildModelTextIndex> | undefined;
  const allRoots = (): AstNode[] => {
    const roots: AstNode[] = [model];
    for (const d of services?.shared.workspace.LangiumDocuments.all ?? []) {
      const root = d.parseResult?.value;
      if (root && root !== model) roots.push(root);
    }
    return roots;
  };
  const workspaceIndex = () => {
    workspace ??= buildModelTextIndex(allRoots());
    return workspace;
  };
  for (const node of calls) {
    const s = spelled(node);
    if (!insideUi(node)) {
      accept("error", diagMessage("loom.model-text-outside-ui", { call: s.call }), {
        node,
        code: "loom.model-text-outside-ui",
      });
      continue;
    }
    if (insideTemplate(node)) {
      accept("error", diagMessage("loom.model-text-in-template", { call: s.call }), {
        node,
        code: "loom.model-text-in-template",
      });
    }
    const kind = node.kind ?? "label";
    const read = () => contextsReadBy(node, allRoots());
    const first = resolveModelText(kind, node.path, local, read);
    const r =
      !first.ok && first.reason === "unresolved"
        ? resolveModelText(kind, node.path, workspaceIndex(), read)
        : first;
    if (r.ok) continue;
    if (r.reason === "plural-member") {
      accept("error", diagMessage("loom.model-text-plural-member", { path: s.path }), {
        node,
        code: "loom.model-text-plural-member",
      });
    } else if (r.reason === "ambiguous") {
      accept(
        "error",
        diagMessage("loom.model-text-unresolved#ambiguous", { call: s.call, path: s.path }),
        {
          node,
          code: "loom.model-text-unresolved",
        },
      );
    } else {
      accept("error", diagMessage("loom.model-text-unresolved", { call: s.call, path: s.path }), {
        node,
        code: "loom.model-text-unresolved",
      });
    }
  }
}
