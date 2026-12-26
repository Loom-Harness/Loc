// ---------------------------------------------------------------------------
// Fix-hint providers — turn a diagnostic into an applyable model patch
// (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/ai-diagnostics-contract.md §3.3).  This is what closes the
// validate→repair loop into a *self-suggesting* one: a diagnostic carries a
// `fixHint` whose `patch` the agent (or a human) hands straight to
// `applyPatches`, never reading generated code.
//
// Keyed by the stable `loom.*` code, so adding a fix for a new diagnostic is a
// one-entry change.  Providers run on CST-backed (Langium-phase) diagnostics,
// where the resolved AST node and source offsets are available.  (IR-phase
// diagnostics never reach here — `irDiagnosticToJson` has no CST to splice
// against — so a repair stated by an IR check is not expressible as a hint.)
//
// THREE SHAPES, reused by every provider below:
//   • replace-text via a CST slice — take the enclosing addressable node's
//     `$cstNode.text`, splice the repair into it, emit `{op:"replace"}`.
//   • drop the rejected marker — the same splice, but the spliced region is
//     the flagged one (the diagnostic's own range) rather than an insertion.
//   • insert a header clause — `{op:"insert", position:"header-end"}`.
//
// ADDRESSABILITY IS THE BINDING CONSTRAINT.  A `replace` patch resolves its
// `target` through `indexTargets` (src/language/model-patch.ts), which indexes
// declarations + the DIRECT members of an aggregate / value object — nothing
// deeper.  So a provider must hand back a patch addressed at a node that index
// contains, or none at all; a hint whose target doesn't resolve is worse than
// no hint (`applyPatches` rejects the whole batch).  Every provider therefore
// guards its container shape and returns `undefined` rather than guessing.
//
// Pure language-layer: AST + CST + addressOf only; no `ir/` edge.
// ---------------------------------------------------------------------------

import { type AstNode, AstUtils, GrammarUtils, type LangiumDocument } from "langium";
import type { Diagnostic } from "vscode-languageserver-types";
import type { JsonFixHint } from "../diagnostics/contract.js";
import {
  type Aggregate,
  isAggregate,
  isBoundedContext,
  isBuilderCall,
  isDeployable,
  isMacroArgRefList,
  isMacroCall,
  isProperty,
  isRequiresStmt,
  isSystem,
  isTestBlock,
  isUi,
  isValueObject,
  isWorkflow,
  type MacroCall,
  type Property,
  type RequiresStmt,
  type Statement,
  type Ui,
  type Workflow,
} from "./generated/ast.js";
import { applyPagedForm, pagedFormEdits, unpagedTable } from "./paged-table.js";
import { addressOf, isAddressable } from "./print/outline.js";
import { apisRouting, scaffoldedContexts } from "./scaffold-api.js";
import { uiClauseFor } from "./ui-apis.js";

/** The tightest ADDRESSABLE declaration enclosing `node` — the unit a
 *  member-level patch replaces.
 *
 *  This walked only as far as an `Aggregate` before, so a typo inside a page
 *  action, a workflow handler, or a value object's members had no target and
 *  got no fix.  That was not a policy choice: the address space simply did not
 *  reach those nodes, so any target named here would have failed to resolve.
 *  It reaches them now, and the tightest enclosing unit keeps the replacement
 *  narrow — an `action`, not the whole page that holds it. */
function enclosingMember(node: AstNode): AstNode | undefined {
  for (let cur: AstNode | undefined = node; cur; cur = cur.$container) {
    // The node itself only counts when it is a declaration in its own right;
    // a bare name reference is not, and must resolve to what encloses it.
    if (cur === node && !isAddressable(cur)) continue;
    if (isAddressable(cur) && cur.$cstNode && addressOf(cur)) return cur;
  }
  return undefined;
}

/** A member-level `replace` patch: swap the addressable node's whole source
 *  slice for `source` (the untouched bytes are copied verbatim, so the diff is
 *  exactly the repair).  `undefined` when the node has no canonical address. */
function replaceNode(node: AstNode, source: string, summary: string): JsonFixHint | undefined {
  const target = addressOf(node);
  if (!target) return undefined;
  return { kind: "replace-text", summary, patch: { op: "replace", target, source } };
}

