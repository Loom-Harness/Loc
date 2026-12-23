import type { AstNodeDescription, LangiumDocuments, MaybePromise, ReferenceInfo } from "langium";
import { AstUtils } from "langium";
import {
  type CompletionAcceptor,
  type CompletionContext,
  DefaultCompletionProvider,
  type LangiumServices,
  type NextFeature,
} from "langium/lsp";
import { CompletionItemKind } from "vscode-languageserver";
import { builtinCapabilities } from "../../macros/prelude.js";
import { BUILTIN_PACK_LATEST } from "../../util/builtin-formats.js";
import { isCollectionOp } from "../../util/collection-ops.js";
import { registeredSourceTypes } from "../../util/source-types.js";
import {
  type EnumDecl,
  isAggregate,
  isBoundedContext,
  isCapability,
  isContainment,
  isDerivedProp,
  isEntityPart,
  isEnumDecl,
  isEnumValue,
  isEventDecl,
  isFunctionDecl,
  isMemberSuffix,
  isNameRef,
  isOperation,
  isPostfixChain,
  isProperty,
  isValueObject,
  type Model,
} from "../generated/ast.js";
import {
  envForNode,
  type MemberCompletion,
  membersOfType,
  resolveTypeRef,
  suffixType,
  type Ty,
  typeOf,
} from "../type-system.js";
import { VALUE_MENUS } from "../validators/value-menus.js";

// ---------------------------------------------------------------------------
// DddCompletionProvider — adds two extras to Langium's default
// completion provider:
//
//   1. Member-access completion: after a `.` on a typed receiver,
//      suggest the type's members (properties, containments, derived,
//      functions) plus collection ops on arrays.  The default doesn't
//      handle this because `MemberAccess.member` is a plain string
//      token, not a cross-reference.
//
//   2. Cross-reference label enrichment: every cross-ref completion
//      gets a `detail` string ("aggregate", "valueobject", "enum",
//      "event", …) so the popup is informative at a glance.
//
//   3. Capability-name completion: in `with <Cap>` / `implements <Cap>`
//      position the name is a plain ID token resolved by the macro
//      expander's inventory (built-ins + declared `capability`s), not a
//      Langium cross-reference, so the default offers nothing.  We fill
//      both built-ins and workspace-declared capabilities there — the
//      completion counterpart to the go-to-def / find-implementors
//      bridges in ddd-definition.ts / ddd-references.ts.
//
// Everything else (keyword completion, scope-driven candidates) is
// handled by the default and the existing `DddScopeProvider`
// (which already restricts containment-part lookup to the same
// aggregate).
// ---------------------------------------------------------------------------

export class DddCompletionProvider extends DefaultCompletionProvider {
  private readonly documents: LangiumDocuments;

  constructor(services: LangiumServices) {
    super(services);
    this.documents = services.shared.workspace.LangiumDocuments;
  }

  protected override completionFor(
    context: CompletionContext,
    next: NextFeature,
    acceptor: CompletionAcceptor,
  ): MaybePromise<void> {
    // Member-access arm: when the cursor is at the `member` slot of a
    // MemberAccess, emit type-driven member completions.
    if (this.isMemberAccessMemberSlot(context, next)) {
      this.completeMemberAccess(context, acceptor);
      // We still call super so keyword candidates aren't lost on the
      // off chance a MemberName overlaps a keyword.  In practice
      // there's no overlap (MemberName is `ID | 'id'`), so this is a
      // no-op safety net.
    }
    // Capability-name arm: `is <Cap>` (MacroCall.name) is a plain ID slot.
    if (this.isCapabilityNameSlot(context, next)) {
      this.completeCapabilityNames(context, acceptor);
    }
    // Registry-name arm: `storage { type: … }` and `deployable { design: … }`
    // take plain identifiers checked against the sourceType registry and pack
    // discovery (D-REGISTRY-NAMES), so the names come from those lists.
    const registry = this.registryNameSlot(context, next);
    if (registry) {
      for (const label of registry.names) {
        acceptor(context, { label, kind: CompletionItemKind.EnumMember, detail: registry.detail });
      }
    }
    // Value-menu arm: `kind:`, `framework:` and the like take a plain word the
    // validator checks against one table, so the values come from that table.
    const owner = next.type ?? context.node?.$type;
    const menu = next.property ? VALUE_MENUS[owner ?? ""]?.[next.property] : undefined;
    for (const label of menu?.values ?? []) {
      acceptor(context, { label, kind: CompletionItemKind.EnumMember, detail: menu!.label });
    }
    return super.completionFor(context, next, acceptor);
  }

  /** The identifier slots whose admissible names live in a registry rather
   *  than in the grammar. */
  private registryNameSlot(
    context: CompletionContext,
    next: NextFeature,
  ): { names: readonly string[]; detail: string } | undefined {
    const owner = next.type ?? context.node?.$type;
    if (next.property === "type" && owner === "Storage") {
      return { names: registeredSourceTypes(), detail: "storage type" };
    }
    if (next.property === "design" && owner === "Deployable") {
      return { names: Object.keys(BUILTIN_PACK_LATEST).sort(), detail: "design pack" };
    }
    return undefined;
  }

  /** The `name` slot of a `MacroCall` (`is <Cap>`) — a plain ID token the macro
   *  expander resolves by name, invisible to the cross-reference index.  At `is `
   *  Langium reports `next.type` = `MacroCall`. */
  private isCapabilityNameSlot(_context: CompletionContext, next: NextFeature): boolean {
    return next.type === "MacroCall" && next.property === "name";
  }

