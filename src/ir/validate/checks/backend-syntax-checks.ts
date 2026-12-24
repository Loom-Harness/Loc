// -------------------------------------------------------------------------
// Narrow single-backend host-identifier / call-position syntax gates:
// elixir (vanilla) in-class operation self-call position, and java reserved
// identifiers (F2-ADP-7).  Split out of system-checks.ts by packet 2.6
// (wave-2) — mechanical move, no logic change.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { upperFirst } from "../../../util/naming.js";
import {
  platformBackendOwnedBy,
  platformHasBackendScope,
} from "../../../util/target-capabilities.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ContainmentIR,
  DeclaredSystemIR,
  DerivedIR,
  ExprIR,
  FieldIR,
  InvariantIR,
  OperationIR,
  StmtIR,
  TypeIR,
} from "../../types/loom-ir.js";
import {
  unreadableCollections,
  unrenderableInvariants,
  voUncarriedInvariants,
} from "../../util/changeset-invariant-carrier.js";
import {
  walkExprDeep,
  walkStmtChildren,
  walkStmtExprsDeep,
  walkStmtsDeep,
} from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { walkExpr } from "./shared.js";

// ---------------------------------------------------------------------------
// In-class operation→operation self-call position on elixir (vanilla).
//
// An aggregate operation compiles to a context function `<op>_<agg>(record,
// params)` that returns a tagged `{:ok,_} | {:error,_}` tuple (exception-less.md
// — the same carrier the controller `case`s on).  A sibling-operation self-call
// can therefore only be PASSED THROUGH as the whole `return` value (the enclosing
// op returns the same tagged shape) — it cannot be composed into a larger
// expression or bound with `let`, because a tuple has no implicit unwrap in
// Elixir.  The other backends model an operation as a plain method returning its
// value directly, so they compose freely; on vanilla the non-tail case would
// silently emit a tuple into arithmetic / a struct field, so reject it up front.
// (A `function` self-call is unrestricted — functions are pure, arity-1, and
// return their value directly.)  Mirrors `loom.vanilla-document-unsupported`.
// ---------------------------------------------------------------------------

/** Is this expression a sibling-operation self-call (vs a pure `function` /
 *  value-object ctor / repo read)?  Operations — public and private — lower to
 *  the `private-operation` callKind. */

function isOperationSelfCall(e: ExprIR): e is ExprIR & { kind: "call" } {
  return e.kind === "call" && e.callKind === "private-operation";
}

/** Visit every expression ONE statement roots (deeply into the expressions, but
 *  not into the statements a branch nests — the caller enumerates those itself,
 *  because the tail-`return` carve-out is decided per statement).
 *
 *  Rides the sanctioned shallow walker.  Hand-rolled, this listed nine of the
 *  twelve `StmtIR` kinds and had NO arm for `if` — so a sibling-operation
 *  self-call inside a branch (`if x { let y = this.bump() }`) was never
 *  rejected, and the vanilla emitter then rendered a `{:ok, _} | {:error, _}`
 *  tuple into a non-tail position: the exact shape
 *  `loom.vanilla-op-call-position` exists to refuse.  A bare `call` STATEMENT is
 *  still not itself an expression (it is handled by the actor gate below), so
 *  the carve-out the old comment named is unaffected — but its ARGUMENTS are
 *  expressions and are now visited. */

function eachStmtExpr(s: StmtIR, visit: (e: ExprIR) => void): void {
  walkStmtChildren(s, (e) => walkExpr(e, visit));
}

// ---------------------------------------------------------------------------
// Invariant COVERAGE on elixir (#3023) — the complement of the emitter's
// question.
//
// The Ecto changeset has two carriers for an aggregate invariant: a native
// `validate_number`/`validate_length`/`validate_format` line (single-field
// rules), and the custom `validate_invariants/1` seam (everything the applied
// struct can evaluate).  A rule matching NEITHER used to fall through both in
// silence, so it was enforced on node/.NET/python/java and nowhere on elixir,
// while `generate system` reported `0 error(s), 0 warning(s)`.  Measured: an
// aggregate with five invariants enforced 2 on elixir and 5 on every other
// backend.
//
// This gate closes the silence rather than the capability: after it, an
// invariant on elixir is either ENFORCED or REPORTED. It is a WARNING, not an
// error — the model is legal and every other backend runs it, so refusing to
// build would punish a correct model for a backend limitation; the author needs
// to KNOW, not to be blocked.
//
// The judgement is shared with the emitter (`ir/util/changeset-invariant-
// carrier.ts`), so the two cannot disagree about what is covered.
// ---------------------------------------------------------------------------

