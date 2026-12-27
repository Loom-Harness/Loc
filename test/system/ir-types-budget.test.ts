import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { irTypeModules } from "../_helpers/ir-types-source.js";

// ---------------------------------------------------------------------------
// Line budget for the IR vocabulary under `src/ir/types/`.
//
// The IR is one module per declaration area, re-exported by `loom-ir.ts`, so
// parallel changes to different areas touch different files.  A module over
// the budget is the single-file shape coming back: split it along a
// declaration boundary and re-export the new module from the barrel.  The
// barrel itself declares nothing, so every declaration lives in a module this
// budget covers.
//
// The optional-member count is pinned per module and only moves down.  An
// optional field cannot tell "not applicable to this node" from "this
// construction site forgot to set it"; each one removed is a field made
// required, folded into a discriminated union, or derived on demand.  A new
// optional fails here until its module's row is raised in review with the
// reason the field is genuinely absent on some nodes.
// ---------------------------------------------------------------------------

const BUDGET = 800;
const OPTIONAL_MEMBERS: Readonly<Record<string, number>> = {
  // One block per module, a blank line apart, so parallel slices that lower
  // different rows merge without touching each other's lines.

  // Kept: a save-time precondition's `capabilityOrigin` is absent on a
  // hand-written one (only a capability splice has an origin), the `builtin`
  // mark, absent on every aggregate a model declares, and an aggregate's
  // `derivedSurface`, absent outside a deployable's view of it.  An
  // observer's `guard` is absent without a `when`, its `capabilityOrigin` on a
  // hand-written one, as for a precondition, and an
  // `in { … }` test line's `tenant` and `reason` (each absent when the line omits it).
  // A `fail send` test line's `context` is absent when the author writes the
  // record unqualified.  An aggregate's `readObservers` are absent when it
  // declares none, and a read observer's `tags` (every tag), `guard` and
  // `capabilityOrigin` as for an observer.
  // A stamp assignment's `capability` is absent on one an aggregate's own
  // `stamp` block writes.  An aggregate's `activeUniqueKey` is absent on every
  // aggregate but the system's membership table.  An aggregate's
  // `rowScopeSplit` is absent where no level rule narrows its rows, and each of
  // its two halves where none narrows that access.  Its `reachSlot` is absent
  // where the reach has a tenant floor to sit on, or no rule narrows a read.
  // `derivedSurface.writtenRoutes` is absent on a frozen backend's view, which
  // derives every route.
  "aggregate.ts": 30,

  // Kept: the read clauses a find may lack (`requires`, `filter`,
  // `criterionRef`, `defaultSort`) and its four synthesis flags, the history
  // find, a policy rule's `when` (absent = every caller) and `where` (absent = the
  // whole level), a row rule's `crossTenant` mark (absent = a share), an event's
  // `crossTenant` mark (absent = a tenant event), a channel's key, a
  // union payload's variants, a monomorphized payload's carrier, a domain
  // service op's return and its `origin` (absent on a synthesised op), a retrieval's criterion,
  // the shared `Bypassing`
  // stance, `readsDefaultDenied`, `readsBeforeWrites` (absent on a frozen
  // backend's view of the context), and the enrichment-derived maps and sibling
  // pools (absent on a loose, single-context lowering), a seed row's
  // `label` (absent on an unlabelled row), the marks of a declaration that
  // belongs to no one context: a payload's `systemLevel` and the `builtin` of an
  // enum, value object and payload (absent on a context's own declaration),
  // `joinsTenancy` with its registry (absent on a context that writes no
  // `has multitenancy`, or names none), and a context's own `readObservers`
  // (absent when it declares none).  `derivedSurface.writtenRoutes` is absent on
  // a frozen backend's view, which derives every route.
  "context.ts": 31,

  // Kept: a binding's per-kind knobs (absent = not declared, which the
  // capability check tells apart from a declared knob), a frontend's target /
  // design / ui binding, a backend's realization axes, `auth`, `favicon`, and
  // the subdomain's `migrationsOwner` (absent for a frontend-only subdomain),
  // and a gateway's `gathers` / `apps` (absent on every other deployable, and
  // `apps` on a gateway that lists none), and a subdomain's `sensitivityTags`
  // (absent when it declares no `sensitivity` catalogue), and a deployable's
  // `tenant` source (absent when it declares no `tenant:` clause) and its
  // `adapterNames` (absent when it binds no adapter, so a model without ports
  // lowers to the IR it always did).
  "deployment.ts": 21,

  // `exists` carries `forWrite` (only on `for write`), `read` (only in an
  // in-app gate position; a query-position quantifier has no read) and
  // `ignoring` (only on the registry's derived member read); a `paren`
  // carries `can` only where a permission query `can o.op()` lowered to it (its
  // `row` is absent where the query asks about a lambda's parameter), and
  // `exposed` only where the author wrote `exposed(…)`; `answersId` only on a `create` call; a
  // store action's reference and call carry `awaits` only where the action
  // awaits; a literal carries `origin` only where it is the
  // unknown-permission sentinel, and an `object` `absent` only
  // where a constructed command leaves an optional field out.  A
  // variant arm carries `ok` only when it is the `Ok` arm of an operation that
  // answers nothing.  A value object's `call` and an `object` carry `withCopy`
  // only where the author wrote `x with { … }`, which a frozen target refuses.
  "expr.ts": 47,

  // Kept: `AssociationIR.unchecked` is absent on a checked collection; the join table
  // reads it to leave the target column without a foreign key.  `UniqueKeyIR.ignoring`
  // is absent on every key but `unique (…) ignoring tenantOwned`.
  // `OperationIR.patch` is absent on every operation whose body has no `patch(…)`.
  // `FieldIR.exposed` is set only where the author wrote the opt-out.  A field's
  // `subjectField` is absent unless its `sensitive(…)` is written `of <field>`.
  // `OperationIR.rateLimit`: present only under a `rateLimited(…)` clause.
  "members.ts": 16,
  // `Masked.maskUnless`: absent on every field that declares no `mask unless`.
  // An event's `capabilities` is absent when it carries none, and the
  // `declaredPublished` mark on an event, enum, value object and record when
  // the declaration is internal to its context.  A resource binding's
  // `keyPrefix` and `ttl` are absent when not declared.  A system's `roles`
  // is absent when it declares no catalogue.  An aggregate's
  // `writeScopeFilter` is absent where nothing narrows its writes beyond its
  // reads, and its `observers` when it declares no `observe` member.
  "lowered.ts": 8,

  // `UnresolvedTypeSite`/`LoweringViolation` carry `origin` through `Sourced`.
  // Kept: the table move's two contexts (qualified form only), an enum rename's
  // context (absent at root level), the raw brand, a subscription's channel
  // (absent = implicit in-process) and projection (absent = workflow saga),
  // the enriched overlay's sibling value objects, and an enriched system's
  // `tenancyViews` (absent unless it declares several tenancies).
  // A projection fill step is one of `empty`, a copy (with an optional
  // `where`), or a word the validator refuses: three members absent on the
  // other forms.
  "model.ts": 11,

  // A page's api call carries `paged` only on a list read that answers one page,
  // `responseType` only on an explicit route, `tenantLink` only on a link to a
  // link-only route in a ui with a tenant switcher, `startsWorkflow` only on a
  // workflow's start route named as a `WorkflowForm` operand, `bare` only where
  // it is named and not called, and `sent` only on the subject of a `match
  // await`: its `answer` is absent where the route answers nothing, `idObject`
  // where the answer is no id, `ifMatch` where no row version guards the write.
  "page-api.ts": 9,

  // `ProjectionQueryIR.rowMasks` and `joinMasks` are absent on every projection
  // no mask nulls in part; the frozen refusal reads the first.
  "projection.ts": 12,

  "queries.ts": 0,

  // Kept: an operation `emit`'s `inOrg`, absent on every emit outside a
  // `with currentTenant = …` block (the event is raised in the
  // operation's own tenant).
  // A returned match arm's `arms`: present only where the arm's value is itself
  // a `match`.  A `requires`' `maskLookup`: present only on the gate enrichment
  // puts ahead of a lookup by a masked field.  A store action's call carries
  // `awaits` only where the action awaits.
  "stmt.ts": 13,

  // Kept: the declared-or-absent system blocks (`user`, `auth`,
  // `theme`, the service principals — absent keeps a system that declares
  // none byte-identical), each theme token (absent = the design pack's default), the OIDC
  // endpoints a preset may leave unset, the auth preset name, the principal's
  // tenancy registry, the tenancy block's two bindings (a block may bind
  // neither, and a system may declare no block) and the membership entry's
  // `inviteTtl:` (absent = the default lifetime) and `founderRole:` (absent =
  // a founded tenant invites nobody), and a storage's instance /
  // connection (absent = derived by the orchestrator), the system's
  // `adapters` (absent when it declares none) and an adapter's `use:` storage
  // (absent when it reaches no `restApi`).
  "system.ts": 30,

  // A requirement's long-form body: every key but `type` and `title` is
  // optional in the source.  A promise's `sweepNotRun` is absent wherever the
  // conformance gate's attack sweep ran.
  "traceability.ts": 13,
  "language.ts": 2,

  // `TypeIR.primitive.max`: present only on a `bytes(max: N)`.
  // Kept: `unchecked` on the `id` arm is absent on a checked reference.
  "types.ts": 5, // `entity.createAnswer`: set only on what a `create` over an api answers

  // `RouteIR.sends`: present only on a `send <Ctx>.<Record>` route;
  // `UiIR.frames`: absent when the ui declares no `frame:`; `FrameIR.markup`:
  // absent for `frame: none` (which removes the inherited frame) and for an
  // extern frame; `FrameIR.externPath`: present only on
  // `frame: extern from "<path>"`; `UiIR.subframes`: absent when the ui declares
  // no `subframe:`; `RouteIR.origin`: present only on a route a macro wrote.
  // `UiIR.readModelListeners`: absent when the ui listens to no read model.
  // `ApiIR.baseReadSlots`: present only on an emission's view that dropped a
  // written base read from `routes`.
  "ui.ts": 20,

  // `QueryHandlerIR.origin`: present only on a handler a macro wrote;
  // `CommandHandlerIR.isolation`: present only on `isolation(<level>)`;
  // `WorkflowIR.instanceTenancy`: present only on a workflow whose instance
  // rows carry a tenant; `branchAnswer` (a create, a command and a query handler):
  // present only on a body that answers from the branches of its last statement
  // in a form the frozen targets refuse;
  // `rateLimit` (command handler, query handler, create):
  // present only on a header with a `rateLimited(…)` clause.
  "workflow.ts": 19,

  // `projection-let`'s `args` (only a parameterised query-time projection) and
  // `single` (only `P.get()`), and `op-call`'s `fromRecord` (only `update(cmd)`).
  // A `factory-let`'s `bypassAll` / `bypassCaps` are absent on a create
  // written without `ignoring`.
  "workflow-stmt.ts": 19,
};