  /** Offer every capability name in scope: the built-in prelude
   *  (`timestamped` / `attributed` / `softDeletable`) plus every `capability` declared across
   *  the workspace.  `has` names real macros — those still come from
   *  the default keyword/scope passes, so this arm is purely additive. */
  private completeCapabilityNames(context: CompletionContext, acceptor: CompletionAcceptor): void {
    const seen = new Set<string>();
    for (const name of builtinCapabilities().keys()) {
      seen.add(name);
      acceptor(context, {
        label: name,
        kind: CompletionItemKind.Interface,
        detail: "capability (built-in)",
      });
    }
    for (const doc of this.documents.all) {
      const root = doc.parseResult?.value as Model | undefined;
      if (!root) continue;
      for (const node of AstUtils.streamAllContents(root)) {
        if (!isCapability(node) || seen.has(node.name)) continue;
        seen.add(node.name);
        acceptor(context, {
          label: node.name,
          kind: CompletionItemKind.Interface,
          detail: "capability",
        });
      }
    }
  }

  protected override createReferenceCompletionItem(
    nodeDescription: AstNodeDescription,
    refInfo: ReferenceInfo,
    context: CompletionContext,
  ) {
    const item = super.createReferenceCompletionItem(nodeDescription, refInfo, context);
    const detail = detailFor(nodeDescription);
    if (detail) {
      return { ...item, detail };
    }
    return item;
  }

  // -------------------------------------------------------------------------

  private isMemberAccessMemberSlot(context: CompletionContext, next: NextFeature): boolean {
    // Post grammar-flatten the member-name token lives on a
    // `MemberSuffix` rule: `next.type === "MemberSuffix"` AND
    // `next.property === "member"`.  Fall back to inspecting the AST
    // node at the cursor in case Langium produces a more nested
    // feature description for nested member chains.
    if (next.type === "MemberSuffix" && next.property === "member") return true;
    const node = context.node;
    return !!node && isMemberSuffix(node);
  }

  private completeMemberAccess(context: CompletionContext, acceptor: CompletionAcceptor): void {
    const node = context.node;
    if (!node || !isMemberSuffix(node)) return;
    // Receiver of a member suffix is the chain head plus any prior
    // suffixes' types — compute via the type system once.
    const chain = node.$container;
    if (!chain || !isPostfixChain(chain)) return;
    const idx = chain.suffixes.indexOf(node);
    if (idx < 0) return;
    // Build a "receiver" type by typing the head, then walking
    // every prior suffix in order.  `typeOf` is the entry point;
    // the suffix-walk lives inside typeOfPostfixChain — but since we
    // need the type AT this suffix (not after), we build a sub-chain
    // up to but not including `node` and type that.
    const env = envForNode(node);
    let receiverType = typeOf(chain.head, env);
    if (idx > 0) {
      for (let i = 0; i < idx; i++) {
        receiverType = suffixType(chain.suffixes[i]!);
      }
    }
    if (receiverType.kind !== "unknown") {
      this.emitMembersForType(receiverType, context, acceptor);
      return;
    }
    // Fallback: bare NameRef pointing at an EnumDecl visible in the
    // enclosing context (`Status.Active`).  The type system doesn't
    // type enum-name-as-expression today; we resolve it here for the
    // completion popup.
    if (idx === 0 && isNameRef(chain.head)) {
      const enumDecl = findEnumByName(node, chain.head.name);
      if (enumDecl) {
        for (const v of enumDecl.values) {
          acceptor(context, {
            label: v.name,
            kind: CompletionItemKind.EnumMember,
            detail: enumDecl.name,
          });
        }
      }
    }
  }

  private emitMembersForType(
    t: Ty,
    context: CompletionContext,
    acceptor: CompletionAcceptor,
  ): void {
    // Single source of truth for "what members does this type have" lives in
    // `type-system.ts` (`membersOfType`), shared with the web Model builder.
    for (const m of membersOfType(t)) {
      acceptor(context, {
        label: m.name,
        kind: completionKindFor(m.kind),
        detail: m.detail,
      });
    }
  }
}

function completionKindFor(kind: MemberCompletion["kind"]): CompletionItemKind {
  switch (kind) {
    case "method":
      return CompletionItemKind.Method;
    case "enum-value":
      return CompletionItemKind.EnumMember;
    default:
      return CompletionItemKind.Field;
  }
}

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

function findEnumByName(from: import("langium").AstNode, name: string): EnumDecl | undefined {
  const ctx = AstUtils.getContainerOfType(from, isBoundedContext);
  if (!ctx) return undefined;
  for (const member of ctx.members) {
    if (isEnumDecl(member) && member.name === name) return member;
  }
  return undefined;
}

function detailFor(nd: AstNodeDescription): string | undefined {
  switch (nd.type) {
    case "Aggregate":
      return "aggregate";
    case "EntityPart":
      return "entity";
    case "ValueObject":
      return "valueObject";
    case "EnumDecl":
      return "enum";
    case "EnumValue":
      return "enum value";
    case "EventDecl":
      return "event";
    case "Subdomain":
      return "module";
    case "Deployable":
      return "deployable";
    case "Repository":
      return "repository";
    default:
      return undefined;
  }
}

// Re-export to keep ts happy if helpers above are tree-shaken.
void isAggregate;
void isContainment;
void isDerivedProp;
void isEntityPart;
void isEnumDecl;
void isEnumValue;
void isEventDecl;
void isFunctionDecl;
void isOperation;
void isProperty;
void isValueObject;
void isCollectionOp;
void resolveTypeRef;