/** Why this particular rule is beyond the changeset carrier — the concrete
 *  reason, not a generic "unsupported". The author cannot act on "no".
 *
 *  Only the arms below are REACHABLE, each verified by probing the shapes an
 *  invariant can actually carry after the #3023 widening.  Deliberately absent:
 *
 *    • a `currentUser` read — already a hard error anywhere in an invariant
 *      (`loom.currentuser-not-in-request-scope`), so it can never arrive here;
 *      an arm for it would be a clause a reader has to disprove.
 *    • a top-level `function` call — those INLINE at lowering, so no `call`
 *      node survives and the rule is simply enforced.
 *
 *  What does arrive: a reference-collection read, and a domainService /
 *  resource call. The fallback covers a shape nobody enumerated, which is the
 *  point of gating on the judgement rather than on a list of known-bad kinds. */
function unenforceableReason(inv: InvariantIR, opaque: ReadonlySet<string>): string {
  let call = false;
  let assoc = "";
  const look = (e: ExprIR): void => {
    if (e.kind === "call" || (e.kind === "ref" && e.refKind === "resource")) call = true;
    if (e.kind === "ref" && e.refKind === "this-prop" && opaque.has(e.name)) assoc = e.name;
  };
  walkExprDeep(inv.expr, look);
  walkExprDeep(inv.guard, look);
  if (assoc) {
    return (
      `it reads '${assoc}', a reference collection ('X id[]') whose join rows the ` +
      "repository writes AFTER the changeset, so the changeset would see an empty " +
      "list and the rule would pass for every input"
    );
  }
  if (call) {
    return "it calls a domainService or a resource, which a changeset validator cannot " + "invoke";
  }
  return "its predicate cannot be evaluated against the proposed row";
}

/** Every invariant of `ctx` the Ecto changeset cannot evaluate against the
 *  record it validates, with the reason — the uses of
 *  `invariant:unvalidated-shape@aggregate`. */
export function unvalidatedInvariants(
  ctx: BoundedContextIR,
): { agg: { name: string }; inv: InvariantIR; reason: string }[] {
  const out: { agg: { name: string }; inv: InvariantIR; reason: string }[] = [];
  // A value object's rules run in its validating constructor
  // (`<Ctx>.<Vo>.new/1`): single-field ones as native `validate_*` lines, the
  // rest through the same `validate_invariants/1` carrier, over the cast map.
  // What that carrier cannot evaluate is enforced nowhere on this backend.
  for (const vo of ctx.valueObjects) {
    const uncarried = voUncarriedInvariants(vo);
    for (const inv of unrenderableInvariants({ invariants: uncarried })) {
      out.push({ agg: vo, inv, reason: unenforceableReason(inv, new Set()) });
    }
  }
  for (const agg of ctx.aggregates) {
    // An event-sourced aggregate is checked against its in-memory fold, which
    // holds a reference collection as the plain id list — so nothing is
    // opaque there, and only the shapes no carrier can evaluate remain.
    const carrier = agg.persistedAs === "eventLog" ? { invariants: agg.invariants } : agg;
    const opaque = unreadableCollections(carrier);
    for (const inv of unrenderableInvariants(carrier)) {
      out.push({ agg, inv, reason: unenforceableReason(inv, opaque) });
    }
  }
  return out;
}

export function validateElixirInvariantCoverage(
  sys: DeclaredSystemIR,
  diags: LoomDiagnostic[],
): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const m of sys.subdomains) for (const c of m.contexts) ctxByName.set(c.name, c);
  // One diagnostic per (aggregate, invariant) even when several elixir
  // deployables host the same context — the rule is what is unenforced, not the
  // deployment.
  const seen = new Set<string>();

  for (const dep of sys.deployables) {
    if (
      !platformBackendOwnedBy(
        dep.platform,
        "invariant:unvalidated-shape@aggregate",
        "loom.elixir-invariant-unenforced",
      )
    ) {
      continue;
    }
    for (const ctxName of dep.contextNames) {
      const ctx = ctxByName.get(ctxName);
      if (!ctx) continue;
      for (const { agg, inv, reason } of unvalidatedInvariants(ctx)) {
        const key = `${ctxName}/${agg.name}/${inv.source}`;
        if (seen.has(key)) continue;
        seen.add(key);
        diags.push({
          severity: "warning",
          code: "loom.elixir-invariant-unenforced",
          message: diagMessage("loom.elixir-invariant-unenforced", {
            ctxName,
            name: agg.name,
            source: inv.source,
            reason,
          }),
          source: `${sys.name}/${dep.name}`,
          origin: dep.origin,
        });
      }
    }
  }
}