/** A `header-end` insert: put `source` just before the declaration's opening
 *  `{` — the slot every header clause lives in (`persistedAs: eventLog`,
 *  `crossTenant`). */
function headerInsert(node: AstNode, source: string, summary: string): JsonFixHint | undefined {
  const target = addressOf(node);
  if (!target) return undefined;
  return {
    kind: "insert-decl",
    summary,
    patch: { op: "insert", target, position: "header-end", source },
  };
}

/** The flagged region, expressed as offsets into `host`'s CST text — the
 *  splice window every replace-text provider works in.  `undefined` when the
 *  diagnostic range doesn't land inside `host` (a defensive guard: the range
 *  and the node come from the same document, so it should always). */
function flagged(
  d: Diagnostic,
  doc: LangiumDocument,
  host: AstNode,
): { text: string; start: number; end: number } | undefined {
  const cst = host.$cstNode;
  if (!cst) return undefined;
  const start = doc.textDocument.offsetAt(d.range.start) - cst.offset;
  const end = doc.textDocument.offsetAt(d.range.end) - cst.offset;
  if (start < 0 || end > cst.text.length || start > end) return undefined;
  return { text: cst.text, start, end };
}

/** Cut `[from, to)` out of `text`, tidying the seam so the removal doesn't
 *  leave a doubled or leading/trailing space behind. */
function cutOut(text: string, from: number, to: number): string {
  let left = text.slice(0, from);
  let right = text.slice(to);
  if (left === "" || /[ \t]$/.test(left)) right = right.replace(/^[ \t]+/, "");
  if (right === "") left = left.replace(/[ \t]+$/, "");
  return left + right;
}

/** Drop the trailing `?` from a property's TYPE, returning the property's new
 *  source text.  Shared by the two "an optional marker was rejected here"
 *  providers (`token-nullable`, `entity-field-optional-collection`): both keep
 *  the rest of the member (`token`, `[]`, `= default`, …) verbatim and remove
 *  only the marker at the end of the type. */
function withoutTypeOptional(prop: Property): string | undefined {
  const memberCst = prop.$cstNode;
  const typeCst = prop.type?.$cstNode;
  if (!prop.type?.optional || !memberCst || !typeCst) return undefined;
  const relStart = typeCst.offset - memberCst.offset;
  const relEnd = relStart + typeCst.text.length;
  if (relStart < 0 || relEnd > memberCst.text.length) return undefined;
  const typeText = memberCst.text.slice(relStart, relEnd);
  const fixedType = typeText.replace(/\?(\s*)$/, "$1"); // drop the trailing `?`
  if (fixedType === typeText) return undefined;
  return memberCst.text.slice(0, relStart) + fixedType + memberCst.text.slice(relEnd);
}

/** The property a property-level diagnostic was raised on, but ONLY when it is
 *  a direct member of an aggregate / value object — the address space
 *  `indexTargets` covers.  A property inside an `entity` part addresses as
 *  `aggregate <Ctx>.<Agg>.<field>` too, which the index does NOT hold (and
 *  which could collide with a root field of the same name), so it is rejected
 *  rather than mis-targeted. */
function addressableProperty(node: AstNode): Property | undefined {
  const prop = AstUtils.getContainerOfType(node, isProperty);
  if (!prop) return undefined;
  const owner = prop.$container;
  return isAggregate(owner) || isValueObject(owner) ? prop : undefined;
}

/** Fix a frontend deployable missing its `ui:` binding by appending
 *  `ui: <UiName>` to the (order-independent) deployable body.  With exactly one
 *  system-scope `ui { … }` block the binding is unambiguous (a single `add`);
 *  with several, offer each as a `choose` option; with none there's nothing to
 *  bind, so no fix is offered (the author must declare a `ui` block first). */
