// Unresolved bare-identifier check (`loom.unknown-name`).
//
// Finding 1 of https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/full-code-review-2026-07.md: a `NameRef` is
// NOT a Langium cross-reference, so `typeOf` returns `unknown` for a bare
// identifier that resolves to nothing in scope — and EVERY downstream gate
// (`checkAssignOrCall`, `checkSingleBinaryOperands`, `checkEmit`, …)
// suppresses on `unknown` on the premise that an upstream checker has
// already reported it.  Nothing had.  `checkUnknownMemberAccess` closes the
// same hole for member *suffixes* (`order.totl`); this closes it for bare
// *heads*, where an unreported typo emits `this._total = amout;`.
//
// Design — conservative by construction (FALSE POSITIVES ARE WORSE THAN THE
// BUG):
//
//   • A name is "resolvable" iff it appears somewhere as a *declaration /
//     binding* — the union of every `name` / `var` / `binding` / `param`
//     naming property across every loaded document (aggregates, value
//     objects, entity parts, enum *values*, events, payloads, repositories,
//     domain services, workflows + their state, criteria, retrievals,
//     resources, channels, this-properties / derived / containments,
//     functions, operations, parameters, `let` bindings, `for` / `if let`
//     loop vars, `match` variant bindings, lambda params) — plus the two
//     magic identifiers with no declaration node (`currentUser`,
//     `permissions`).  This is the exact vocabulary `resolveNameRef`
//     (src/ir/lower/lower-expr.ts) can resolve, collected from the AST
//     rather than re-implemented.  A bare head absent from ALL of it is the
//     typo the audit describes.
//
//   • We check ONLY inside the executable *domain* expression zones
//     (operation / create / destroy / function / derived / invariant /
//     property-check-default / workflow create·on·apply bodies).
//     `test e2e` bodies (which render bare names verbatim by design — see
//     `resolveNameRef`'s "no ctx" arm) and `ui` walker bodies (a broad
//     stdlib + state vocabulary this check does not model) are allowlisted.
//
// The universe is a superset of what any single scope can see, so a name
// valid in a *different* scope suppresses the report (a false negative we
// accept) — but a name declared/bound *nowhere* is unambiguously the bug.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { CURRENT_TENANT_ACCESSOR } from "../../util/principal.js";
import { CHANGES_FN, SNAPSHOT_FN, TYPE_NAME_FN } from "../../util/snapshot-names.js";
import { DURATION_UNITS } from "../../util/temporal.js";
import { MATCHES_FN } from "../../util/word-search.js";
import { builtinsUsedIn, contextMembers } from "../builtin-libraries.js";
import type { DddServices } from "../ddd-module.js";
import {
  type BoundedContext,
  isBoundedContext,
  isCallSuffix,
  isCapability,
  isCommandHandler,
  isContainment,
  isDerivedProp,
  isDomainService,
  isEnumDecl,
  isIdRef,
  isLValue,
  isMemberSuffix,
  isNameRef,
  isPayloadDecl,
  isPostfixChain,
  isProperty,
  isQueryHandler,
  isRetrieval,
  isTestBlock,
  isThisRef,
  isWithStmt,
  type LValue,
  type Model,
  type NameRef,
} from "../generated/ast.js";
import { originOf } from "../macro-origin.js";
import { isNamedCase } from "../named-case.js";
import { oncePerRun } from "../read-run.js";
import { stdFunctions } from "../stdlib.js";
import { typingFor } from "../typing/shared.js";
import { modelContents } from "./model-contents.js";
import { notCallable } from "./value-sites.js";

// Magic identifiers resolvable in an expression with no declaration node.
// `currentUser` is backed by the system `user { … }` block; `permissions`
// is the module-permissions namespace head (`permissions.<name>`); the A5
// duration constructors (`days`/`hours`/`minutes`) are free-call
// builtins; `currentTenant` is the operating-scope peer of
// `currentUser` (its surface — `.tenant` only, never on a `ui` — is
// `loom.tenant-context-surface`, validators/tenancy.ts).  All admitted unconditionally — a superset is safe (only ever
// masks a report, never invents one; the temporal validator owns the
// duration arity checks).
const MAGIC_NAMES: ReadonlySet<string> = new Set([
  "currentUser",
  CURRENT_TENANT_ACCESSOR,
  "permissions",
  SNAPSHOT_FN,
  CHANGES_FN,
  TYPE_NAME_FN,
  MATCHES_FN,
  ...DURATION_UNITS,
]);

