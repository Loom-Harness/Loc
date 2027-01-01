// Project composition — top-level system declarations (a `subdomain`, or
// the deployment shape: `deployable` / `storage` / `resource` / `ui` /
// `theme` / `user` / `api` / `layout` / `test e2e`) fold into the project's
// single `system { }` block (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/implicit-system-composition.md).
// This check enforces the "exactly one system" precondition so a stray
// top-level declaration fails with a friendly message instead of silently
// generating nothing.
//
// A bare top-level `context` is intentionally NOT flagged here: with zero
// systems it keeps its legacy single-deployable meaning (loose context).

import {
  type AstNode,
  AstUtils,
  type LangiumDocument,
  type URI,
  UriUtils,
  type ValidationAcceptor,
} from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { rootToRead } from "../composed-roots.js";
import type { DddServices } from "../ddd-module.js";
import type { Model } from "../generated/ast.js";
import {
  isApi,
  isChannelSource,
  isDeployable,
  isModel,
  isResource,
  isStorage,
  isSubdomain,
  isSystem,
  isTestE2E,
  isThemeBlock,
  isUi,
  isUserBlock,
} from "../generated/ast.js";

/** URI strings of every document in the import-connected component of
 *  `model`'s document — following `import "…"` edges in BOTH directions (a
 *  `system` may live in a file that imports this one, or one this one imports).
 *  Documents in an UNRELATED project (no import path connecting them) are
 *  excluded, so two independent single-system projects loaded into the same
 *  LSP workspace don't spuriously count each other's `system` (C12). */
function importClosure(model: Model, services: DddServices): Set<string> {
  const docs = services.shared.workspace.LangiumDocuments.all;
  return connectedTo([AstUtils.getDocument(model).uri.toString()], docs);
}

/** URI strings of every document connected with one of `starts`, themselves included,
 *  through `import` edges in both directions, and through `linked` where given. */
export function connectedTo(
  starts: Iterable<string>,
  docs: Iterable<LangiumDocument>,
  linked: (doc: LangiumDocument) => Iterable<string> = () => [],
): Set<string> {
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    (adj.get(a) ?? adj.set(a, new Set()).get(a)!).add(b);
    (adj.get(b) ?? adj.set(b, new Set()).get(b)!).add(a);
  };
  for (const doc of docs) {
    const root = doc.parseResult?.value as Model | undefined;
    const fromKey = doc.uri.toString();
    if (!adj.has(fromKey)) adj.set(fromKey, new Set());
    for (const imp of root?.imports ?? []) {
      if (!imp.path) continue;
      let to: URI;
      try {
        to = UriUtils.resolvePath(UriUtils.dirname(doc.uri), imp.path);
      } catch {
        continue;
      }
      link(fromKey, to.toString());
    }
    for (const to of linked(doc)) link(fromKey, to);
  }
  const seen = new Set<string>(starts);
  const queue = [...seen];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const nb of adj.get(cur) ?? []) {
      if (!seen.has(nb)) {
        seen.add(nb);
        queue.push(nb);
      }
    }
  }
  return seen;
}

/** The `Model` roots of every OTHER document that composes with `model` — its
 *  import closure (C12).  Empty in the single-document path (`services`
 *  absent), so unit-test callers keep the local-only count.
 *
 *  Exported because "is this fact declared ANYWHERE in the composed project?"
 *  is not specific to composition checks: a deployment member that folds into
 *  the project's single system (`user`, `theme`) may be written
 *  in any file of the import graph, so every validator asking about one has to
 *  look through the same closure. */
export function composedRoots(model: Model, services: DddServices | undefined): Model[] {
  if (!services) return [];
  const closure = importClosure(model, services);
  const out: Model[] = [];
  for (const doc of services.shared.workspace.LangiumDocuments.all) {
    if (doc === model.$document || !closure.has(doc.uri.toString())) continue;
    const root = rootToRead(doc);
    // A file that has just arrived is listed before it is parsed.
    if (!isModel(root)) continue;
    out.push(root);
  }
  return out;
}

/** The keyword a foldable top-level member reads as in source — used to
 *  phrase the diagnostic.  Returns undefined for a node that is not a
 *  composition-requiring top-level system member. */
function foldableKeyword(m: AstNode): string | undefined {
  if (isSubdomain(m)) return "subdomain";
  if (isDeployable(m)) return "deployable";
  if (isStorage(m)) return "storage";
  if (isResource(m)) return "resource";
  if (isChannelSource(m)) return "channelSource";
  if (isUi(m)) return "ui";
  if (isThemeBlock(m)) return "theme";
  if (isUserBlock(m)) return "user";
  if (isApi(m)) return "api";
  if (isTestE2E(m)) return "test e2e";
  return undefined;
}