function missingUiFix(
  _d: Diagnostic,
  _doc: LangiumDocument,
  node: AstNode,
): JsonFixHint | undefined {
  if (!isDeployable(node)) return undefined;
  const target = addressOf(node);
  const system = AstUtils.getContainerOfType(node, isSystem);
  if (!target || !system) return undefined;
  const uis = system.members.filter(isUi);
  if (uis.length === 0) return undefined;
  const clause = (ui: Ui) => uiClauseFor(node, ui);
  if (uis.length === 1) {
    return {
      kind: "insert-decl",
      summary: `Bind ui: ${uis[0].name}.`,
      patch: { op: "add", target, source: clause(uis[0]) },
    };
  }
  return {
    kind: "choose",
    summary: "Bind one of the declared ui blocks.",
    options: uis.map((u) => ({
      summary: `ui: ${u.name}`,
      patch: { op: "add", target, source: clause(u) },
    })),
  };
}

/** Sign callers in (default-deny, or without it for a model whose reads and
 *  writes have no gates yet), or serve without sign-in. */
function authBlockFix(
  _d: Diagnostic,
  _doc: LangiumDocument,
  node: AstNode,
): JsonFixHint | undefined {
  if (!isDeployable(node) || !node.$cstNode) return undefined;
  const target = addressOf(node);
  const word = GrammarUtils.findNodeForKeyword(node.$cstNode, "auth");
  const value = GrammarUtils.findNodeForProperty(node.$cstNode, "auth");
  if (!target || !word || !value) return undefined;
  const block = (source: string, summary: string) => ({
    summary,
    patch: { op: "insert" as const, target, position: "before" as const, source },
  });
  const base = node.$cstNode.offset;
  return {
    kind: "choose",
    summary: "Sign callers in, or serve without sign-in.",
    options: [
      block(
        "auth { provider: keycloak }",
        "Add `auth { provider: keycloak }`: sign-in, and a gate on every read and write.",
      ),
      block(
        "auth { provider: keycloak  enforcement: opt }",
        "Add the block with `enforcement: opt`: sign-in, with gates only where the model writes them.",
      ),
      {
        summary: "Drop `auth: required`: every caller is served without sign-in.",
        patch: {
          op: "replace",
          target,
          source: cutOut(node.$cstNode.text, word.offset - base, value.end - base),
        },
      },
    ],
  };
}

/** Write the `ui:` clause that binds every api the hosted ui names, in place of
 *  the mount the deployable has (`ui: Web`, `ui: Web { … }`, `hosts: Web`). */
function unboundApiFix(
  _d: Diagnostic,
  _doc: LangiumDocument,
  node: AstNode,
): JsonFixHint | undefined {
  if (!isDeployable(node) || !node.$cstNode) return undefined;
  const binding = node.uiSugar ?? node.uiCompose;
  if (binding ? node.hosts.length > 0 : node.hosts.length !== 1) return undefined;
  const ui = binding ? binding.ref.ref : node.hosts[0]?.ref;
  const mount = binding?.$cstNode ?? GrammarUtils.findNodeForKeyword(node.$cstNode, "hosts");
  if (!ui || !mount) return undefined;
  const text = node.$cstNode.text;
  const clause = uiClauseFor(node, ui);
  const from = mount.offset - node.$cstNode.offset;
  // The mount as written, without its separating comma.
  const written = binding
    ? mount.text.replace(/\s*,$/, "")
    : (/^hosts\s*:\s*(\[[^\]]*\]|\w+)/.exec(text.slice(from))?.[0] ?? "");
  if (!written) return undefined;
  const to = from + written.length;
  return replaceNode(node, text.slice(0, from) + clause + text.slice(to), `Write ${clause}.`);
}

/** True when a `header-end` insert is safe on this declaration.  The applier
 *  splices just before the opening `{`, and both aggregate and workflow put a
 *  TRAILING clause there that must stay last — the aggregate's `is` / `has`
 *  header, the workflow's `transactional` / `requires <expr>`.  With one of
 *  those present the insert would land after it and no longer parse, so no fix
 *  is offered. */
function headerInsertSafe(decl: Aggregate | Workflow): boolean {
  if (isAggregate(decl)) return decl.header === undefined;
  return !decl.transactional && decl.gate === undefined;
}