/** One operation self-call an operation body of `ctx` makes in a position
 *  the vanilla Phoenix operation cannot carry: anywhere but the whole value
 *  of a `return` (`position`), or a bare call to a private operation whose
 *  body reads `currentUser` (`actor`).  In body order. */
export interface OpSelfCallHit {
  readonly kind: "position" | "actor";
  readonly agg: AggregateIR;
  readonly op: OperationIR;
  readonly eName: string;
}

export function opSelfCallHits(ctx: BoundedContextIR): OpSelfCallHit[] {
  const out: OpSelfCallHit[] = [];
  for (const agg of ctx.aggregates) {
    for (const op of agg.operations as OperationIR[]) {
      // Every statement the body reaches, branch bodies included —
      // `walkStmtsDeep`, not a top-level `for`, because a self-call inside an
      // `if` branch renders in exactly the same non-tail position.
      const bodyStmts: StmtIR[] = [];
      for (const top of op.statements) walkStmtsDeep(top, (n) => bodyStmts.push(n));
      for (const s of bodyStmts) {
        // The single allowed site: an op-call that IS the whole value of a
        // `return` (tail passthrough).  Decided per STATEMENT, so a branch's
        // own `return this.<op>()` keeps the carve-out.
        const allowed = s.kind === "return" && isOperationSelfCall(s.value) ? s.value : undefined;
        eachStmtExpr(s, (e) => {
          if (e === allowed || !isOperationSelfCall(e)) return;
          out.push({ kind: "position", agg, op, eName: e.name });
        });
      }
      // A BARE call statement to a private operation is emitted on vanilla
      // as `record = __op_<name>(record, …)` — a pure struct transform in
      // the caller's module.  That helper is `defp`-local and takes no actor,
      // and the CALLER binds `current_user` only when its OWN body reads the
      // principal, so a callee whose body reads `currentUser` would render an
      // unbound `current_user` — `mix compile` fails with "undefined
      // variable".  Independent of the call-position rule above: this one is
      // about the CALLEE's body, not the call's syntactic slot.
      for (const s of op.statements) {
        walkStmtsDeep(s, (inner) => {
          if (inner.kind !== "call" || inner.target !== "private-operation") return;
          const callee = (agg.operations as OperationIR[]).find((o) => o.name === inner.name);
          if (!callee?.statements.some(stmtReadsCurrentUser)) return;
          out.push({ kind: "actor", agg, op, eName: inner.name });
        });
      }
    }
  }
  return out;
}

export function validateElixirOpSelfCallPosition(
  sys: DeclaredSystemIR,
  diags: LoomDiagnostic[],
): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const m of sys.subdomains) for (const c of m.contexts) ctxByName.set(c.name, c);

  for (const dep of sys.deployables) {
    const gatesPosition = platformBackendOwnedBy(
      dep.platform,
      "call:op-self-non-tail@operation",
      "loom.vanilla-op-call-position",
    );
    const gatesActor = platformBackendOwnedBy(
      dep.platform,
      "call:private-op-reads-principal@operation",
      "loom.vanilla-op-call-actor",
    );
    if (!gatesPosition && !gatesActor) continue;
    for (const ctxName of dep.contextNames) {
      const ctx = ctxByName.get(ctxName);
      if (!ctx) continue;
      for (const hit of opSelfCallHits(ctx)) {
        if (hit.kind === "position") {
          if (!gatesPosition) continue;
          diags.push({
            severity: "error",
            code: "loom.vanilla-op-call-position",
            message: diagMessage("loom.vanilla-op-call-position", {
              ctxName,
              name: hit.agg.name,
              opName: hit.op.name,
              eName: hit.eName,
            }),
            source: `${sys.name}/${dep.name}`,
            origin: dep.origin,
          });
        } else {
          if (!gatesActor) continue;
          diags.push({
            severity: "error",
            code: "loom.vanilla-op-call-actor",
            message: diagMessage("loom.vanilla-op-call-actor", {
              ctxName,
              name: hit.agg.name,
              opName: hit.op.name,
              eName: hit.eName,
            }),
            source: `${sys.name}/${dep.name}`,
            origin: dep.origin,
          });
        }
      }
    }
  }
}