// Executable domain expression containers we validate inside: the bodies of
// domain declarations and unit / integration `test` blocks, whose names render
// verbatim into a compiled test.  Requiring one as an ancestor excludes the
// allowlisted zones — SKIP_CONTAINERS is belt-and-suspenders.
const CHECKED_CONTAINERS: ReadonlySet<string> = new Set([
  "Operation",
  "PartOperation",
  "Create",
  "Destroy",
  "FunctionDecl",
  "DerivedProp",
  "Invariant",
  "Property", // field `check:` / `default:` expressions
  "WorkflowCreateDecl",
  "OnDecl",
  "Apply",
  "RateLimit", // a header clause's `by:` key
  "TestBlock",
]);

// Zones where a bare identifier is intentionally unresolved (`test e2e`
// bodies render verbatim) or draws on a vocabulary this check does not
// model (`ui` walker primitives + page/store state) — allowlisted.
const SKIP_CONTAINERS: ReadonlySet<string> = new Set(["Ui", "TestE2E"]);

/** Collect the `name` / `var` / `binding` / `param` naming properties of a
 *  single node.  `.name` is a *declaration* on every node EXCEPT `NameRef`,
 *  where it is the reference under validation — collecting it there would
 *  add the very typo to the universe and mask the report. */
function collectDeclNames(node: AstNode, into: Set<string>, skip?: ReadonlySet<string>): void {
  if (skip?.has(node.$type)) return;
  if (node.$type !== "NameRef" && "name" in node && typeof node.name === "string") {
    into.add(node.name);
  }
  if ("var" in node && typeof node.var === "string") into.add(node.var); // ForStmt / IfLetStmt
  if ("binding" in node && typeof node.binding === "string") into.add(node.binding); // VariantArm
  if ("param" in node && typeof node.param === "string") into.add(node.param); // OnDecl / Apply / Lambda
}

/** The names `root`'s document declares, by the kind of node that declares them. */
const declaredNames = oncePerRun((root: AstNode): ReadonlyMap<string, ReadonlySet<string>> => {
  const out = new Map<string, Set<string>>();
  for (const node of [root, ...modelContents(root)]) {
    let names = out.get(node.$type);
    if (!names) {
      names = new Set();
      out.set(node.$type, names);
    }
    collectDeclNames(node, names);
  }
  return out;
});

/** Build the resolvable-name universe: every declaration / binding name in
 *  every loaded document, plus the cross-file exported symbol names from the
 *  workspace index, plus the magic identifiers. */
export function buildNameUniverse(
  model: Model,
  services?: DddServices,
  skip?: ReadonlySet<string>,
): Set<string> {
  const names = new Set<string>(MAGIC_NAMES);
  // Ambient std prelude (stdlib) — its top-level functions are callable
  // in every `.ddd` with nothing imported, so their names are always resolvable.
  for (const n of stdFunctions().keys()) names.add(n);
  const roots: AstNode[] = [model];
  const docs = services?.shared.workspace.LangiumDocuments.all;
  if (docs) {
    for (const d of docs) {
      const root = d.parseResult?.value;
      if (root && root !== model) roots.push(root);
    }
  }
  // The built-in declarations the model's contexts see (`builtin-libraries.ts`).
  for (const m of builtinsUsedIn(roots)) {
    collectDeclNames(m, names, skip);
    for (const node of AstUtils.streamAllContents(m)) collectDeclNames(node, names, skip);
  }
  for (const root of roots)
    for (const [type, declared] of declaredNames(root))
      if (!skip?.has(type)) for (const name of declared) names.add(name);
  // Cross-file exported declarations that may not be among the loaded
  // document roots (kernel / library symbols surfaced through the index).
  const index = services?.shared.workspace.IndexManager;
  if (index) {
    for (const desc of index.allElements()) names.add(desc.name);
  }
  return names;
}

/** True iff `node` sits inside an allowlisted zone.  A call statement's head is
 *  checked in every other body, handler and domain-service bodies included:
 *  their expression refs have their own IR check, their statement heads none. */