export function checkTopLevelDomainComposition(
  model: Model,
  accept: ValidationAcceptor,
  services?: DddServices,
): void {
  const foldable = model.members.filter((m) => foldableKeyword(m) !== undefined);

  // A SECOND `system { }` is wrong on its own, with nothing to fold.
  // "One `system` per project" is the documented rule
  // (language-reference/02-systems-and-topology.md) and the comment below
  // states why: the system is composition's fold TARGET, so two targets have
  // no resolution.  The fold-triggered check underneath only runs when some
  // top-level member needs a home, so a file declaring two complete systems
  // and no top-level members passed validation clean — and `generate system`
  // then merged both into ONE tree and ONE `docker-compose.yml`, silently
  // treating two authored systems as one deployment (F36).
  //
  // Scoped to MORE than one deliberately.  Zero systems in the closure is a
  // legitimate mid-edit state for an imported fragment, so it stays the
  // fold-triggered check's business, where there is a foldable member to
  // prove something actually needed a system.
  const systems = [
    ...model.members.filter(isSystem),
    ...composedRoots(model, services).flatMap((r) => r.members.filter(isSystem)),
  ];
  if (systems.length > 1) {
    // Flag every system after the first: the first is the presumptive fold
    // target, and the extras are what has to go.
    for (const extra of systems.slice(1)) {
      accept("error", diagMessage("loom.multiple-systems", { count: systems.length }), {
        node: extra,
        property: "name",
        code: "loom.multiple-systems",
      });
    }
  }

  if (foldable.length === 0) return;

  // Count `system { }` blocks across the project's IMPORT CLOSURE (this
  // document plus every other document reachable through `import` edges) —
  // NOT every loaded document, which would fold in an unrelated project's
  // system in a multi-project workspace (C12).  Composition needs exactly
  // one — it is the fold target.
  let systemCount = model.members.filter(isSystem).length;
  for (const root of composedRoots(model, services)) {
    systemCount += root.members.filter(isSystem).length;
  }
  if (systemCount === 1) return;

  const reason =
    systemCount === 0
      ? "the project declares no 'system { ... }' block"
      : `the project declares ${systemCount} 'system { ... }' blocks`;
  for (const node of foldable) {
    const kw = foldableKeyword(node);
    accept("error", diagMessage("loom.top-level-domain-needs-single-system", { kw, reason }), {
      node,
      code: "loom.top-level-domain-needs-single-system",
    });
  }
}

/** `user { }` / `theme { }` blocks reachable in a document — at file top
 *  level (a `ModelMember`) or nested directly in a `system { }`.  Those are
 *  the only two positions the grammar admits them. */
function collectBlocks<T extends AstNode>(model: Model, pred: (n: AstNode) => n is T): T[] {
  const out: T[] = [];
  for (const m of model.members) {
    if (pred(m)) out.push(m);
    else if (isSystem(m)) for (const sm of m.members) if (pred(sm)) out.push(sm);
  }
  return out;
}

/** A composed project has exactly one `system`, so it admits at most one
 *  `user { }` and one `theme { }` — whether written nested in the system or
 *  at file top level, in any file of the import graph.  The lowering pre-pass
 *  would otherwise silently keep only the last; flag the duplicates instead.
 *  Skipped for zero- or multi-system projects (a multi-system project gives
 *  each system its own singletons; that case is out of composition scope). */
export function checkProjectSingletons(
  model: Model,
  accept: ValidationAcceptor,
  services?: DddServices,
): void {
  const localUser = collectBlocks(model, isUserBlock);
  const localTheme = collectBlocks(model, isThemeBlock);
  if (localUser.length === 0 && localTheme.length === 0) return;

  let systemCount = model.members.filter(isSystem).length;
  let userCount = localUser.length;
  let themeCount = localTheme.length;
  // Scope to the import closure, not every loaded document (C12).
  for (const root of composedRoots(model, services)) {
    systemCount += root.members.filter(isSystem).length;
    userCount += collectBlocks(root, isUserBlock).length;
    themeCount += collectBlocks(root, isThemeBlock).length;
  }
  if (systemCount !== 1) return;

  if (userCount > 1) {
    for (const node of localUser) {
      accept("error", diagMessage("loom.duplicate-user-block", { userCount }), {
        node,
        code: "loom.duplicate-user-block",
      });
    }
  }
  if (themeCount > 1) {
    for (const node of localTheme) {
      accept("error", diagMessage("loom.duplicate-theme-block", { themeCount }), {
        node,
        code: "loom.duplicate-theme-block",
      });
    }
  }
}