/** True when any expression this statement roots (at any depth) reads the
 *  request principal. */
function stmtReadsCurrentUser(s: StmtIR): boolean {
  let found = false;
  walkStmtExprsDeep(s, (e) => {
    if (e.kind === "ref" && e.refKind === "current-user") found = true;
  });
  return found;
}

// `shape: embedded` reference collections (`X id[]`) map on java: the jsonb
// id-array column rides a per-target `AttributeConverter`
// (`<Target>IdJsonListConverter`, emitted in the context package) that unwraps the
// `List<XId>` to its bare `value`s, so the Jackson FormatMapper serialises
// `["v1","v2"]` — the same physical jsonb shape .NET / node / elixir produce.
// Nested part-in-part containments (single AND collection) likewise map
// (`directParentOf`).  There is no gate: `loom.java-embedded-refcoll-unsupported`
// has no raise site, and `test/generator/java/generator-java-shapes.test.ts`
// pins that it is never raised.

// ---------------------------------------------------------------------------
// M-T6.36 — the two `loom.java-{workflow-instance,projection}-field-unsupported`
// gates USED TO LIVE HERE, and were retired 2026-08-31 as PHANTOMS.
//
// Both refused an ENTITY (containment-part) typed read-model field.  The
// mission asked for the refused shapes to be emitted; probing the premise on
// fresh `main` showed there is nothing to emit, because the shape is
// UNREACHABLE.  A part type resolves only inside its own aggregate
// (`src/language/ddd-scope.ts`), so `projection P { line: Line }` and
// `workflow W { line: Line }` both fail at phase ③ with `Could not resolve
// reference to NamedDecl named 'Line'` — on EVERY platform, before any
// java-specific check runs.  A backend-named code for a shape the language
// refuses is the M-T5.21 §Symptom 1 lie in its purest form: it made java read
// as uniquely limited and carried two rows in the open-gap register that
// nothing could ever drain.
//
// The emitters keep their `guardInstanceField` / `guardProjectionField` throws
// as internal invariants (that is what an unreachable arm should be), and
// `test/generator/java/generator-java-readmodel-gates.test.ts` now pins the
// unreachability at the scope layer — so if that rule ever widens, the gap
// becomes visible again as a test failure rather than as silent output.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// C# member-vs-type name collisions on the dotnet backend (F11).
//
// THE DEFECT.  `src/generator/dotnet/emit/entity.ts` puts every declared
// member of an aggregate into a bare C# member position on the aggregate
// class — `upperFirst(name)` for a field/derived/containment property, a
// function, or an operation method — while the SAME class body references its
// sibling TYPES by simple name (`Comment._Create(...)`, `CommentId.New()`,
// `Severity.Low`).  C# resolves a simple name in EXPRESSION position
// against the enclosing class's members FIRST, so a member whose C# name
// equals one of those type names hides the type and the reference stops
// compiling:
//
//   aggregate Issue { contains comments: Comment[]
//                     operation comment(author: string, body: string) { … }
//                     entity Comment { … } }
//
//   public void Comment(string author, string body) {
//       _comments.Add(Comment._Create(…));   // CS0119: 'Issue.Comment(string,
//   }                                        // string)' is a method, which is
//                                            // not valid in the given context
//
// A field-shaped collision fails the same way with a different code — a
// `comment: string` beside `entity Comment` makes `Comment._Create` read as
// `string._Create` (CS1061).  Both were reproduced under
// `dotnet build /warnaserror`; neither produces any diagnostic from codegen,
// so today the failure surfaces only in a compile tier (or, for a user, as a
// build error in generated code they did not write).
//
// WHY THIS REFUSES INSTEAD OF RENAMING.  The .NET emitter's only naming
// escape is `escapeCsharpIdent` — `@case`, a VERBATIM IDENTIFIER that is
// lexically the same identifier, so it renames nothing.  There is no
// member-renaming precedent to follow, and inventing one would move more
// than the C# member: an operation's name is also its route segment, its
// `<Op>Command` / `<Op>Handler` type names and its wire path, so a silent
// `comment` → `AddComment` would move the HTTP surface on dotnet alone.  A
// rename that changes the wire to fix a compile error is the same trade
// `loom.java-reserved-identifier-unsupported` rejected above.
//
// WHERE THE LINE IS, AND WHY IT IS NOT "ANY EQUAL NAME".  C# deliberately
// permits the "Color Color" case (§12.8.7.2): a FIELD or PROPERTY whose own
// type is the type it shadows still resolves both ways, so `public Kind Kind`
// beside `enum Kind` and `public Money Money` beside a `Money` value object
// compile — probed, not assumed.  Firing on those would refuse models that
// build today, so a property-shaped member is exempt exactly when its emitted
// C# type IS the colliding type.  A method never gets that rescue (the rule
// covers fields/properties only), and a COLLECTION property does not either:
// `IReadOnlyList<Comment> Comment` has type `IReadOnlyList<Comment>`, not
// `Comment`.
//
// SCOPED TO THE AXIS THE LIMITATION LIVES ON: it fires only for a context
// hosted by a `platform: dotnet` deployable.  The same model on node / python
// / elixir / java is untouched — none of them scope member names against type
// names this way.
// ---------------------------------------------------------------------------