function inSkippedZone(node: AstNode): boolean {
  for (let cur = node.$container; cur; cur = cur.$container)
    if (SKIP_CONTAINERS.has(cur.$type)) return true;
  return false;
}

/** True iff `node` sits inside an executable domain expression zone and NOT
 *  inside an allowlisted (`ui` / `test`) zone. */
function inCheckedZone(node: AstNode): boolean {
  let checked = false;
  for (let cur = node.$container; cur; cur = cur.$container) {
    if (SKIP_CONTAINERS.has(cur.$type)) return false;
    if (CHECKED_CONTAINERS.has(cur.$type)) checked = true;
  }
  return checked;
}

/** A handler's names that are declared nowhere are `loom.handler-unknown-name`'s,
 *  which says why a repository or projection is out of its reach. */
function inHandler(node: AstNode): boolean {
  for (let cur = node.$container; cur; cur = cur.$container)
    if (isCommandHandler(cur) || isQueryHandler(cur)) return true;
  return false;
}

/** The function a handler or a domain service calls (`total(1)`): no other check
 *  of those bodies looks it up, but for the query of a service's `Order.all(Due(1))`
 *  (`loom.repo-all-arg`). */
const isBodyCallHead = (node: AstNode): boolean =>
  isPostfixChain(node.$container) &&
  node.$containerProperty === "head" &&
  isCallSuffix(node.$container.suffixes[0]) &&
  (inHandler(node) ||
    (AstUtils.getContainerOfType(node, isDomainService) !== undefined && !isQueryArg(node)));

const isQueryArg = (head: AstNode): boolean => {
  const call = head.$container?.$container?.$container;
  return isMemberSuffix(call) && call.member === "all";
};

/** The declarations a bare name may be mistaken to hold a value of. */
const DECLARATION_WORDS: Readonly<Record<string, string>> = {
  Aggregate: "an aggregate",
  DomainService: "a domain service",
  EnumDecl: "an enum",
  EventDecl: "an event",
  PayloadDecl: "a record",
  Projection: "a projection",
  Repository: "the rows of an aggregate",
  ValueObject: "a value object",
  Workflow: "a workflow",
};

/** `return Item` — a bare name the typing pass found to be a declaration. */
function reportDeclarationAsValue(node: NameRef, accept: ValidationAcceptor): boolean {
  const slot = node.$container;
  if (isPostfixChain(slot) && slot.suffixes.length > 0) return false;
  const t = typingFor(node).synthAt(node);
  if (t?.kind !== "unknown" || t.cause !== "not-a-value" || inSkippedZone(node)) return false;
  const ctx = AstUtils.getContainerOfType(node, isBoundedContext);
  const decl = ctx && contextMembers(ctx).find((m) => "name" in m && m.name === node.name);
  const what = decl && DECLARATION_WORDS[decl.$type];
  // `expect(…).toThrow(Closed)` names the error it expects.
  if (!what || (isPayloadDecl(decl) && isTestBody(node))) return false;
  accept("error", diagMessage("loom.unknown-name#not-a-value", { name: node.name, what }), {
    node,
    property: "name",
    code: "loom.unknown-name",
  });
  return true;
}

/** A `test` holds what it built, also one written inside an aggregate. */
const isTestBody = (node: AstNode): boolean =>
  AstUtils.getContainerOfType(node, isTestBlock) !== undefined;

/** `expect(total)` in a `test` inside an aggregate: a bare name that only the
 *  aggregate's fields answer, though the test runs outside any instance. */
function reportMemberInTest(node: NameRef, accept: ValidationAcceptor): boolean {
  if (!isTestBody(node)) return false;
  const origin = typingFor(node).bindingAt(node, node.name)?.origin;
  if (!origin || !(isProperty(origin) || isDerivedProp(origin) || isContainment(origin)))
    return false;
  accept("error", diagMessage("loom.unknown-name#field-in-test", { name: node.name }), {
    node,
    property: "name",
    code: "loom.unknown-name",
  });
  return true;
}

/** What a context may declare for all its aggregates. */
const TYPED_PER_HOST: ReadonlySet<string> = new Set([
  "FilterDecl",
  "StampDecl",
  "SavePrecondition",
  "ObserveDecl",
]);