/** `name?:` property signatures anywhere in one module's text. */
function optionalMembers(fileName: string, text: string): number {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  let n = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertySignature(node) && node.questionToken) n++;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return n;
}

const typesDir = path.resolve(import.meta.dirname, "..", "..", "src", "ir", "types");

describe("IR types — per-module line budget", () => {
  const files = fs.readdirSync(typesDir).filter((f) => f.endsWith(".ts"));

  it("every module under src/ir/types/ stays within the budget", () => {
    expect(files.length).toBeGreaterThan(10);
    const over = files
      .map((f) => [f, fs.readFileSync(path.join(typesDir, f), "utf8").split("\n").length] as const)
      .filter(([, n]) => n > BUDGET);
    expect(over, `modules over ${BUDGET} lines`).toEqual([]);
  });

  it("loom-ir.ts only re-exports — it declares nothing of its own", () => {
    const code = fs
      .readFileSync(path.join(typesDir, "loom-ir.ts"), "utf8")
      .split("\n")
      .filter((l) => l.trim() !== "" && !l.startsWith("//"));
    expect(code.every((l) => /^export \* from "\.\/[\w-]+\.js";$/.test(l))).toBe(true);
    // Every module the barrel names, and `lowered.ts`, which it must not.
    expect(irTypeModules().length).toBe(code.length + 1);
  });

  it("the scanner counts optional members, not optional parameters", () => {
    expect(optionalMembers("a.ts", "interface A { x?: number; y: string; z?: { w?: 1 } }")).toBe(3);
    expect(optionalMembers("a.ts", "function f(x?: number) {}")).toBe(0);
  });

  it("the per-module optional-member count matches the pinned map exactly", () => {
    const live = Object.fromEntries(
      irTypeModules().map((f) => [
        path.basename(f),
        optionalMembers(f, fs.readFileSync(f, "utf8")),
      ]),
    );
    expect(
      live,
      "An optional member was added or removed: lower the row for a removal; " +
        "raise it only with the reason the field is genuinely absent on some nodes.",
    ).toEqual(OPTIONAL_MEMBERS);
  });
});