/** Splice `text` into the ui that holds `call` at absolute offset `at`, as a `replace` of the ui. */
function spliceUi(
  call: MacroCall,
  at: number,
  text: string,
  summary: string,
): JsonFixHint | undefined {
  const ui = AstUtils.getContainerOfType(call, isUi);
  const cst = ui?.$cstNode;
  if (!ui || !cst) return undefined;
  const rel = at - cst.offset;
  if (rel < 0 || rel > cst.text.length) return undefined;
  return replaceNode(ui, cst.text.slice(0, rel) + text + cst.text.slice(rel), summary);
}

/** `loom.scaffold-api-required`: `api: [...]` naming the api that routes each scaffolded context
 *  (a `choose` when exactly one context has several).  The compiler only suggests it. */
function scaffoldApiRequiredFix(
  _d: Diagnostic,
  _doc: LangiumDocument,
  node: AstNode,
): JsonFixHint | undefined {
  const call = AstUtils.getContainerOfType(node, isMacroCall);
  const end = call?.$cstNode?.end;
  if (!call || end === undefined) return undefined;
  const root = AstUtils.findRootNode(call);
  const contexts = scaffoldedContexts(call);
  const chosen: string[] = [];
  let ambiguous: string[] | undefined;
  for (const ctx of contexts) {
    const apis = apisRouting(root, ctx).map((a) => a.name);
    if (apis.length === 0) return undefined;
    if (apis.length === 1) {
      if (!chosen.includes(apis[0]!)) chosen.push(apis[0]!);
    } else if (ambiguous === undefined) ambiguous = apis;
    else return undefined;
  }
  const insertion = (names: readonly string[]): string =>
    `${call.args.length > 0 ? ", " : ""}api: [${names.join(", ")}]`;
  const at = end - 1;
  if (!ambiguous) {
    if (chosen.length === 0) return undefined;
    return spliceUi(call, at, insertion(chosen), `Name the api: api: [${chosen.join(", ")}].`);
  }
  const options = ambiguous.flatMap((name) => {
    const names = [...chosen, name];
    const patch = spliceUi(call, at, insertion(names), `api: [${names.join(", ")}]`);
    return patch && "patch" in patch
      ? [{ summary: `api: [${names.join(", ")}]`, patch: patch.patch }]
      : [];
  });
  return options.length > 0
    ? { kind: "choose", summary: "Name the api that routes the scaffolded contexts.", options }
    : undefined;
}

/** `loom.scaffold-api-unrouted`: add to `api: [...]` the api that routes the context no listed api
 *  does (a `choose` when several do). */
function scaffoldApiUnroutedFix(
  _d: Diagnostic,
  _doc: LangiumDocument,
  node: AstNode,
): JsonFixHint | undefined {
  const call = AstUtils.getContainerOfType(node, isMacroCall);
  const list = call?.args.find((a) => a.name === "api")?.value;
  const listEnd = list && isMacroArgRefList(list) ? list.$cstNode?.end : undefined;
  if (!call || !list || !isMacroArgRefList(list) || listEnd === undefined) return undefined;
  const root = AstUtils.findRootNode(call);
  const listed = new Set(list.refs);
  const candidates = new Set<string>();
  for (const ctx of scaffoldedContexts(call)) {
    const routing = apisRouting(root, ctx).map((a) => a.name);
    if (routing.some((n) => listed.has(n))) continue;
    if (routing.length === 0) return undefined;
    for (const n of routing) candidates.add(n);
    if (routing.length > 1) {
      const options = routing.flatMap((name) => {
        const patch = spliceUi(call, listEnd - 1, `, ${name}`, `Add ${name} to api.`);
        return patch && "patch" in patch
          ? [{ summary: `Add ${name} to api`, patch: patch.patch }]
          : [];
      });
      return options.length > 0
        ? { kind: "choose", summary: "Add an api that routes the unrouted context.", options }
        : undefined;
    }
  }
  if (candidates.size === 0) return undefined;
  const names = [...candidates];
  return spliceUi(call, listEnd - 1, `, ${names.join(", ")}`, `Add ${names.join(", ")} to api.`);
}

type FixHintProvider = (
  d: Diagnostic,
  doc: LangiumDocument,
  node: AstNode,
) => JsonFixHint | undefined;