/** The typing pass looked `node` up in the scope it stands in and found
 *  nothing: a parameter of another declaration, a binding out of its block.  A
 *  `capability`'s body and a context-level member of `TYPED_PER_HOST` have no
 *  scope of their own: they are typed once per aggregate they land on. */
function unboundHere(node: AstNode): boolean {
  for (let cur = node.$container; cur; cur = cur.$container)
    if (isCapability(cur) || (TYPED_PER_HOST.has(cur.$type) && isBoundedContext(cur.$container)))
      return false;
  const typing = typingFor(node);
  const t = typing.synthAt(node);
  if (t?.kind !== "unknown" || t.cause !== "unresolved-name") return false;
  // A `let` whose value did not resolve carries that value's cause.
  return !isNameRef(node) || typing.bindingAt(node, node.name) === undefined;
}

/** `date("2030-01-01")`: the head of a call that no function, operation,
 *  constructor or built-in answers, though something of that name is declared
 *  elsewhere (a field of another aggregate, a parameter).  A name that stands
 *  for something in this scope which cannot be called is
 *  `loom.unknown-name#not-callable`'s, and a macro's copy of an expression is
 *  judged where the author wrote it. */
function callsNothing(node: AstNode): boolean {
  const chain = node.$container;
  if (originOf(node)) return false;
  if (!isNameRef(node) || MAGIC_NAMES.has(node.name) || !isPostfixChain(chain)) return false;
  const call = chain.suffixes[0];
  if (node.$containerProperty !== "head" || !isCallSuffix(call)) return false;
  // `Order.all(Coded(code))`: a retrieval's call is a query, which has no type.
  const ctx = AstUtils.getContainerOfType(node, isBoundedContext);
  if (ctx && contextMembers(ctx).some((m) => isRetrieval(m) && m.name === node.name)) return false;
  const t = typingFor(node).synthAt(call);
  return (
    t?.kind === "unknown" &&
    t.cause === "unresolved-name" &&
    notCallable(node, node.name, typingFor(node).bindingAt(node, node.name)?.origin, call) ===
      undefined
  );
}

// ---------------------------------------------------------------------------
// Suggested-fix hint — nearest in-scope name by Levenshtein distance.
// ---------------------------------------------------------------------------

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let cur = new Array<number>(n + 1);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n]!;
}

/** Candidate names *in the immediate scope* for the "did you mean" hint —
 *  every declaration / binding reachable within the enclosing bounded
 *  context (its type members, params, locals, enum values) plus the magic
 *  names.  Scoped tighter than the flag universe so the suggestion points at
 *  something genuinely nearby rather than an unrelated cross-context name. */
function scopedCandidates(node: AstNode): Set<string> {
  const cands = new Set<string>(MAGIC_NAMES);
  const ctx: BoundedContext | undefined = AstUtils.getContainerOfType(node, isBoundedContext);
  const root: AstNode | undefined = ctx ?? AstUtils.findRootNode(node);
  if (root) {
    collectDeclNames(root, cands);
    for (const n of modelContents(root)) collectDeclNames(n, cands);
    // Enum *values* declared context-locally (their `.name` is already
    // collected by the sweep above, but keep the intent explicit).
    for (const m of ctx ? contextMembers(ctx) : []) {
      if (isEnumDecl(m)) for (const v of m.values) cands.add(v.name);
    }
  }
  return cands;
}