/** Simple C# type name the dotnet emitter renders for `t`, or null when it
 *  is not a user-declared type (a primitive, a collection wrapper, …).  Used
 *  ONLY for the "Color Color" exemption, so a null answer just means "no
 *  exemption" — it never widens what the gate refuses. */
function csDeclaredTypeName(t: TypeIR): string | null {
  if (t.kind === "optional") return csDeclaredTypeName(t.inner);
  // A collection property's C# type is `IReadOnlyList<T>`, not `T`, so the
  // Color-Color rule does not apply to it.
  if (t.kind === "array") return null;
  if (t.kind === "id") return `${t.targetName}Id`;
  if (t.kind === "enum" || t.kind === "valueobject" || t.kind === "entity") return t.name;
  return null;
}

/** Every C# type name an aggregate class body in `ctx` references by SIMPLE
 *  name in EXPRESSION position — the only position a same-named member can
 *  hide it from: its own part classes (`Comment._Create(…)`,
 *  `Comment.FromSnapshot(…)`), the enums (`Severity.Low`) and the id classes
 *  (`IssueId.New()`).  Other aggregates and THEIR parts are deliberately
 *  absent — each aggregate gets its own `Api.Domain.<Plural>` namespace, which
 *  this file does not import, so a name equal to a foreign part is not a
 *  collision.
 *
 *  Value objects and events are ALSO absent (M-T6.69).  The emitter only ever
 *  names them in TYPE position — a declaration (`public Amount Price`), a
 *  parameter, or `new Amount(…)` / `new Filed(…)`, where `new` binds a type
 *  and member lookup never runs — so a member called `Amount` beside
 *  `valueObject Amount` compiles.  Refusing it was an over-fire that took the
 *  most canonical DDD shape (`amount: decimal` beside a `Amount` value object)
 *  off .NET alone; `dotnet build /warnaserror` of that shape — plus a method
 *  `amount()` and an operation named after its own emitted event — is clean,
 *  and the compile-tier fixture `name-collision-neighbours.ddd` pins it. */
function csVisibleTypeNames(ctx: BoundedContextIR, agg: AggregateIR): Set<string> {
  const names = new Set<string>([agg.name]);
  for (const p of agg.parts) names.add(p.name);
  for (const e of ctx.enums) names.add(e.name);
  // `Api.Domain.Ids` holds an id class per aggregate AND per part.
  for (const a of ctx.aggregates) {
    names.add(`${a.name}Id`);
    for (const p of a.parts) names.add(`${p.name}Id`);
  }
  return names;
}

/** Every `.ddd`-declared member of `agg` (and of its parts) the dotnet
 *  emitter puts in a bare C# MEMBER position, as
 *  `[what, owner, name, exemptType]`.  `exemptType` is the type name that
 *  rescues the member under the Color-Color rule, or null for a method-shaped
 *  member, which never gets one. */
