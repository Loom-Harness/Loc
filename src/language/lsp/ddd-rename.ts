import {
  type AstNode,
  AstUtils,
  CstUtils,
  type LangiumDocument,
  type LangiumDocuments,
  type Lexer,
  type MaybePromise,
} from "langium";
import { DefaultRenameProvider, type LangiumServices } from "langium/lsp";
import {
  type Position,
  type Range,
  type RenameParams,
  type TextDocumentPositionParams,
  TextEdit,
  type WorkspaceEdit,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";
import { inLanguageOf } from "../../util/naming.js";
import { composedFor } from "../composed-roots.js";
import { qualifiedNameOf } from "../ddd-scope.js";
import { isLanguageTerm, isLValue, isTargetable, type Model } from "../generated/ast.js";
import { projectLanguage } from "../language-terms.js";
import { derivedRenames } from "./derived-names.js";
import { renamedTogether } from "./filled-fields.js";
import { collectMemberUsages, isRenameableMember, memberDeclAt } from "./member-refs.js";
import { collectNameSites, declarationAt, termSubjects, USE_SITE_TYPES } from "./name-refs.js";
import { capturedUses, type Edited } from "./rename-capture.js";
import {
  type EditedProject,
  editedProject,
  newErrors,
  type Problem,
  RenameRefused,
} from "./rename-check.js";

// ---------------------------------------------------------------------------
// DddRenameProvider — cross-reference renames (aggregate / value-object /
// enum / event / module / deployable / repository names) flow through the
// Langium default via the index.  Member declarations (property /
// containment / derived / function) are referenced through string tokens the
// index can't see, so we rewrite the declaration name plus every usage site
// computed by the shared `member-refs` resolver (which honours `ddd-scope`'s
// same-aggregate constraint and local-binding shadowing).
//
// A dotted reference (`covers: [ Sales.Orders.Order.total ]`,
// `Customers.Customer id`) names its target through every ancestor, so a
// rename rewrites the one segment that spells the renamed declaration — in
// references to the declaration itself and to anything declared inside it.
//
// A declaration a macro writes is named after one of the source (`send ShipTask`), so
// the uses of each one that the new name changes are rewritten too (`derived-names.ts`).
// ---------------------------------------------------------------------------

/** The use sites that name an argument, and say so by where they stand. */
const ARGUMENT_NAMES: ReadonlySet<string> = new Set([
  "CallArg",
  "BuilderEntry",
  "UiParamBinding",
  "LanguageTerm",
]);

export class DddRenameProvider extends DefaultRenameProvider {
  private readonly documents: LangiumDocuments;
  private readonly lexer: Lexer;

  constructor(services: LangiumServices) {
    super(services);
    this.documents = services.shared.workspace.LangiumDocuments;
    this.lexer = services.parser.Lexer;
  }

  override async rename(
    document: LangiumDocument,
    params: RenameParams,
  ): Promise<WorkspaceEdit | undefined> {
    const target = this.targetAt(document, params.position);
    if (!target) {
      // Renaming just this token would cut it off from what it names.
      const leaf = this.leafAt(document, params.position);
      const use = leaf?.astNode;
      // A glossary term no declaration carries is its own declaration.
      const own = use && isLanguageTerm(use) && termSubjects(use).length === 0;
      if (leaf && use && !own && USE_SITE_TYPES.has(use.$type))
        throw new RenameRefused(leaf.text, params.newName, [
          {
            message: `'${leaf.text}' is bound by a construct this rename cannot follow; rename it and its uses by hand`,
            line: leaf.range.start.line + 1,
            uri: document.textDocument.uri,
          },
        ]);
      return super.rename(document, params);
    }
    const targets = renamedTogether(target);
    let edit: WorkspaceEdit = { changes: {} };
    for (const each of targets)
      edit = merged(edit, await this.renameDeclaration(document, each, params));
    this.refuseIfUnsafe(document, targets, params.newName);
    // The macros name what they write after the new name only once it is there.
    let edited = await this.editedProject(document, edit);
    const derived = this.renameDerived(document, edited.documents, edit);
    if (derived) {
      edit = derived;
      edited = await this.editedProject(document, edit);
    }
    await this.refuseIfBroken(edited, target, params.newName);
    return edit;
  }

  /** What renaming the declaration `target` alone rewrites. */
  private async renameDeclaration(
    document: LangiumDocument,
    target: AstNode,
    params: RenameParams,
  ): Promise<WorkspaceEdit> {
    const { newName } = params;
    // Langium renames what stands under the cursor, so hand it the
    // declaration's own name: the cursor may sit on a use.
    const declName = this.nameProvider.getNameNode(target);
    const home = AstUtils.getDocument(target);
    const base = isRenameableMember(target)
      ? this.renameMember(document, target, newName)
      : declName
        ? await super.rename(home, { ...params, position: declName.range.start })
        : await super.rename(document, params);
    return this.renameDottedReferences(
      this.renameNameSites(base ?? { changes: {} }, document, target, newName),
      target,
      newName,
    );
  }

  /** `edit`, and the uses of each macro-written declaration that `edited`, the project
   *  after it, names anew; `undefined` where there is no such use. */
  private renameDerived(
    document: LangiumDocument,
    edited: readonly LangiumDocument[],
    edit: WorkspaceEdit,
  ): WorkspaceEdit | undefined {
    const documents = this.projectDocuments(document);
    // A name that no word of the edited text spells has no use left to rewrite.  An api's
    // operation spells a handler's name in another case.
    const left = new Set(
      edited.flatMap((d) => d.textDocument.getText().toLowerCase().match(/\w+/g) ?? []),
    );
    const pairs = documents.map(
      (d, i): Edited => [d.parseResult.value, edited[i]!.parseResult.value],
    );
    const changes: Record<string, TextEdit[]> = {};
    const replace = (uri: string, range: Range, newText: string): void => {
      changes[uri] ??= [];
      changes[uri].push(TextEdit.replace(range, newText));
    };
    // The edited project's build put its own plurals in place.
    inLanguageOf(projectLanguage(document.parseResult.value), () => {
      for (const { declaration, oldName, newName } of derivedRenames(pairs)) {
        if (!left.has(oldName.toLowerCase())) continue;
        for (const doc of documents) {
          const { uri } = doc.textDocument;
          if (isRenameableMember(declaration))
            for (const cst of collectMemberUsages(doc, declaration))
              replace(uri, cst.range, newName);
          for (const site of collectNameSites(doc.parseResult.value, declaration, newName))
            replace(uri, site.cst.range, site.newText);
        }
        for (const ref of this.references.findReferences(declaration, {
          includeDeclaration: false,
        })) {
          const text = this.documents.getDocument(ref.sourceUri)?.textDocument;
          const written = text?.getText(ref.segment.range);
          if (!written || written.split(".").at(-1) !== oldName) continue;
          const context = written.slice(0, written.length - oldName.length);
          replace(ref.sourceUri.toString(), ref.segment.range, `${context}${newName}`);
        }
      }
    });
    const all = merged(edit, { changes });
    return countEdits(all) > countEdits(edit) ? all : undefined;
  }

  /** The documents of the project as `edit` leaves them, built, in the order of
   *  `projectDocuments`. */
  private async editedProject(
    document: LangiumDocument,
    edit: WorkspaceEdit,
  ): Promise<EditedProject> {
    return editedProject(
      this.projectDocuments(document).map((d) => {
        const uri = d.textDocument.uri;
        const before = d.textDocument.getText();
        const doc = TextDocument.create(uri, "ddd", 0, before);
        return { uri, before, text: TextDocument.applyEdits(doc, edit.changes?.[uri] ?? []) };
      }),
    );
  }

  /** The documents of the project `document` belongs to. */
  private projectDocuments(document: LangiumDocument): LangiumDocument[] {
    const root = document.parseResult.value as Model;
    return [document, ...composedFor(root).map((m) => AstUtils.getDocument(m))];
  }

  /** Adds the sites the cross-reference index cannot see (`name-refs.ts`). */
  private renameNameSites(
    edit: WorkspaceEdit,
    document: LangiumDocument,
    target: AstNode,
    newName: string,
  ): WorkspaceEdit {
    const changes = edit.changes ?? {};
    for (const doc of this.projectDocuments(document)) {
      const sites = collectNameSites(doc.parseResult.value, target, newName);
      if (sites.length === 0) continue;
      const uri = doc.textDocument.uri;
      const mine = sites.map((s) => TextEdit.replace(s.cst.range, s.newText));
      changes[uri] = dedupeEdits([...(changes[uri] ?? []), ...mine]);
    }
    return { ...edit, changes };
  }

  /** Refuses a rename that cannot be told to be complete, or that gives a use another
   *  meaning. */
  private refuseIfUnsafe(
    document: LangiumDocument,
    targets: readonly AstNode[],
    newName: string,
  ): void {
    const oldName = (targets[0] as { name?: unknown }).name;
    if (typeof oldName !== "string") return;
    const documents = this.projectDocuments(document);
    const hidden = documents.flatMap((d) => this.hiddenUses(d, oldName));
    if (hidden.length > 0) throw new RenameRefused(oldName, newName, hidden);
    // A field a macro writes keeps its name, so what fills it has to.
    const unwritten = targets.filter((t) => !t.$cstNode);
    if (targets.length > 1 && unwritten.length > 0)
      throw new RenameRefused(
        oldName,
        newName,
        unwritten.map(() => ({
          message: `'${oldName}' is the name of a field that no line of this project declares, and the parameter fills it by that name`,
        })),
      );
    const captured = targets.flatMap((target) =>
      documents.flatMap((d) => capturedUses(d.parseResult.value, target, newName)),
    );
    if (captured.length > 0) throw new RenameRefused(oldName, newName, captured);
  }

  /** Refuses a rename whose result has an error the source does not, or a use that
   *  names something else, naming each one: a site no resolver here can rewrite must
   *  not answer "done". */
  private async refuseIfBroken(
    edited: EditedProject,
    target: AstNode,
    newName: string,
  ): Promise<void> {
    const oldName = (target as { name?: unknown }).name;
    if (typeof oldName !== "string") return;
    const broken = await newErrors(edited, oldName, newName);
    if (broken.length > 0) throw new RenameRefused(oldName, newName, broken);
  }

  /** The tokens spelled `name` of a `document` with a syntax error that nothing says the
   *  meaning of: the parser skipped them, or read them as a use that names nothing.  What it
   *  read as a keyword or as the name of an argument is no use, unless it stopped right
   *  after it: then it was guessing. */
  private hiddenUses(document: LangiumDocument, name: string): Problem[] {
    const { parserErrors, lexerErrors, value } = document.parseResult;
    if (parserErrors.length + lexerErrors.length === 0) return [];
    const parsed = new Map<number, AstNode>();
    if (value.$cstNode)
      for (const leaf of CstUtils.flattenCst(value.$cstNode)) parsed.set(leaf.offset, leaf.astNode);
    const { tokens } = this.lexer.tokenize(document.textDocument.getText());
    const errorsAt = new Set(parserErrors.map((e) => e.token.startOffset));
    const unknown = (offset: number, i: number): boolean => {
      const node = parsed.get(offset);
      if (!node || errorsAt.has(tokens[i + 1]?.startOffset ?? Number.NaN)) return true;
      const use =
        isLValue(node) || (USE_SITE_TYPES.has(node.$type) && !ARGUMENT_NAMES.has(node.$type));
      return use && !this.targetAt(document, document.textDocument.positionAt(offset));
    };
    return tokens
      .filter(
        (t, i) =>
          (t.image === name && unknown(t.startOffset, i)) ||
          (t.image.includes(`{${name}}`) && !parsed.has(t.startOffset)),
      )
      .map((t) => ({
        message: `'${name}' stands in text that a syntax error hides, so it may be a use of it; fix the error first`,
        line: document.textDocument.positionAt(t.startOffset).line + 1,
        uri: document.textDocument.uri,
      }));
  }

  /** Rewrites, in every dotted reference to `target` or to a declaration
   *  nested in it, the segment that spells `target`'s name.  The segment is
   *  counted from the end, so a fully qualified and a context-qualified
   *  spelling of the same declaration are both rewritten. */
  private renameDottedReferences(
    edit: WorkspaceEdit,
    target: AstNode,
    newName: string,
  ): WorkspaceEdit {
    const own = qualifiedNameOf(target)?.split(".");
    if (!own) return edit;
    const changes = edit.changes ?? {};
    const nested = [target, ...AstUtils.streamAllContents(target).filter(isTargetable)];
    for (const decl of nested) {
      const depth = qualifiedNameOf(decl)?.split(".").length;
      if (depth === undefined) continue;
      const fromEnd = depth - own.length;
      for (const ref of this.references.findReferences(decl, { includeDeclaration: false })) {
        const doc = this.documents.getDocument(ref.sourceUri);
        if (!doc) continue;
        const text = doc.textDocument.getText(ref.segment.range);
        const segments = text.split(".");
        const at = segments.length - 1 - fromEnd;
        if (segments.length < 2 || at < 0) continue;
        const start = doc.textDocument.offsetAt(ref.segment.range.start);
        const from =
          start + segments.slice(0, at).reduce((n: number, seg: string) => n + seg.length + 1, 0);
        const range = {
          start: doc.textDocument.positionAt(from),
          end: doc.textDocument.positionAt(from + segments[at]!.length),
        };
        const uri = ref.sourceUri.toString();
        // Drops the default whole-reference rewrite of this dotted reference.
        const kept = (changes[uri] ?? []).filter((e) => !sameRange(e.range, ref.segment.range));
        changes[uri] = dedupeEdits([...kept, TextEdit.replace(range, newName)]);
      }
    }
    return { ...edit, changes };
  }

  override prepareRename(
    document: LangiumDocument,
    params: TextDocumentPositionParams,
  ): MaybePromise<Range | undefined> {
    const fromDefault = super.prepareRename(document, params);
    if (fromDefault) return fromDefault;
    const leaf = this.leafAt(document, params.position);
    if (!leaf) return undefined;
    const decl = memberDeclAt(leaf);
    return decl && isRenameableMember(decl) ? leaf.range : undefined;
  }

  private renameMember(document: LangiumDocument, target: AstNode, newName: string): WorkspaceEdit {
    // The cursor may stand in another file than the declaration, and so may any use.
    const home = AstUtils.getDocument(target);
    const nameNode = this.nameProvider.getNameNode(target);
    const changes: Record<string, TextEdit[]> = {};
    for (const doc of new Set([home, ...this.projectDocuments(document)])) {
      const sites = collectMemberUsages(doc, target);
      if (doc === home && nameNode) sites.unshift(nameNode);
      if (sites.length > 0)
        changes[doc.textDocument.uri] = dedupeEdits(
          sites.map((cst) => TextEdit.replace(cst.range, newName)),
        );
    }
    return { changes };
  }

  private leafAt(document: LangiumDocument, position: Position) {
    const rootCst = document.parseResult?.value?.$cstNode;
    if (!rootCst) return undefined;
    const offset = document.textDocument.offsetAt(position);
    return CstUtils.findDeclarationNodeAtOffset(rootCst, offset, this.grammarConfig.nameRegexp);
  }

  private targetAt(document: LangiumDocument, position: Position): AstNode | undefined {
    const leaf = this.leafAt(document, position);
    if (!leaf) return undefined;
    const declared = this.references.findDeclarations(leaf)[0];
    if (declared && !USE_SITE_TYPES.has(declared.$type)) return declared;
    return memberDeclAt(leaf) ?? declarationAt(document.parseResult.value, leaf.offset, leaf.text);
  }
}

/** The edits of both, a range of `a` rewritten as `a` says. */
function merged(a: WorkspaceEdit, b: WorkspaceEdit): WorkspaceEdit {
  const changes = { ...a.changes };
  for (const [uri, edits] of Object.entries(b.changes ?? {}))
    changes[uri] = dedupeEdits([...(changes[uri] ?? []), ...edits]);
  return { ...a, changes };
}

const countEdits = (edit: WorkspaceEdit): number =>
  Object.values(edit.changes ?? {}).reduce((n, edits) => n + edits.length, 0);

function dedupeEdits(edits: TextEdit[]): TextEdit[] {
  const seen = new Set<string>();
  const out: TextEdit[] = [];
  for (const e of edits) {
    const r = e.range;
    const key = `${r.start.line}:${r.start.character}:${r.end.line}:${r.end.character}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

function sameRange(a: Range, b: Range): boolean {
  return (
    a.start.line === b.start.line &&
    a.start.character === b.start.character &&
    a.end.line === b.end.line &&
    a.end.character === b.end.character
  );
}
