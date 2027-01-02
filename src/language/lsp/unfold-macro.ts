// Unfold a `with X(...)` macro call into its expanded source.
//
// Unfold is **one level only**: when the macro composes child macros
// via `invokeMacro` (e.g. a context `softDelete` runs the aggregate one on
// the context and `softDeletable` on each child aggregate), those
// children are NOT executed.  Instead, each `invokeMacro` call
// becomes a `with <child>(...)` clause on its target.  The user can
// drill further by unfolding those children too.
//
// Computes a workspace edit that:
//   1. Invokes the macro's `expand()` against its host.
//   2. Records every `invokeMacro(child, { target })` call without
//      executing the child — these become `with child` clause edits
//      on the target.
//   3. Groups the macro's directly-returned nodes by destination
//      (only the host for normal macros; descendants too if a future
//      macro emits direct cross-level nodes without invokeMacro).
//   4. Prints each direct-node group through the structural printer
//      and inserts the text into the right host's body, just before
//      the closing `}`.
//   5. Rewrites the host's `with X, Y, Z` clause atomically: removes
//      the unfolded call, splices in any new `with child` entries
//      from invocations targeting the host, strips the whole clause
//      if empty.
//
// Macros become demonstrably sugar — any user can unfold and edit
// the result without reading the macro source.  Combined with the
// structural printer roundtrip guarantees from the print-roundtrip
// test, the unfolded output re-parses to a working program.

import { type AstNode, AstUtils, CstUtils, type LangiumDocument } from "langium";
import type { TextEdit } from "vscode-languageserver";
import type { FieldsCall, MacroDefinition, OriginToken } from "../../macros/api/define.js";
import {
  _withOrigin,
  assignStmt,
  cloneTypeRef,
  nameRef,
  param,
  requestFieldsBeyond,
} from "../../macros/api/factories.js";
import { area } from "../../macros/api/ui-factories.js";
import { asBefore, macroFacts, resolveMacroArgs, unfoldTargets } from "../../macros/expander.js";
import { builtinCapabilities } from "../../macros/prelude.js";
import { lookupMacro } from "../../macros/registry.js";
import { writtenNames } from "../../macros/stdlib/scaffold/_list-filters.js";
import { NAME_BOUND_CAPABILITIES } from "../../util/name-bound-capabilities.js";
import { inLanguageOf } from "../../util/naming.js";
import { observesReads } from "../../util/observe-ambient.js";
import { macroCreateNarrows, PRINCIPAL_REF_MARK } from "../../util/principal.js";
import { renderHeader, wordedCalls } from "../decl-header.js";
import {
  type Aggregate,
  type Api,
  type Area,
  type BoundedContext,
  type Capability,
  type Create,
  type DeclHeader,
  type HeaderItem,
  isAggregate,
  isAppliedCapability,
  isBoundedContext,
  isCapability,
  isCreate,
  isMacroCall,
  isObserveDecl,
  isRepository,
  isTypeAtom,
  isTypeRef,
  type MacroArg,
  type MacroArgCall,
  type MacroCall,
  type Model,
  type Page,
  type TypeRef,
  type Ui,
} from "../generated/ast.js";
import { projectLanguage } from "../language-terms.js";
import { type PageMacroSite, pageMacroSites } from "../page-macro-sites.js";
import { atColumn, joinDecls, printExpr, printStructural } from "../print/index.js";

/** A declaration whose macros unfold. */
type MacroHost = Aggregate | Api | Ui | BoundedContext;

const DEST_PROP = "$destination" as const;
/** The transient key the expander's `ExpandContext.sibling` sets; the unfold's
 *  own `sibling` sets the same one. */
const SIBLING_PROP = "$sibling" as const;

/** Result of unfolding a macro call.  Returns the set of text
 * edits needed to apply the unfold, plus a human-readable title
 * (used as the code-action label). */
export interface UnfoldResult {
  title: string;
  edits: TextEdit[];
}

/** A call that unfold leaves alone, because the written text would mean something
 *  else, and why. */
export interface UnfoldRefusal {
  title: string;
  refused: string;
}

/** Unfold `searchFields(of: Task)` or `filterFields(of: Task)` in the header of a context:
 *  the fields it stands for, as a written list. */
export function unfoldFieldList(
  document: LangiumDocument,
  value: MacroArgCall,
): UnfoldResult | UnfoldRefusal | undefined {
  const call = AstUtils.getContainerOfType(value.$container, isMacroCall);
  const host = call && findCallHost(call);
  const macro = call && lookupMacro(call.name, "context");
  if (!host || !isBoundedContext(host) || !macro || !value.$cstNode) return undefined;
  const title = `Unfold macro '${value.name}'`;
  const args = bindArgsForUnfold(document, macro, call);
  const agg = args.of as Aggregate | undefined;
  if (!agg)
    return {
      title,
      refused: `'${value.name}()' stands for the fields of each aggregate of '${host.name}'. Unfold '${call.name}' first.`,
    };
  const arg = (value.$container as MacroArg).name;
  const given = args[arg] as FieldsCall | undefined;
  if ((arg !== "search" && arg !== "filters") || given?.macro !== value.name) return undefined;
  const names = asBefore(call, () => writtenNames(agg, arg, args));
  if (names.length > 0)
    return { title, edits: [{ range: value.$cstNode.range, newText: `[${names.join(", ")}]` }] };
  const range = rangeWithComma(call, value.$container as MacroArg);
  return range && { title, edits: [{ range, newText: "" }] };
}