const PROVIDERS: Record<string, FixHintProvider> = {
  // `customer: Customer` → `customer: Customer id`
  // `lines: OrderLine[]`  → `lines: OrderLine id[]`
  // The " id" is inserted at the end of the offending type-name range, so the
  // `[]` collection suffix stays in the right place.
  "loom.bare-aggregate-in-type": (d, doc, node) => {
    const member = enclosingMember(node);
    const cst = member?.$cstNode;
    if (!member || !cst) return undefined;
    const target = addressOf(member);
    if (!target) return undefined;
    const insertAt = doc.textDocument.offsetAt(d.range.end) - cst.offset;
    if (insertAt < 0 || insertAt > cst.text.length) return undefined;
    const source = `${cst.text.slice(0, insertAt)} id${cst.text.slice(insertAt)}`;
    return {
      kind: "replace-text",
      summary: "Reference the aggregate by id.",
      patch: { op: "replace", target, source },
    };
  },

  // NOT PROVIDED — `loom.cross-aggregate-entity-part` (`line: Line` where the
  // part belongs to another aggregate → `line: <Owner> id`).  The diagnostic is
  // UNREACHABLE: `DddScopeProvider.localTypeScope` keeps a bare name in a type
  // position from resolving to an entity part of any OTHER aggregate (the
  // identity check `getContainerOfType(node, isAggregate) === aggregate`), so
  // such a reference fails LINKING and `checkTypeReferences` never sees a
  // resolved foreign part.  (The repo's own firing census agrees — the code sits
  // in `UNCOVERED` in test/system/diagnostic-firing-census.data.ts.)  A fix-hint
  // for a diagnostic nothing can raise is untestable, so it isn't written.

  // `derived display: string = …` on a value object → `display: string = …`.
  // `display`/`inspect` are reserved derived names meaningful only on
  // aggregates; on a VO they're rejected.  Dropping `derived` keeps the field
  // as an ordinary value-object property with its default (validates clean).
  "loom.reserved-derived-on-vo": (_d, _doc, node) => {
    const cst = node.$cstNode;
    if (!cst) return undefined;
    const source = cst.text.replace(/^derived\s+/, "");
    if (source === cst.text) return undefined; // no leading `derived` to drop
    return replaceNode(node, source, "Drop 'derived' — keep it as a value-object field.");
  },

  // `apply(e: Placed) { … }` on a state-truth aggregate → add `persistedAs:
  // eventLog` to the header, the repair the message states.  Only when the
  // aggregate declares no `persistedAs` of its own (otherwise the clause would
  // be duplicated rather than corrected).  NOTE the `#ir` twin of this code is
  // raised by the IR validator, which never reaches a fix-hint provider.
  "loom.applier-on-non-event-sourced": (_d, _doc, node) => {
    const agg = AstUtils.getContainerOfType(node, isAggregate);
    if (!agg || agg.persistedAs || !headerInsertSafe(agg)) return undefined;
    return headerInsert(agg, "persistedAs: eventLog", "Make the aggregate event-sourced.");
  },

  // The workflow twin: `apply(...)` in a workflow that isn't event-sourced →
  // add the marker to the workflow header.
  "loom.workflow-applier-on-non-event-sourced": (_d, _doc, node) => {
    const wf = AstUtils.getContainerOfType(node, isWorkflow);
    if (!wf || wf.eventSourced || !headerInsertSafe(wf)) return undefined;
    return headerInsert(wf, "persistedAs: eventLog", "Make the workflow event-sourced.");
  },

  // `token status: Status?` → `token status: Status`.  A `token` field is
  // echoed by the client on every update to identify the target / detect
  // concurrency conflicts; a nullable token can't serve that role.  The repair
  // is unambiguous — drop the optional `?` — so it's the same "remove the
  // rejected marker" shape as `reserved-derived-on-vo`.
  "loom.token-nullable": (_d, _doc, node) => {
    const prop = addressableProperty(node);
    const source = prop ? withoutTypeOptional(prop) : undefined;
    if (!prop || source === undefined) return undefined;
    return replaceNode(prop, source, "Drop '?' — a token field must be non-optional.");
  },

  // `lines: Line[]?` on an entity-containing field → `lines: Line[]`.  An
  // empty collection already encodes absence, so the `?` is the rejected
  // marker; identical splice to `token-nullable`.
  "loom.entity-field-optional-collection": (_d, _doc, node) => {
    const prop = addressableProperty(node);
    const source = prop ? withoutTypeOptional(prop) : undefined;
    if (!prop || source === undefined) return undefined;
    return replaceNode(prop, source, "Drop '?' — an empty collection already encodes absence.");
  },

  // A value-property modifier on an entity-containing field (`provenanced
  // line: Line`, `line: Line = …`, `line: Line check …`) doesn't apply → drop
  // it.  The diagnostic's range is the offending modifier, so the splice window
  // is the flagged region itself — EXCEPT for the two clauses whose range covers
  // only their expression: `= <default>` and `check [name:] <expr>`, where
  // the leading keyword and rule name must go too or the
  // remainder doesn't parse.
  "loom.entity-field-modifier": (d, doc, node) => {
    const prop = addressableProperty(node);
    const base = prop?.$cstNode?.offset;
    if (!prop || base === undefined) return undefined;
    const r = flagged(d, doc, prop);
    if (!r || r.start === r.end) return undefined;
    let { start } = r;
    const { end } = r;
    const before = r.text.slice(0, start);
    const relOf = (n: { $cstNode?: { offset: number } } | undefined): number | undefined =>
      n?.$cstNode ? n.$cstNode.offset - base : undefined;
    if (relOf(prop.check) === start) {
      const kw = /\bcheck\s*(?:[A-Za-z_]\w*\s*:\s*)?$/.exec(before);
      if (!kw) return undefined;
      start = kw.index;
    } else if (relOf(prop.default) === start) {
      const eq = /=\s*$/.exec(before);
      if (!eq) return undefined;
      start = eq.index;
    }
    return replaceNode(
      prop,
      cutOut(r.text, start, end),
      "Drop the modifier — it doesn't apply to an entity-containing field.",
    );
  },

  // A `test` nested in its subject already targets it, so the `for <X>` head is
  // redundant → drop it.  The diagnostic's range is the `for` TARGET (the ref
  // text), so the cut extends back over the `for` keyword.  One provider for
  // both message variants (they attach to the same node + property) — but only
  // the subject-nested variant is addressable: a context-nested `test` is not in
  // `indexTargets`' address space, so no hint is offered there.
  "loom.test-redundant-for": (d, doc, node) => {
    const test = AstUtils.getContainerOfType(node, isTestBlock);
    if (!test) return undefined;
    const owner = test.$container;
    if (!isAggregate(owner) && !isValueObject(owner)) return undefined;
    const r = flagged(d, doc, test);
    if (!r || r.start === r.end) return undefined;
    const kw = /\bfor\s+$/.exec(r.text.slice(0, r.start));
    if (!kw) return undefined;
    return replaceNode(
      test,
      cutOut(r.text, kw.index, r.end),
      "Drop the redundant 'for' head — the test already belongs to its subject.",
    );
  },

  // NOT PROVIDED — `loom.tenancy-registry-marked` (the tenancy registry must not
  // carry `tenantOwned` → drop the marker).  It is raised by an IR check
  // (src/ir/validate/checks/tenancy-checks.ts) and IR diagnostics never reach a
  // provider: `irDiagnosticToJson` has no CST, no AST node, and no range to
  // splice against.  Providing it means first moving (or mirroring) the check
  // into the AST layer — a language change, not a hint.

  // NOT PROVIDED — `loom.bindable-input-value-arg` (`Field { value: x }` →
  // `bind: x`).  The repair is unambiguous, but a `page` is a `ui` MEMBER, and
  // `indexTargets` (src/language/model-patch.ts) indexes only system/context
  // declarations plus aggregate/value-object members: nothing under a `ui {…}`
  // block is addressable, so neither the offending builder entry NOR any
  // enclosing node (page, component, ui) can be a patch target.  It becomes
  // provideable when the address space grows a page/ui arm — not before.

  // A hosted context with no response records → `has handlers` on its header,
  // which writes them.
  "loom.hosted-context-without-records": (_d, _doc, node) => {
    const cst = node.$cstNode;
    if (!isBoundedContext(node) || !cst) return undefined;
    const items = node.header?.items ?? [];
    const last = items[items.length - 1];
    const word = last && [...items].reverse().find((i) => i.word)?.word;
    const end = node.header?.$cstNode?.end;
    const at =
      end !== undefined
        ? end - cst.offset
        : cst.text.slice(0, cst.text.indexOf("{")).trimEnd().length;
    const clause = !last ? " has handlers" : word === "has" ? ", handlers" : ", has handlers";
    const source = cst.text.slice(0, at) + clause + cst.text.slice(at);
    return replaceNode(node, source, "Write the records and their handlers: `has handlers`.");
  },

  // `Field { value: draft }` → `Field { bind: draft }`.  A bindable input binds
  // to page state through `bind:`; `value:` is the React habit, and the walker
  // silently drops it — the input renders uncontrolled and no state wires up.
  // The diagnostic points at the argument NAME, so the repair is a one-token
  // swap inside whatever page or component encloses it.
  //
  // This is the first repair offered for a diagnostic raised inside a `ui`.  It
  // could not be offered before — not because the swap was unclear, but because
  // nothing in the ui subtree HAD an address to patch: a page under an area
  // carried no qualifying segments at all.
  "loom.bindable-input-value-arg": (d, doc, node) => {
    const host = enclosingMember(node);
    if (!host) return undefined;
    const r = flagged(d, doc, host);
    if (!r || r.start === r.end) return undefined;
    if (r.text.slice(r.start, r.end) !== "value") return undefined;
    const source = `${r.text.slice(0, r.start)}bind${r.text.slice(r.end)}`;
    return replaceNode(host, source, "Bind to page state — write 'bind:'.");
  },

  // `Table { rows: rows, … }` over a paged read → the paged form (page state,
  // the read fed by it, the pager's props), written into the page or component.
  "loom.table-paged-read": (_d, _doc, node) => {
    const table = AstUtils.getContainerOfType(node, isBuilderCall);
    const site = table && unpagedTable(table);
    const edits = site && pagedFormEdits(site);
    const host = enclosingMember(node);
    if (!edits || !host?.$cstNode) return undefined;
    const source = applyPagedForm(host.$cstNode.text, host.$cstNode.offset, edits);
    return replaceNode(host, source, "Page the table: every row can be reached.");
  },

  // `to: "/orders"` → the typed link to the page with that route.
  "loom.link-path-string": (d, doc, node) => {
    const link = (d.data as { suggestion?: unknown } | undefined)?.suggestion;
    const host = enclosingMember(node);
    if (typeof link !== "string" || !host) return undefined;
    const r = flagged(d, doc, host);
    if (!r || r.start === r.end) return undefined;
    const source = `${r.text.slice(0, r.start)}${link}${r.text.slice(r.end)}`;
    return replaceNode(host, source, `Link to the page: \`${link}\`.`);
  },

  // A bare name that resolves to nothing, where the validator already computed
  // a did-you-mean candidate and handed it over on the diagnostic's `data`
  // channel → swap the typo for the suggestion.
  //
  // Reaches page actions, workflow handlers, and value-object members too, now
  // that the address space qualifies them (it once stopped at an aggregate).
  "loom.unknown-name": (d, doc, node) => {
    const suggestion = (d.data as { suggestion?: unknown } | undefined)?.suggestion;
    if (typeof suggestion !== "string" || suggestion === "") return undefined;
    const member = enclosingMember(node);
    if (!member) return undefined;
    const r = flagged(d, doc, member);
    if (!r || r.start === r.end) return undefined;
    const source = `${r.text.slice(0, r.start)}${suggestion}${r.text.slice(r.end)}`;
    return replaceNode(member, source, `Did you mean '${suggestion}'?`);
  },

  // A frontend deployable (react/svelte/vue/angular) with no `ui:` binding →
  // append `ui: <UiName>`.  The deployable body's post-`platform` clauses are
  // order-independent, so the generic `add` op (append before `}`) is valid —
  // the previous "positional, can't auto-fix" note was stale.  One provider,
  // shared across the four per-platform codes.
  "loom.ui-binding-missing": unboundApiFix,
  "loom.web-deployable-missing-ui": missingUiFix,

  // A `scaffold(...)` on the reference pair that names no api, or whose listed apis route none of
  // an aggregate's context: `api: [...]` gains the api(s) that route the scaffolded contexts.
  "loom.scaffold-api-required": scaffoldApiRequiredFix,
  "loom.scaffold-api-unrouted": scaffoldApiUnroutedFix,

  "loom.auth-block-required": authBlockFix,

  // A leading body `requires` run → header clauses, one per statement, in
  // order (`requires a requires b`): each clause lowers to the same leading
  // `requires` it was.  Placed before `when` and, on an extern handler whose
  // body held only its gates, before `extern` (the body becomes `;`).  A
  // `requires` past the leading run has no header spelling that keeps its
  // meaning, so it gets no fix.
  "loom.requires-in-body": (_d, _doc, node) => {
    if (!isRequiresStmt(node)) return undefined;
    const decl = node.$container as AstNode & { body?: Statement[]; extern?: boolean };
    const body = decl.body;
    if (!Array.isArray(body) || !decl.$cstNode) return undefined;
    let lead = 0;
    while (lead < body.length && isRequiresStmt(body[lead])) lead++;
    if (body.indexOf(node) < 0 || body.indexOf(node) >= lead) return undefined;
    const base = decl.$cstNode.offset;
    const text = decl.$cstNode.text;
    const own = (w: string) => GrammarUtils.findNodeForKeyword(decl.$cstNode, w);
    const clauses = body
      .slice(0, lead)
      .map((r) => ` requires ${(r as RequiresStmt).expr.$cstNode?.text ?? ""}`)
      .join("");
    const open = own("{");
    let next: string;
    if (decl.extern && lead === body.length && own("extern") && open) {
      const at = own("extern")!.offset - base;
      const brace = text.slice(0, open.offset - base).trimEnd().length;
      next = `${text.slice(0, at).trimEnd()}${clauses} ${text.slice(at, brace)};`;
    } else {
      const at = (own("when") ?? open)?.offset;
      if (at === undefined) return undefined;
      const cut = text.slice(0, at - base).trimEnd().length;
      let rest = text.slice(at - base);
      // drop the moved statements, each with its line
      for (const r of body.slice(0, lead).reverse()) {
        const cst = r.$cstNode;
        if (!cst) return undefined;
        const s0 = cst.offset - at;
        const e0 = cst.end - at;
        const lineStart = rest.lastIndexOf("\n", s0 - 1) + 1;
        const wholeLine = /^[ \t]*$/.test(rest.slice(lineStart, s0)) && rest[e0] === "\n";
        rest = wholeLine ? rest.slice(0, lineStart) + rest.slice(e0 + 1) : cutOut(rest, s0, e0);
      }
      next = `${text.slice(0, cut)}${clauses} ${rest}`;
    }
    const host = enclosingMember(decl);
    if (!host?.$cstNode) return undefined;
    const h = host.$cstNode;
    const source =
      h.text.slice(0, base - h.offset) + next + h.text.slice(base - h.offset + text.length);
    return replaceNode(host, source, "Move the gate into the declaration header.");
  },
};

/** Every `loom.*` code that carries a repair.  Exported so the coverage ratchet
 *  (`test/language/fix-hint-coverage.test.ts`) can check the registry against
 *  the wording catalog — a provider keyed to a code nothing emits is a fix no
 *  user can reach, which is exactly how the editor shipped a dead quick fix for
 *  `loom.framework-mismatch` through every green run. */
export const FIX_HINT_CODES: readonly string[] = Object.keys(PROVIDERS);

/**
 * Build a fix-hint for a CST-backed diagnostic, or `undefined` when no provider
 * is registered for its code (fixHints are optional — contract §3.3).
 */
export function fixHintFor(
  d: Diagnostic,
  doc: LangiumDocument,
  node: AstNode,
): JsonFixHint | undefined {
  const code = typeof d.code === "string" ? d.code : undefined;
  return code ? PROVIDERS[code]?.(d, doc, node) : undefined;
}