/** Nearest candidate within a small edit distance, or undefined. */
function suggest(name: string, node: AstNode): string | undefined {
  let best: string | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  const max = Math.min(2, Math.floor(name.length / 2));
  if (max < 1) return undefined;
  for (const cand of scopedCandidates(node)) {
    if (cand === name || cand.length < 3) continue;
    const d = levenshtein(name, cand);
    if (d < bestDist && d <= max) {
      bestDist = d;
      best = cand;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------

/** Report a bare `NameRef` head (in an executable domain expression) that
 *  resolves to nothing in scope — the finding-1 typo hole. */
export function checkUnknownNameRefs(
  model: Model,
  accept: ValidationAcceptor,
  services?: DddServices,
): void {
  // Scope-incomplete guard: if the document has ANY unresolved cross-
  // reference (a missing `import` target, an unresolvable enum / value-object
  // type, …), the name universe is provably incomplete — a bare name could
  // be a value of an enum we simply can't see (e.g. a multi-file project
  // parsed standalone, before its kernel loads).  Reporting an unknown name
  // there would false-positive, so stay silent; the unresolved references
  // are already reported.  A `match` arm over an enum value (`isNamedCase`) is no
  // such reference: it links to no type and nothing reports it.  A genuine typo is a `NameRef` (not a cross-
  // reference), so a clean file with a typo still trips the check below.
  const doc = AstUtils.getDocument(model);
  if ((doc.references ?? []).some((r) => r.error && !isNamedCase(r.error))) return;

  const universe = buildNameUniverse(model, services);
  for (const node of modelContents(model)) {
    if (isIdRef(node) && isTestBody(node)) {
      accept("error", diagMessage("loom.unknown-name#field-in-test", { name: "id" }), {
        node,
        code: "loom.unknown-name",
      });
      continue;
    }
    if (isIdRef(node)) {
      if (!inSkippedZone(node) && unboundHere(node))
        accept("error", diagMessage("loom.unknown-name", { hint: "", name: "id" }), {
          node,
          code: "loom.unknown-name",
        });
      continue;
    }
    if (isThisRef(node)) {
      // A field's default that reads the row is `loom.field-default-…`'s, also
      // where a macro copied it onto a request record.
      const inDefault =
        isProperty(node.$container) || AstUtils.getContainerOfType(node, isPayloadDecl);
      if (!inDefault && !inSkippedZone(node) && (isTestBody(node) || unboundHere(node)))
        accept("error", diagMessage("loom.unknown-name#this"), {
          node,
          code: "loom.unknown-name",
        });
      continue;
    }
    // The head of a member-call STATEMENT (`nope.foo()`) is a bare name like
    // any other: it is an `LValue`, not a `NameRef`, so it needs its own arm.
    // The assignment form is `loom.unresolved-lvalue-head`'s.
    const stmtHead =
      isLValue(node) &&
      node.call &&
      node.tail.length > 0 &&
      !node.thisRef &&
      node.$container?.$type === "AssignOrCallStmt";
    if (!stmtHead && !isNameRef(node)) continue;
    // `with currentUser = cause` names a principal, which `stmt-placement.ts`
    // checks (`loom.with-provider`).
    const holder = node.$container;
    if (isWithStmt(holder) && holder.provider === "currentUser" && holder.value === node) continue;
    if (!stmtHead && reportMemberInTest(node as NameRef, accept)) continue;
    if (!stmtHead && reportDeclarationAsValue(node as NameRef, accept)) continue;
    const name = stmtHead ? (node as LValue).head : (node as NameRef).name;
    if (universe.has(name)) {
      // Declared somewhere, though not where this reference stands.
      if (stmtHead || inSkippedZone(node) || !(unboundHere(node) || callsNothing(node))) continue;
    } else if (
      stmtHead
        ? inSkippedZone(node)
        : !inCheckedZone(node) &&
          (inSkippedZone(node) ||
            (!isBodyCallHead(node) && (inHandler(node) || !unboundHere(node))))
    ) {
      continue;
    }
    if (name === "date" && !stmtHead && callsNothing(node)) {
      accept("error", diagMessage("loom.unknown-name#date-call"), {
        node,
        property: "name",
        code: "loom.unknown-name",
      });
      continue;
    }
    const hint = suggest(name, node);
    accept("error", diagMessage("loom.unknown-name", { hint, name }), {
      node,
      property: stmtHead ? "head" : "name",
      code: "loom.unknown-name",
      // The did-you-mean candidate travels as STRUCTURED data, not only inside
      // the prose: `DiagnosticInfo.data` is copied verbatim onto the LSP
      // `Diagnostic` by Langium's DocumentValidator, so a fix-hint provider
      // (src/language/fix-hints.ts) can emit an applyable patch from the repair
      // this validator already computed — instead of every consumer having to
      // re-derive it, or scrape it back out of the message.  Attached only when
      // a candidate was found (an absent `data` keeps the diagnostic exactly as
      // it was); the key is `suggestion` and NOT `code`, which Langium reserves
      // on `data` for its own lex/parse/link phase markers.
      ...(hint !== undefined ? { data: { suggestion: hint } } : {}),
    });
  }
}