/** The text of the argument `arg` of `call` with the comma that joins it to its
 *  neighbour.  A list argument without fields is not written: an absent one means none. */
function rangeWithComma(call: MacroCall, arg: MacroArg): TextEdit["range"] | undefined {
  const i = call.args.indexOf(arg);
  const own = arg.$cstNode?.range;
  const before = call.args[i - 1]?.$cstNode?.range;
  const after = call.args[i + 1]?.$cstNode?.range;
  if (!own) return undefined;
  if (before) return { start: before.end, end: own.end };
  return after ? { start: own.start, end: after.start } : own;
}

/** Unfold a single MacroCall, returning the workspace edits that
 * realize the expansion.  Returns undefined if the macro can't be
 * unfolded (unknown name, target-kind mismatch, throwing expand,
 * etc.) — the caller should fall back to no action rather than
 * surfacing a broken refactor. */
export function unfoldMacro(
  document: LangiumDocument,
  call: MacroCall,
): UnfoldResult | UnfoldRefusal | undefined {
  // The macro runs again here, so it names things in the project's dictionary.
  return inLanguageOf(projectLanguage(call), () => unfoldMacroIn(document, call));
}

function unfoldMacroIn(
  document: LangiumDocument,
  call: MacroCall,
): UnfoldResult | UnfoldRefusal | undefined {
  const host = findCallHost(call);
  if (!host) return undefined;
  const hostKind = hostKindOf(host);
  if (!hostKind) return undefined;

  const macro = lookupMacro(call.name, hostKind);
  // No macro by this name — try a typed capability, mirroring the
  // expander's resolution order (`expandOneCall`: macro wins on a name
  // collision, capability is the fallback).
  if (!macro) return unfoldCapability(document, call, host, hostKind);
  if (macro.target !== hostKind) return undefined;
  if (macro.noUnfold) return { title: `Unfold macro '${call.name}'`, refused: macro.noUnfold };
  if (call.registry)
    return {
      title: `Unfold macro '${call.name}'`,
      refused: `'${call.name}(${call.registry})' names its tenancy, and the 'is tenantOwned' it writes cannot.`,
    };

  const model = document.parseResult?.value as Model | undefined;
  const args = bindArgsForUnfold(document, macro, call);
  const origin: OriginToken = {
    _kind: "macro-origin",
    macroName: call.name,
    callNode: call,
  };

  // A macro that is several smaller calls of itself unfolds into those.
  const smaller = asBefore(call, () =>
    macro.levels?.({ target: host as never, args: args as never }),
  );
  if (smaller && smaller.length > 0) {
    const calls = smaller.map((given) => ({
      word: "has" as const,
      text: renderMacroCallSyntax(call.name, given),
    }));
    const edit = buildHeaderEdit(document, host, call, calls);
    return edit && { title: `Unfold macro '${call.name}'`, edits: [edit] };
  }

  // Record `invokeMacro(child, { target })` calls instead of running
  // them.  Each recording becomes a `with child` clause on its target
  // — that's the one-level unfold semantics.
  const invocations: InvocationRecord[] = [];
  const invokeMacro = makeRecordingInvokeMacro(invocations);

  const facts = model ? macroFacts(host, model) : {};
  let produced: ReadonlyArray<unknown>;
  try {
    produced = asBefore(call, () =>
      _withOrigin(origin, () =>
        macro.expand({
          target: host as never,
          args: args as never,
          origin,
          invokeMacro,
          sibling: (node) => {
            (node as Record<string, unknown>)[SIBLING_PROP] = true;
            return node;
          },
          facts,
        }),
      ),
    );
  } catch {
    return undefined;
  }
  if (isAggregate(host) && !macroCreateNarrows(call.name))
    for (const node of produced.flat())
      if (isCreate(node) && !node.name) _withOrigin(origin, () => nameWholeRequest(host, node));
  // A sibling lands in the host aggregate's context, unless the context
  // already declares that name in source (a second unfold, or a hand-written
  // override, which the expander keeps over the splice).
  const siblingHost =
    isAggregate(host) && isBoundedContext(host.$container) ? host.$container : undefined;
  const authored = new Set(
    (siblingHost?.members ?? [])
      .filter((m) => (m as { $cstNode?: unknown }).$cstNode !== undefined)
      .map((m) => (m as { name?: string }).name)
      .filter((n): n is string => typeof n === "string"),
  );

  // Flatten one level, group directly-returned nodes by destination
  // AST node.  `invokeMacro` contributes none, so this map holds only the
  // macro's own direct emissions — e.g. `softDelete` returns one
  // `FilterDecl`.
  const byDest = new Map<object, unknown[]>();
  for (const item of produced) {
    const items = Array.isArray(item) ? item : [item];
    for (const node of items) {
      if (!node || typeof node !== "object") continue;
      const record = node as Record<string, unknown>;
      let dest = (record[DEST_PROP] as object) ?? host;
      if (record[SIBLING_PROP] === true) {
        delete record[SIBLING_PROP];
        if (!siblingHost) return undefined;
        if (authored.has((node as { name?: string }).name ?? "")) continue;
        dest = siblingHost;
      }
      let bucket = byDest.get(dest);
      if (!bucket) {
        bucket = [];
        byDest.set(dest, bucket);
      }
      bucket.push(node);
    }
  }

  // A capability application the macro emitted (`applyCapability`) is an `is`
  // item of the destination's header, not a body member.
  const additionsByTarget = new Map<object, HeaderEntry[]>();
  const addItem = (target: object, item: HeaderEntry): void => {
    const list = additionsByTarget.get(target) ?? [];
    list.push(item);
    additionsByTarget.set(target, list);
  };
  for (const [dest, nodes] of byDest) {
    // A repository has no source spelling: the expander supplies it again for
    // the aggregate beside it.
    const members = nodes.filter((n) => !isAppliedCapability(n) && !isRepository(n));
    for (const n of nodes)
      if (isAppliedCapability(n) && n.cap && !hasCapabilityItem(dest, n.cap))
        addItem(dest, { word: "is", text: n.cap });
    if (members.length === 0) byDest.delete(dest);
    else byDest.set(dest, members);
  }

  for (const nodes of byDest.values()) spellPrincipalId(nodes, facts.userIdType);

  // What the author declares stands, as in the expansion.
  const edits: TextEdit[] = [];
  for (const [host, produced] of byDest) {
    for (const [dest, nodes] of unfoldTargets(host, produced)) {
      const insertEdit = buildInsertEdit(document, dest, nodes);
      if (insertEdit) edits.push(insertEdit);
    }
  }

  // Group the header additions by target so every addition to the same
  // target produces a single edit (rather than colliding zero-width inserts
  // at the same offset).
  for (const r of invocations) {
    addItem(r.target, { word: "has", text: renderMacroCallSyntax(r.childName, r.args) });
  }

  // Host-header edit: rewrite the host's header atomically as (existing
  // items minus the one being unfolded) plus (new items targeting host).
  // Doing this as one replace avoids the comma-collision bug that would
  // happen if we appended `, child` and then separately removed the macro
  // call when it was the sole item in the header.
  // A marker macro keeps its `has`: the host's capability tag is what
  // downstream gates key on, and the authored members win over a re-expansion
  // by name.  With nothing left to eject there is nothing to offer.
  if (macro.marker) {
    if (edits.length === 0) return undefined;
    const added = additionsByTarget.get(host) ?? [];
    const edit = added.length > 0 ? buildHeaderEdit(document, host, undefined, added) : undefined;
    if (edit) edits.push(edit);
  } else {
    const hostHeaderEdit = buildHeaderEdit(document, host, call, additionsByTarget.get(host) ?? []);
    if (hostHeaderEdit) edits.push(hostHeaderEdit);
  }

  // Non-host targets (e.g. child aggregates for a context `softDelete`) get
  // their header items added via the simpler path — they aren't entangled
  // with the call-removal logic above.
  for (const [target, added] of additionsByTarget) {
    if (target === host) continue;
    const edit = buildHeaderEdit(document, target, undefined, added);
    if (edit) edits.push(edit);
  }

  return { title: `Unfold macro '${call.name}'`, edits };
}