function csMemberPositions(agg: AggregateIR): [string, string, string, string | null][] {
  const out: [string, string, string, string | null][] = [];
  const holder = (
    owner: string,
    h: { fields: FieldIR[]; contains: ContainmentIR[]; derived: DerivedIR[] },
  ): void => {
    for (const f of h.fields) out.push(["field", owner, f.name, csDeclaredTypeName(f.type)]);
    for (const c of h.contains)
      out.push(["containment", owner, c.name, c.collection ? null : c.partName]);
    for (const d of h.derived)
      out.push(["derived field", owner, d.name, csDeclaredTypeName(d.type)]);
  };
  holder(agg.name, agg);
  for (const fn of agg.functions) out.push(["function", agg.name, fn.name, null]);
  // The canonical `create` / `destroy` never emit a `.ddd` name as a method —
  // they are `Create` / the repository's `DeleteAsync` — so only NAMED
  // operations are at risk.
  for (const op of agg.operations)
    if (!op.canonical) out.push(["operation", agg.name, op.name, null]);
  for (const part of agg.parts) {
    holder(`${agg.name}.${part.name}`, part);
    for (const fn of part.functions)
      out.push(["function", `${agg.name}.${part.name}`, fn.name, null]);
  }
  return out;
}

/** Members the dotnet emitter GENERATES on every aggregate root class
 *  (`emit/entity.ts`): the `Inspect` debug-string property and the
 *  `ToString()` override that returns it, the `DomainEvents` read-only list
 *  and the `PullEvents()` drain.  A `.ddd` member whose C# name equals one of
 *  them is a second declaration of the same name in one class body — CS0102
 *  (or CS0111 for a same-signature method) — whatever its kind or type, so no
 *  Color-Color exemption applies.  `Id`, `RowVersion` and `Create` are not here:
 *  `id` / `create` are keywords, and a declared `rowVersion` is refused by
 *  `loom.version-field-collision` before it reaches the backend. */
const CS_GENERATED_ROOT_MEMBERS: ReadonlySet<string> = new Set([
  "Inspect",
  "ToString",
  "DomainEvents",
  "PullEvents",
]);

/** Members the dotnet emitter generates on every entity PART class: the
 *  `ParentId` back-reference to the owning aggregate. */
const CS_GENERATED_PART_MEMBERS: ReadonlySet<string> = new Set(["ParentId"]);

/** Root namespaces each resource client's NuGet package brings into every
 *  compilation of the dotnet project, by the resource's storage `type`.  A
 *  `using`-imported domain type loses a simple-name lookup to a namespace of
 *  the same name declared at the global level, so a domain type spelled like one
 *  of these cannot be named by the generated code.  `Org` is
 *  `BouncyCastle.Cryptography`'s root, reached through MailKit / MimeKit. */
const CS_PACKAGE_ROOT_NAMESPACES: Readonly<Record<string, { pkg: string; roots: string[] }>> = {
  smtp: { pkg: "MailKit (MimeKit, BouncyCastle)", roots: ["Org", "MailKit", "MimeKit"] },
  s3: { pkg: "AWSSDK.S3", roots: ["Amazon"] },
  ses: { pkg: "AWSSDK.SimpleEmail", roots: ["Amazon"] },
  rabbitmq: { pkg: "RabbitMQ.Client", roots: ["RabbitMQ"] },
  sendgrid: { pkg: "SendGrid", roots: ["SendGrid"] },
};

/** The domain types the dotnet emitter declares by simple name in a context. */
function csDeclaredTypeNames(ctx: BoundedContextIR): [string, string][] {
  const out: [string, string][] = [];
  for (const a of ctx.aggregates) {
    out.push(["aggregate", a.name]);
    for (const p of a.parts) out.push(["entity part", p.name]);
  }
  for (const v of ctx.valueObjects) out.push(["value object", v.name]);
  for (const e of ctx.enums) out.push(["enum", e.name]);
  for (const e of ctx.events) out.push(["event", e.name]);
  return out;
}

