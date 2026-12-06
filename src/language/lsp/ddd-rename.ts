import {
  type AstNode,
  AstUtils,
  CstUtils,
  type LangiumDocument,
  type LangiumDocuments,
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
import { qualifiedNameOf } from "../ddd-scope.js";
import { isTargetable } from "../generated/ast.js";
import { collectMemberUsages, isRenameableMember, memberDeclAt } from "./member-refs.js";

// ---------------------------------------------------------------------------
// DddRenameProvider — cross-reference renames (aggregate / value-object /
// enum / event / module / deployable / repository names) flow through the
// Langium default via the index.  Member declarations (property /
// containment / derived / function) are referenced through string tokens the
// index can't see, so we rewrite the declaration name plus every usage site
// computed by the shared `member-refs` resolver (which honours `ddd-scope`'s
// same-aggregate constraint and local-binding shadowing).
//
// A dotted reference (`covers [ Sales.Orders.Order.total ]`,
// `Customers.Customer id`) names its target through every ancestor, so a
// rename rewrites the one segment that spells the renamed declaration — in
// references to the declaration itself and to anything declared inside it.
// ---------------------------------------------------------------------------

export class DddRenameProvider extends DefaultRenameProvider {
  private readonly documents: LangiumDocuments;

  constructor(services: LangiumServices) {
    super(services);
    this.documents = services.shared.workspace.LangiumDocuments;
  }

  override async rename(
    document: LangiumDocument,
    params: RenameParams,
  ): Promise<WorkspaceEdit | undefined> {
    const target = this.targetAt(document, params.position);
    const edit =
      target && isRenameableMember(target)
        ? this.renameMember(document, target, params.newName)
        : await super.rename(document, params);
    if (!target) return edit;
    return this.renameDottedReferences(edit ?? { changes: {} }, target, params.newName);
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
    const uri = document.textDocument.uri;
    const edits: TextEdit[] = [];
    const nameNode = this.nameProvider.getNameNode(target);
    if (nameNode) edits.push(TextEdit.replace(nameNode.range, newName));
    for (const cst of collectMemberUsages(document, target)) {
      edits.push(TextEdit.replace(cst.range, newName));
    }
    return { changes: { [uri]: dedupeEdits(edits) } };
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
    if (declared && declared.$type !== "MemberSuffix") return declared;
    return memberDeclAt(leaf);
  }
}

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