/** Name in a macro's canonical create the fields its request carries and it does not
 *  (`requestFieldsBeyond`): written out, the parameter list is the request. */
function nameWholeRequest(host: Aggregate, create: Create): void {
  for (const f of requestFieldsBeyond(host, create)) {
    if (!f.type) continue;
    create.params.push(param(f.name, cloneTypeRef(f.type)));
    create.body.push(assignStmt(f.name, nameRef(f.name)));
  }
}

/** Unfold a typed-capability application (`is tenantOwned` /
 * `is timestamped, attributed` — typed-capabilities.md) into its member source: the
 * capability's fields / filter / stamp members are printed into the
 * implementing aggregate's body and the name is removed from the `with`
 * clause.  Mirrors the expander's `expandCapability` semantics:
 *
 *   - aggregate host — splice into that aggregate;
 *   - context host — splice an independent copy into EVERY aggregate in
 *     the context (the `*ByDefault` fan-out);
 *   - ui host — never (a capability is a pure mixin, not a UI concern).
 *
 * Resolution mirrors the expander's inventory: a user-declared
 * `capability <name>` in THIS document wins over the built-in prelude
 * (`builtinCapabilities()`).  Deliberately minimal vs the expander:
 * sibling-document capability declarations and the override-by-name
 * member merge are not replicated here — the printed members land
 * verbatim and any collision surfaces as an ordinary validator
 * diagnostic on the unfolded source.
 *
 * A capability is not a one-shot macro: the aggregate keeps its NAME as a tag,
 * which unfolding drops.  So one the compiler asks for by name
 * (`NAME_BOUND_CAPABILITIES`) is refused, and so is one an `ignoring <cap>` clause
 * of the document names (`loom.filter-bypass-unknown-capability`).
 * (an `is <cap>` application re-applies the capability, so it cannot stand in
 * for the tag.) */