function reportPackageNamespaceClashes(
  sys: DeclaredSystemIR,
  dep: DeclaredSystemIR["deployables"][number],
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  seen: Set<string>,
): void {
  const storeType = new Map(sys.storages.map((s) => [s.name, s.type] as const));
  const roots = new Map<string, { pkg: string; resource: string }>();
  for (const r of sys.dataSources) {
    if (!dep.dataSourceNames.includes(r.name)) continue;
    if (r.kind !== "objectStore" && r.kind !== "queue" && r.kind !== "mailer") continue;
    const entry = CS_PACKAGE_ROOT_NAMESPACES[storeType.get(r.storageName) ?? ""];
    if (!entry) continue;
    for (const root of entry.roots)
      if (!roots.has(root)) roots.set(root, { pkg: entry.pkg, resource: r.name });
  }
  if (roots.size === 0) return;
  for (const [what, name] of csDeclaredTypeNames(ctx)) {
    const hit = roots.get(name);
    if (!hit) continue;
    const key = `pkg/${ctx.name}/${what}/${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    diags.push({
      severity: "error",
      message: diagMessage("loom.dotnet-name-collision#package-namespace", {
        what,
        name,
        ctxName: ctx.name,
        resource: hit.resource,
        package: hit.pkg,
      }),
      source: `${sys.name}/${ctx.name}/${name}`,
      code: "loom.dotnet-name-collision",
    });
  }
}

/** Two member positions of one owner that C# spells identically
 *  (`qty` and `Qty`: the emitter upper-cases the first letter).  Identical
 *  `.ddd` names are `loom.member-name-collision`'s business. */
function reportMemberPairs(
  sys: DeclaredSystemIR,
  ctxName: string,
  positions: [string, string, string, string | null][],
  diags: LoomDiagnostic[],
  seen: Set<string>,
): void {
  const first = new Map<string, [string, string]>();
  for (const [what, owner, name] of positions) {
    const member = upperFirst(name);
    const key = `${owner}/${member}`;
    const prior = first.get(key);
    if (!prior) {
      first.set(key, [what, name]);
      continue;
    }
    if (prior[1] === name) continue;
    const id = `pair/${ctxName}/${key}/${name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    diags.push({
      severity: "error",
      message: diagMessage("loom.dotnet-name-collision#member-pair", {
        what,
        owner,
        name,
        member,
        other: `${prior[0]} '${prior[1]}'`,
        ctxName,
      }),
      source: `${sys.name}/${ctxName}/${owner}`,
      code: "loom.dotnet-name-collision",
    });
  }
}

export function validateDotnetNameCollisions(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const m of sys.subdomains) for (const c of m.contexts) ctxByName.set(c.name, c);
  // One diagnostic per offending NAME, not per hosting deployable — two dotnet
  // deployables serving the same context describe one defect, not two.
  const seen = new Set<string>();
  for (const dep of sys.deployables) {
    if (!platformHasBackendScope(dep.platform, "names:csharp-members")) continue;
    for (const ctxName of dep.contextNames) {
      const ctx = ctxByName.get(ctxName);
      if (!ctx) continue;
      reportPackageNamespaceClashes(sys, dep, ctx, diags, seen);
      for (const agg of ctx.aggregates) {
        const types = csVisibleTypeNames(ctx, agg);
        const positions = csMemberPositions(agg);
        reportMemberPairs(sys, ctxName, positions, diags, seen);
        for (const [what, owner, name, exemptType] of positions) {
          const member = upperFirst(name);
          const generated =
            owner === agg.name ? CS_GENERATED_ROOT_MEMBERS : CS_GENERATED_PART_MEMBERS;
          // A `derived inspect` IS the generated `Inspect` — the declared
          // override enrichment keeps in place of the synthesized one — so it
          // is the one member that may carry that name.
          const isInspectOverride = what === "derived field" && name === "inspect";
          if (generated.has(member) && !isInspectOverride) {
            const key = `${ctxName}/${owner}/${what}/${name}`;
            if (seen.has(key)) continue;
            seen.add(key);
            diags.push({
              severity: "error",
              message: diagMessage("loom.dotnet-name-collision#generated-member", {
                what,
                owner,
                name,
                member,
                ctxName,
              }),
              source: `${sys.name}/${ctxName}/${owner}`,
              code: "loom.dotnet-name-collision",
            });
            continue;
          }
          if (!types.has(member)) continue;
          // "Color Color": a property whose own C# type IS the shadowed type
          // still resolves both ways, so it is not a collision.
          if (exemptType === member) continue;
          const key = `${ctxName}/${owner}/${what}/${name}`;
          if (seen.has(key)) continue;
          seen.add(key);
          diags.push({
            severity: "error",
            message: diagMessage("loom.dotnet-name-collision", {
              what,
              owner,
              name,
              member,
              ctxName,
            }),
            source: `${sys.name}/${ctxName}/${owner}`,
            code: "loom.dotnet-name-collision",
          });
        }
      }
    }
  }
}
