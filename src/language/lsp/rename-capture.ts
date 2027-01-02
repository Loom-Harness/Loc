// ---------------------------------------------------------------------------
// The uses a rename would silently change: spelled with the new name they still
// validate, but name something else.  A rename that has one is refused.  A link to a
// page and the placeholder of a route are read by their path (`capturedUses`); a bare name is read before and after the
// edit, and has to name the same declaration (`renamedUses`).
// ---------------------------------------------------------------------------

import { type AstNode, AstUtils } from "langium";
import { projectSystemMembers } from "../composed-roots.js";
import {
  isArea,
  isBoundedContext,
  isCallSuffix,
  isCriterion,
  isEnumValue,
  isFunctionDecl,
  isLValue,
  isNameRef,
  isPage,
  isPolicyDecl,
  isPostfixChain,
  isRecordRef,
  isSendTarget,
  isStore,
  isUi,
  isUiFunction,
  isValueObject,
  type LValue,
  type NameRef,
  type RecordRef,
  type SendTarget,
} from "../generated/ast.js";
import { declarationsOnPath, isLinkPosition, resolvePageLink } from "../page-link.js";
import { writtenNodes } from "../page-macro-sites.js";
import { envForNode } from "../type-system.js";
import { apisInScope } from "../ui-apis.js";
import { lvalueDecl, nameRefDecl } from "./member-refs.js";
import { pageNavigatedTo, routesTaking, sentRecord } from "./name-refs.js";
import type { Problem } from "./rename-check.js";

/** The uses in `root` that change their meaning when `target` is called `newName`. */
export function capturedUses(root: AstNode, target: AstNode, newName: string): Problem[] {
  const uri = AstUtils.getDocument(root).uri.toString();
  const routes = routesTaking(root, target, newName);
  if (routes.length > 0)
    return routes.map((route) => ({
      message: `the path of this route has a '{${newName}}' that another field fills`,
      line: route.$cstNode!.range.start.line + 1,
      uri,
    }));
  const captures = isPage(target)
    ? pageUse(target, newName)
    : isArea(target)
      ? areaUse(target, newName)
      : undefined;
  if (!captures) return [];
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

/** One document before and after the edit. */
export type Edited = readonly [before: AstNode, after: AstNode];

/** The bare names spelled `newName` after the edit that named another declaration
 *  before it.  The edit only respells names, so both texts hold the same uses and the
 *  same declarations in the same order. */
export function renamedUses(documents: readonly Edited[], newName: string): Problem[] {
  const before = new Places();
  const after = new Places();
  return documents.flatMap(([was, is]) => {
    const old = bareNames(was);
    const uses = bareNames(is);
    // The edit broke the syntax, which is an error of its own.
    if (uses.length !== old.length) return [];
    return uses.flatMap((use, i) => {
      if (written(use) !== newName) return [];
      if (before.of(named(old[i]!)) === after.of(named(use))) return [];
      return [
        {
          message: `'${use.$cstNode!.text}' would name another '${newName}'`,
          line: use.$cstNode!.range.start.line + 1,
          uri: AstUtils.getDocument(is).uri.toString(),
        },
      ];
    });
  });
}

/** The sends and routes whose record the edit left without a declaration: no check of the
 *  language says so, since it is only the lowered model that looks for the record. */
export const lostRecords = (documents: readonly Edited[]): Problem[] =>
  documents.flatMap(([was, is]) => {
    const old = sends(was);
    const uses = sends(is);
    if (uses.length !== old.length) return [];
    return uses
      .filter((use, i) => sentRecord(old[i]!) && !sentRecord(use))
      .map((use) => ({
        message: `'${use.$cstNode!.text}' would name no record`,
        line: use.$cstNode!.range.start.line + 1,
        uri: AstUtils.getDocument(is).uri.toString(),
      }));
  });

const sends = (root: AstNode): (SendTarget | RecordRef)[] =>
  AstUtils.streamAst(root)
    .filter((n): n is SendTarget | RecordRef => isSendTarget(n) || isRecordRef(n))
    .filter((n) => !!n.$cstNode)
    .toArray();

type BareName = NameRef | LValue;

const bareNames = (root: AstNode): BareName[] =>
  [...writtenNodes(root)].filter(
    (n): n is BareName => !!n.$cstNode && (isNameRef(n) || (isLValue(n) && !n.thisRef)),
  );

const written = (use: BareName): string =>
  (use as { $sourceName?: string }).$sourceName ?? (isNameRef(use) ? use.name : use.head);

/** The declaration a bare name reads, in the order the lowering looks
 *  (`lowerPostfixChain`, `resolveCallKind` and `resolveNameRef` in
 *  `src/ir/lower/lower-expr.ts`): a call takes a policy or a criterion of the context
 *  ahead of a local or a member of that name, and a plain name takes them after. */
function named(use: BareName): AstNode | undefined {
  if (!isNameRef(use)) return lvalueDecl(use);
  const name = written(use);
  const own = envForNode(use).resolve(name)?.origin ?? nameRefDecl(use);
  const members = AstUtils.getContainerOfType(use, isBoundedContext)?.members ?? [];
  const predicate =
    members.find((m) => isPolicyDecl(m) && m.returnType !== undefined && m.name === name) ??
    members.find((m) => isCriterion(m) && m.name === name);
  if (predicate && isCalled(use)) return predicate;
  if (own && !isEnumValue(own)) return own;
  return (
    predicate ??
    own ??
    members.find((m) => isValueObject(m) && m.name === name) ??
    projectSystemMembers(use).find((m) => isFunctionDecl(m) && m.name === name)
  );
}

const isCalled = (use: NameRef): boolean =>
  isPostfixChain(use.$container) &&
  use.$container.head === use &&
  isCallSuffix(use.$container.suffixes[0]);

/** Where a declaration stands, in words that hold on both sides of a rename. */
class Places {
  private readonly known = new WeakMap<AstNode, string>();

  of(node: AstNode | undefined): string | undefined {
    if (!node) return undefined;
    const root = AstUtils.findRootNode(node);
    if (!this.known.has(root)) {
      this.known.set(root, "");
      const counts = new Map<string, number>();
      const uri = root.$document?.uri.toString() ?? "built in";
      for (const n of AstUtils.streamAst(root)) {
        const i = counts.get(n.$type) ?? 0;
        counts.set(n.$type, i + 1);
        this.known.set(n, `${uri} ${n.$type} ${i}`);
      }
    }
    return this.known.get(node);
  }
}