function unfoldCapability(
  document: LangiumDocument,
  call: MacroCall,
  host: MacroHost,
  hostKind: "aggregate" | "api" | "ui" | "context",
): UnfoldResult | UnfoldRefusal | undefined {
  if (hostKind === "ui" || hostKind === "api") return undefined;
  const cap = resolveCapabilityForUnfold(document, call.name);
  if (!cap) return undefined;
  const title = `Unfold capability '${call.name}'`;
  const known = NAME_BOUND_CAPABILITIES[call.name];
  if (known !== undefined)
    return {
      title,
      refused: `Loom knows ${known} by the name '${call.name}'. Its members written out would not say it.`,
    };
  if (capabilityNameIsReferenced(document, call.name))
    return {
      title,
      refused: `An 'ignoring ${call.name}' in this file names the capability, and would name nothing without it.`,
    };
  const members = [...(cap.members ?? [])];
  if (members.length === 0) return undefined;
  const targets: Aggregate[] =
    hostKind === "aggregate"
      ? [host as Aggregate]
      : ((host as BoundedContext).members ?? []).filter(isAggregate);
  if (targets.length === 0) return undefined;
  // A context keeps an observer of its reads for itself, once, as the expander does.
  const onContext = (m: AstNode): boolean =>
    hostKind === "context" && isObserveDecl(m) && observesReads(m.events);
  const model = document.parseResult?.value as Model | undefined;
  const userIdType = model ? macroFacts(host, model).userIdType : undefined;
  const written = (of: readonly AstNode[]) => {
    const own = of.map((m) =>
      AstUtils.copyAstNode(m, (_node, _property, _refNode, $refText) => ({
        $refText,
        ref: undefined,
      })),
    );
    spellPrincipalId(own, userIdType);
    return own;
  };
  const edits: TextEdit[] = [];
  const insert = (target: object, of: readonly AstNode[]): void => {
    const insertEdit = of.length > 0 && buildInsertEdit(document, target, written(of));
    if (insertEdit) edits.push(insertEdit);
  };
  insert(host, members.filter(onContext));
  for (const target of targets)
    insert(
      target,
      members.filter((m) => !onContext(m)),
    );
  if (edits.length === 0) return undefined;
  const clauseEdit = buildHeaderEdit(document, host, call, []);
  if (clauseEdit) edits.push(clauseEdit);
  return { title, edits };
}

/** Writes the principal's own id type (`user { id: string }`) where a capability says
 *  `User id`: in source that names an aggregate `User`. */
function spellPrincipalId(nodes: readonly unknown[], id: TypeRef | undefined): void {
  if (!id) return;
  for (const node of nodes)
    for (const at of AstUtils.streamAst(node as AstNode))
      if ((isTypeRef(at) || isTypeAtom(at)) && PRINCIPAL_REF_MARK in at.base)
        at.base = cloneTypeRef(id).base;
}

/** Does the header of `target` already say `is <cap>`? */
function hasCapabilityItem(target: object, cap: string): boolean {
  return wordedCalls((target as { header?: DeclHeader }).header).some(
    ({ word, call }) => word === "is" && call.name === cap,
  );
}

/** True when any `ignoring <name>` clause in the document is keyed on the
 * capability `name`. */
function capabilityNameIsReferenced(document: LangiumDocument, name: string): boolean {
  const model = document.parseResult?.value as Model | undefined;
  if (!model) return false;
  for (const node of AstUtils.streamAllContents(model)) {
    const bypass = (node as { bypass?: unknown }).bypass;
    if (Array.isArray(bypass) && bypass.includes(name)) return true;
  }
  return false;
}

/** Resolve a capability name the way the expander's inventory does:
 * a `capability <name>` declared in this document wins; the built-in
 * prelude (`timestamped` / `attributed` / `softDeletable` / `tenantOwned`) is the
 * fallback default. */
function resolveCapabilityForUnfold(
  document: LangiumDocument,
  name: string,
): Capability | undefined {
  const model = document.parseResult?.value as Model | undefined;
  if (model) {
    for (const node of AstUtils.streamAllContents(model)) {
      if (isCapability(node) && node.name === name) return node;
    }
  }
  return builtinCapabilities().get(name);
}

/** Recording of a single `invokeMacro(...)` call made by the macro
 * being unfolded.  Translated into a `with <childName>(...)` clause
 * on the target during edit generation. */
interface InvocationRecord {
  childName: string;
  target: object;
  args?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function findCallHost(call: MacroCall): MacroHost | undefined {
  const item = call.$container as HeaderItem | undefined;
  const header = item?.$container as DeclHeader | undefined;
  return header?.$container as MacroHost | undefined;
}

function hostKindOf(host: MacroHost): "aggregate" | "api" | "ui" | "context" | undefined {
  if (host.$type === "Api") return "api";
  if (host.$type === "Aggregate") return "aggregate";
  if (host.$type === "Ui") return "ui";
  if (host.$type === "BoundedContext") return "context";
  return undefined;
}

/** Resolve the macro call's args against the document model, using
 * the same coercion logic the runtime expander uses but silently
 * (no diagnostics recorded).  Falls back to an empty args record if
 * the call's args don't bind — unfold then runs with macro defaults,
 * which is still useful for the common no-arg case. */
function bindArgsForUnfold(
  document: LangiumDocument,
  macro: MacroDefinition,
  call: MacroCall,
): Record<string, unknown> {
  const model = document.parseResult?.value as Model | undefined;
  if (!model) return {};
  return resolveMacroArgs(macro, call, model) ?? {};
}

/** Recording `invokeMacro` — appends the call to a shared list and
 * returns `[]` so the composer's `.flatMap(...)` / spread patterns
 * yield no nodes for the splice path.  The recorded calls drive
 * `with <child>(...)` insertions on the targets in a separate pass. */
function makeRecordingInvokeMacro(records: InvocationRecord[]) {
  return (
    childName: string,
    opts: { target: object; args?: Record<string, unknown> },
  ): unknown[] => {
    records.push({ childName, target: opts.target, args: opts.args });
    return [];
  };
}

/** Build a TextEdit that inserts the printed `nodes` just before
 * the closing `}` of `target`'s body block.  Handles two shapes:
 *
 *   1. Closing brace on its own line (own-line `}` — the common
 *      multi-line block shape): insert the members at the start of
 *      the brace's line, indented one level deeper than the brace.
 *
 *   2. Closing brace shares its line with other content (e.g. an
 *      empty `{ }` body or a single-line block): insert immediately
 *      before the `}`, surrounded by newlines so the `}` ends up on
 *      its own line at the original indent.
 *
 * Returns undefined if the target's CST node can't be located. */
function buildInsertEdit(
  document: LangiumDocument,
  target: object,
  nodes: unknown[],
): TextEdit | undefined {
  const cst = (
    target as { $cstNode?: { range: { start: unknown; end: { line: number; character: number } } } }
  ).$cstNode;
  if (!cst) return undefined;
  const text = document.textDocument.getText();
  const endOffset = document.textDocument.offsetAt(cst.range.end);
  const printed = (column: number): string[] =>
    atColumn(column, () => nodes.map((n) => printStructural(n as never)));
  const startOffset = document.textDocument.offsetAt(cst.range.start as never);
  const opened = findBodyBrace(text, startOffset);
  if (opened < 0 || opened >= endOffset) {
    // `api SalesApi has routes(of: Sales)`: no body yet.
    const column = (cst.range.start as { character: number }).character;
    const inner = " ".repeat(column + 2);
    const body = indent(joinDecls(printed(inner.length)), inner);
    return {
      range: { start: cst.range.end as never, end: cst.range.end as never },
      newText: ` {\n${body}\n${" ".repeat(column)}}`,
    };
  }
  // Walk back to find the closing brace.
  let braceOffset = endOffset - 1;
  while (braceOffset > 0 && text[braceOffset] !== "}") braceOffset--;
  if (text[braceOffset] !== "}") return undefined;
  const bracePos = document.textDocument.positionAt(braceOffset);

  // Inspect the line containing the brace: is it whitespace-only
  // before the brace (own-line case) or does it share with content
  // (inline case)?  The base indent is the leading whitespace of
  // the line; new members get N+2 columns.
  const lineStartOffset = document.textDocument.offsetAt({
    line: bracePos.line,
    character: 0,
  });
  let preBraceContent = false;
  let baseCol = 0;
  for (let i = lineStartOffset; i < braceOffset; i++) {
    if (text[i] === " " || text[i] === "\t") continue;
    preBraceContent = true;
    break;
  }
  if (!preBraceContent) {
    // Own-line brace — count leading whitespace.
    while (
      lineStartOffset + baseCol < braceOffset &&
      (text[lineStartOffset + baseCol] === " " || text[lineStartOffset + baseCol] === "\t")
    ) {
      baseCol++;
    }
  } else {
    // Inline brace — recover the host's indent from its own start
    // column (or fall back to 0 for top-level blocks).
    baseCol = (cst.range.start as { line: number; character: number }).character ?? 0;
  }
  const memberIndent = " ".repeat(baseCol + 2);
  const baseIndent = " ".repeat(baseCol);
  // `joinDecls` blank-line-separates multi-line members the way hand-written
  // `.ddd` does — ejecting a whole scaffolded `ui` inserts five to seven pages,
  // and a bare `\n` join runs them together as one wall.
  //
  // `atColumn(memberIndent.length, …)` tells the printers where this text will
  // actually land, so the shared line-width budget accounts for the indent the
  // splice adds.  Without it a widget call measured at 95 columns lands at 105.
  const parts = printed(memberIndent.length);
  const members = indent(joinDecls(parts), memberIndent);
  const firstIsMultiline = (parts[0] ?? "").includes("\n");
  if (!preBraceContent) {
    // Own-line `}`: insert at line-start; the brace keeps its
    // existing leading whitespace and lands on the next line.  Separate the
    // insertion from the preceding member under the same rule `joinDecls`
    // applies between members — a blank line when either side is multi-line —
    // and never right after the block's own `{`, which would open the body
    // with a gap.
    const prev = precedingMember(text, lineStartOffset);
    const lead = prev === "{" || (!firstIsMultiline && prev === "one-line") ? "" : "\n";
    return {
      range: {
        start: { line: bracePos.line, character: 0 },
        end: { line: bracePos.line, character: 0 },
      },
      newText: `${lead}${members}\n`,
    };
  }
  // Inline `}` — the whole body sits on one line.  Splitting only at the brace
  // would strand the body's existing members up on the header line while every
  // inserted member lands indented below them:
  //
  //     aggregate Order { subject: string
  //       protected createdAt: datetime          ← inconsistent
  //     }
  //
  // So when the block opens and closes on the SAME line, reflow it: the
  // existing content moves down to member indent (as one line — its tokens are
  // never re-wrapped, only relocated), then the printed members, then the `}`
  // back at the host's indent.  For an empty `{ }` body this degenerates to the
  // plain split, without leaving the brace's space behind as trailing
  // whitespace.
  const openOffset = findBodyBrace(text, document.textDocument.offsetAt(cst.range.start as never));
  const openPos = openOffset >= 0 ? document.textDocument.positionAt(openOffset) : undefined;
  if (openPos && openPos.line === bracePos.line) {
    const existing = text.slice(openOffset + 1, braceOffset).trim();
    // The relocated content is one line, so `joinDecls`' rule reduces to "blank
    // line iff the first printed member is multi-line".
    const gap = firstIsMultiline ? "\n\n" : "\n";
    const body = existing ? `${memberIndent}${existing}${gap}${members}` : members;
    return {
      range: {
        start: document.textDocument.positionAt(openOffset + 1),
        end: bracePos,
      },
      newText: `\n${body}\n${baseIndent}`,
    };
  }
  // The body already spans lines and only the `}` shares one — split at the
  // brace, replacing the whitespace run before it so no trailing space is left.
  let wsStart = braceOffset;
  while (wsStart > 0 && (text[wsStart - 1] === " " || text[wsStart - 1] === "\t")) wsStart--;
  return {
    range: { start: document.textDocument.positionAt(wsStart), end: bracePos },
    newText: `\n${members}\n${baseIndent}`,
  };
}

/** Offset of the `{` that opens the declaration body starting at `startOffset`,
 *  or -1.  A declaration header (`aggregate X with m(a: b) `, `ui U `, …) never
 *  contains a brace, so the first one is the body opener. */
function findBodyBrace(text: string, startOffset: number): number {
  for (let i = startOffset; i < text.length; i++) {
    if (text[i] === "{") return i;
  }
  return -1;
}

/** Classify what sits immediately before `offset` in the block body:
 *  `"{"` — the block's own opening brace (the insertion is the first member),
 *  `"multi-line"` — a member whose last line is a closing brace, or a blank
 *  line already separating things, `"one-line"` — a plain single-line member. */
function precedingMember(text: string, offset: number): "{" | "one-line" | "multi-line" {
  let i = offset - 1;
  while (i >= 0 && /\s/.test(text[i]!)) i--;
  if (i < 0 || text[i] === "{") return "{";
  // A member that ends in `}` spanned lines (an operation, a nested block).
  return text[i] === "}" ? "multi-line" : "one-line";
}

/** One item of a declaration header as source text, under the word it is
 *  written with. */
interface HeaderEntry {
  word: "is" | "has";
  text: string;
}

/** Rewrite `target`'s header atomically: its existing items (source text kept
 * verbatim, so user-formatted args survive) minus `removed`, plus `added`,
 * printed in the canonical form — one `is` list, then one `has` list.  A header
 * left empty is removed along with its leading whitespace; a target with no
 * header gets one inserted before its body's `{`. */
function buildHeaderEdit(
  document: LangiumDocument,
  target: object,
  removed: MacroCall | undefined,
  added: HeaderEntry[],
): TextEdit | undefined {
  const text = document.textDocument.getText();
  const header = (target as { header?: DeclHeader }).header;
  const items: HeaderEntry[] = [];
  for (const { word, call: c } of wordedCalls(header)) {
    if (c === removed) continue;
    const cst = (c as { $cstNode?: { offset: number; end: number } }).$cstNode;
    if (!cst) continue;
    items.push({
      word,
      text: text.slice(cst.offset, cst.end),
    });
  }
  // A capability joins the header's `is` list, ahead of the macros.
  const firstMacro = items.findIndex((i) => i.word === "has");
  const caps = added.filter((i) => i.word === "is");
  items.splice(firstMacro === -1 ? items.length : firstMacro, 0, ...caps);
  items.push(...added.filter((i) => i.word !== "is"));
  const render = (): string => renderHeader(items);
  const headerCst = (
    header as
      | {
          $cstNode?: {
            range: {
              start: { line: number; character: number };
              end: { line: number; character: number };
            };
          };
        }
      | undefined
  )?.$cstNode;
  if (header && headerCst) {
    if (items.length === 0) {
      // Strip the header along with its leading whitespace.
      const startOff = document.textDocument.offsetAt(headerCst.range.start);
      let trimStart = startOff;
      while (trimStart > 0 && (text[trimStart - 1] === " " || text[trimStart - 1] === "\t")) {
        trimStart--;
      }
      return {
        range: { start: document.textDocument.positionAt(trimStart), end: headerCst.range.end },
        newText: "",
      };
    }
    return { range: headerCst.range, newText: render() };
  }
  if (items.length === 0) return undefined;
  const cst = (target as { $cstNode?: { range: { start: { line: number; character: number } } } })
    .$cstNode;
  if (!cst) return undefined;
  // The header goes immediately before the `{` that opens the body: walk
  // forward from the target's start to it, then back over trailing whitespace.
  const startOffset = document.textDocument.offsetAt(cst.range.start);
  const braceOffset = findBodyBrace(text, startOffset);
  if (braceOffset < 0) return undefined;
  let insertOffset = braceOffset;
  while (
    insertOffset > startOffset &&
    (text[insertOffset - 1] === " " || text[insertOffset - 1] === "\t")
  ) {
    insertOffset--;
  }
  const insertPos = document.textDocument.positionAt(insertOffset);
  return { range: { start: insertPos, end: insertPos }, newText: ` ${render()}` };
}

/** Render a macro call back to source syntax: `name` for no args,
 * `name(k: v, ...)` for args.  Mirrors the macro-call grammar in
 * `src/language/ddd.langium`. */
function renderMacroCallSyntax(name: string, args?: Record<string, unknown>): string {
  const entries = Object.entries(args ?? {}).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return name;
  const argSyntax = entries.map(([k, v]) => `${k}: ${renderArgValue(v)}`).join(", ");
  return `${name}(${argSyntax})`;
}

/** Render an arg value to its source-side representation.  Handles
 * the primitive shapes the grammar supports (string / bool / int /
 * ref / refList) plus resolved AST-node refs (which carry `.name`). */
function renderArgValue(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return `[${v.map(renderArgValue).join(", ")}]`;
  if (v && typeof v === "object" && "macro" in v) {
    const { macro, of, except } = v as FieldsCall;
    const args = [
      ...(of ? [`of: ${of}`] : []),
      ...(except.length > 0 ? [`except: [${except.join(", ")}]`] : []),
    ];
    return `${macro}(${args.join(", ")})`;
  }
  if (
    v &&
    typeof v === "object" &&
    "name" in v &&
    typeof (v as { name: unknown }).name === "string"
  ) {
    return (v as { name: string }).name;
  }
  return "?";
}

/** `text` with every line but the first indented by `prefix`. */
const indentRest = (text: string, prefix: string): string =>
  text.replace(/\n(?=.|$)/g, `\n${prefix}`);

/** Indent every line of `text` by `prefix`. */
function indent(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((line) => (line.length > 0 ? prefix + line : line))
    .join("\n");
}

// ---------------------------------------------------------------------------
// Unfold of a macro inside a page body (`columns(of: Order)`): the entries it
// writes take the place of the call, one level, so a `cards(…)` leaves the
// `columns(…)` and `fields(…)` it is made of.
// ---------------------------------------------------------------------------

export function unfoldPageMacro(
  document: LangiumDocument,
  site: PageMacroSite,
): UnfoldResult | undefined {
  const cst = site.call.$cstNode;
  if (!cst) return undefined;
  const text = document.textDocument.getText();
  const lineStart = text.lastIndexOf("\n", cst.offset - 1) + 1;
  const pad = /^[ \t]*/.exec(text.slice(lineStart))![0];
  const origin: OriginToken = {
    _kind: "macro-origin",
    macroName: site.macro,
    callNode: site.call,
  };
  const entries = inLanguageOf(projectLanguage(site.call), () =>
    atColumn(pad.length, () => _withOrigin(origin, site.write).map((e) => printExpr(e))),
  );
  const title = `Unfold macro '${site.macro}'`;
  // A comment inside the call stays, in front of what the call wrote.
  const comments = CstUtils.flattenCst(cst)
    .filter((leaf) => leaf.hidden && leaf.tokenType.name.endsWith("COMMENT"))
    .map((leaf) => leaf.text)
    .toArray();
  const said = comments.map((c) => `${c}\n`).join("");
  if (entries.length > 0) {
    const printed = indent(said + entries.join(",\n"), pad).slice(pad.length);
    return { title, edits: [{ range: cst.range, newText: printed }] };
  }
  // Nothing to write: the call goes, and the comma after it.  The last entry takes the
  // comma before it, unless the entry there is a page macro too, whose own that is.
  const edit = (from: number, to: number, newText = ""): TextEdit => ({
    range: {
      start: document.textDocument.positionAt(from),
      end: document.textDocument.positionAt(to),
    },
    newText,
  });
  // A line comment ends with its line, whatever follows.
  const kept = said.trimEnd() + (/\/\/[^\n]*$/.test(said.trimEnd()) ? `\n${pad}` : "");
  const comma = commaAfter(text, cst.end);
  if (comma === cst.end) {
    const space = /^\s*/.exec(text.slice(comma + 1))![0].length;
    return { title, edits: [edit(cst.offset, comma + 1 + space, indentRest(said, pad))] };
  }
  if (comma !== undefined)
    return { title, edits: [edit(cst.offset, cst.end, kept), edit(comma, comma + 1)] };
  const before = /,\s*$/.exec(text.slice(0, cst.offset))?.[0].length ?? 0;
  const previous = cst.offset - before;
  const shared = pageMacroSites(document.parseResult.value).some(
    ({ call }) => call.$cstNode && commaAfter(text, call.$cstNode.end) === previous,
  );
  return { title, edits: [edit(shared ? cst.offset : previous, cst.end, kept)] };
}

/** Where the comma after `offset` stands, past blanks and comments; undefined when
 *  something else comes first. */
function commaAfter(text: string, offset: number): number | undefined {
  const trivia = /^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*/.exec(text.slice(offset))![0].length;
  return text[offset + trivia] === "," ? offset + trivia : undefined;
}

// ---------------------------------------------------------------------------
// Per-page unfold — eject ONE scaffolded page's body as
// `.ddd` source while its siblings stay under the macro.
//
// Whole-`ui` unfold (above) removes the `has pages(…)` clause and ejects
// every page.  Per-page unfold is the finer grain: for a `ui`-target macro
// call it enumerates the pages the macro *fully* produces (executing the
// `invokeMacro` composition all the way to the leaf page-builders, unlike the
// recording one-level unfold above), and offers one eject per page.
//
// The chosen page is emitted wrapped in its `area <Plural> { … }` so the
// scope-local override-by-name merge (`expander.ts:mergeScopedMembers`)
// suppresses exactly that scaffolded page and leaves its siblings generated —
// the same mechanism as an explicit `page <Name>` override (page-metamodel
// §10).  The macro call is NOT rewritten (insert-only).
// ---------------------------------------------------------------------------

/** One offered per-page unfold: a stable `key`, a human `label`
 * (`Orders / Detail`), and the workspace edits that eject that page. */
export interface PageUnfoldOption {
  key: string;
  label: string;
  result: UnfoldResult;
}

/** Enumerate the per-page unfolds available for a `ui`-target macro call.
 * Returns [] for a non-`ui` host, an unknown macro, or a macro that produces
 * no pages (so the caller offers nothing extra). */
export function enumerateScaffoldPageUnfolds(
  document: LangiumDocument,
  call: MacroCall,
): PageUnfoldOption[] {
  return inLanguageOf(projectLanguage(call), () => scaffoldPageUnfolds(document, call));
}

function scaffoldPageUnfolds(document: LangiumDocument, call: MacroCall): PageUnfoldOption[] {
  const host = findCallHost(call);
  if (!host || hostKindOf(host) !== "ui") return [];
  const macro = lookupMacro(call.name, "ui");
  if (macro?.target !== "ui") return [];
  const model = document.parseResult?.value as Model | undefined;
  const facts = model ? macroFacts(host, model) : {};

  const args = bindArgsForUnfold(document, macro, call);
  const origin: OriginToken = {
    _kind: "macro-origin",
    macroName: call.name,
    callNode: call,
  };

  let produced: ReadonlyArray<unknown>;
  try {
    produced = asBefore(call, () =>
      _withOrigin(origin, () =>
        macro.expand({
          target: host as never,
          args: args as never,
          origin,
          invokeMacro: makeExecutingInvokeMacro(origin) as never,
          facts,
        }),
      ),
    );
  } catch {
    return [];
  }

  // Flatten the produced tree to individual pages, remembering each page's
  // enclosing area (loose singleton pages — Home / WorkflowsIndex / ViewsIndex
  // — have none).
  const found: Array<{ page: Page; areaName?: string; label: string }> = [];
  const visit = (node: unknown, areaName?: string): void => {
    if (!node || typeof node !== "object") return;
    const t = (node as { $type?: string }).$type;
    if (t === "Area") {
      const an = (node as { name?: string }).name;
      for (const m of (node as { members?: unknown[] }).members ?? []) visit(m, an);
    } else if (t === "Page") {
      const pn = String((node as { name?: string }).name ?? "");
      if (!pn) return;
      found.push({ page: node as Page, areaName, label: areaName ? `${areaName} / ${pn}` : pn });
    }
  };
  for (const item of produced) {
    const items = Array.isArray(item) ? item : [item];
    for (const n of items) visit(n);
  }

  const options: PageUnfoldOption[] = [];
  for (const { page: pg, areaName, label } of found) {
    // Wrap the page in a fresh single-member area so override-by-name resolves
    // at the same (area) scope as the scaffolded page; a loose singleton page
    // ejects as-is.
    const insertNode = areaName ? (area(areaName, [pg]) as Area) : pg;
    const insertEdit = buildInsertEdit(document, host, [insertNode]);
    if (!insertEdit) continue;
    options.push({
      key: label,
      label,
      result: { title: `Unfold page '${label}'`, edits: [insertEdit] },
    });
  }
  return options;
}

/** An `invokeMacro` that actually executes child macros (recursively),
 * returning their produced nodes — the opposite of the recording variant
 * `makeRecordingInvokeMacro`, which stubs children to `[]` for the one-level
 * unfold.  Per-page unfold needs the fully-materialised leaf pages, so it
 * drives the whole composition. */
function makeExecutingInvokeMacro(origin: OriginToken) {
  const run = (
    childName: string,
    opts: { target: object; args?: Record<string, unknown> },
  ): unknown[] => {
    const child = lookupMacro(childName);
    if (!child) return [];
    try {
      const out = _withOrigin(origin, () =>
        child.expand({
          target: opts.target as never,
          args: (opts.args ?? {}) as never,
          origin,
          invokeMacro: run as never,
        }),
      );
      return Array.isArray(out) ? [...out] : [out];
    } catch {
      return [];
    }
  };
  return run;
}
