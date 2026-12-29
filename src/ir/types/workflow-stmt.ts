import type { RepoOp } from "../../util/repository-contract.js";
import type { Bypassing, LoadPlanIR, SortTermIR } from "./context.js";
import type {
  ExprIR,
  KeyedRead,
  RepoReadSource,
  VariantArmBinding,
  VariantSubject,
} from "./expr.js";
import type { Written } from "./origin.js";
import type { ElseBranch, Messaged, PathIR } from "./stmt.js";
import type { Sourced, TypeIR } from "./types.js";

/** What an `if let` source does: one of the optional repository reads, or
 *  `bound` — narrowing an optional binding already in scope (no read). */
export type IfLetOp =
  | Extract<RepoOp, "select-one" | "load-by-key-optional" | "load-optional">
  | "bound";

/** The local a mutating call statement binds its value to
 *  (`let r = a.withdraw(x)`).
 *
 *  `errorVariants` lists the wire tags of the result union's `error` variants
 *  (empty when the result has none).  When it is non-empty the call's
 *  mutations are TENTATIVE (D-FAILURE-MODEL: an operation that answers its
 *  error leaves no trace): the body must `match` the result, and the
 *  aggregates the call mutates are saved at the end of each arm that is not an
 *  error variant — never at the body's exit, and never in an error arm.  Like
 *  a `match` arm's `isError`, error-ness is resolved where the error
 *  declarations are in scope (lowering), so it is carried here. */
export interface CallResultBindingIR extends Written {
  name: string;
  type: TypeIR;
  errorVariants: string[];
}

/** A call statement's `let`-bound result (`let r = a.withdraw(x)`); absent on
 *  the bare statement form. */
export interface ResultBound {
  result?: CallResultBindingIR;
}

export type WorkflowStmtIR = (
  | ({ kind: "precondition"; expr: ExprIR; source: string } & Messaged)
  | {
      kind: "requires";
      expr: ExprIR;
      source: string;
      /** Set on the gate enrichment prepends to a handler that reads this
       *  aggregate (`policy { read X requires … }`, `applyHandlerReadGates`).
       *  It authorizes the READ only, so `validateDefaultDeny` does not count
       *  it as the handler's own exposure gate. */
      readGateOf?: string;
      /** Set on the write gate enrichment prepends to a body whose calls together put
       *  what the caller sent into a `mask unless` field (`withRequestGates`,
       *  `src/ir/enrich/mask-gates.ts`): `<Entity>.<field>`.  It is no exposure gate
       *  either, as on an operation. */
      maskWriteOf?: string;
    }
  | {
      kind: "emit";
      eventName: string;
      fields: { name: string; value: ExprIR }[];
    }
  | {
      kind: "factory-let";
      name: string;
      aggName: string;
      fields: { name: string; value: ExprIR }[];
      /** `Agg.create(…) ignoring X` / `ignoring *`: the named capabilities do
       *  not stamp this row, and `fields` supplies what they would have
       *  (`ir/plan/imported-stamps.ts`). */
      bypassAll?: boolean;
      bypassCaps?: string[];
    }
  | ({
      kind: "repo-let";
      name: string;
      repoName: string;
      aggName: string;
      /** What the call does (`util/repository-contract.ts`).  Emitters
       *  dispatch on it; `method` is kept for a declared find's own name and
       *  a natural-key read's method (`findBySku`). */
      op: RepoOp;
      method: string;
      args: ExprIR[];
      returnType: TypeIR;
      // A criterion read (`op: "select-one"`) runs the shared retrieval with
      // limit 1, `args` carrying the criterion's arguments; a keyed or widened
      // read runs the method `method` names.
    } & RepoReadSource)
  | {
      kind: "expr-let";
      name: string;
      type: TypeIR;
      expr: ExprIR;
    }
  | {
      // `let h = Repo.history(id)` — bind the audit trail of one row
      // (docs/audit.md).  Its own kind rather than a `repo-let` op: the
      // result is not the row, and every backend serves it from the audit
      // table through the same three steps as the history route (the read
      // gate, reachability through the entity read, the masked-field drop).
      kind: "history-let";
      name: string;
      repoName: string;
      aggName: string;
      id: ExprIR;
    }
  | {
      // `let e = Accounts.events(id)` — bind one page of an event-sourced
      // row's stored events, oldest first (`util/event-stream.ts`).  Its own
      // kind for the reason `history-let` is: the result is not the row, and
      // it is served through the history read's steps (the read gate,
      // reachability through the entity read) before the stream is paged.
      kind: "event-stream-let";
      name: string;
      repoName: string;
      aggName: string;
      id: ExprIR;
    }
  | {
      // `let xs = Fulfillment.instances()` / `let x = Fulfillment.instance(k)`
      // — a workflow's instance rows, read the way the workflow's instance
      // routes read them (the workflow's read gate, the instance wire shape).
      // `one` answers the row or the not-found 404.
      kind: "instance-let";
      name: string;
      workflowName: string;
      /** `all` reads every instance; `one` reads the instance keyed by `key`. */
      read: { op: "all" } | { op: "one"; key: ExprIR };
    }
  | {
      // `let xs = OrderBoard.all()` / `let x = OrderBoard.get(k)` — a folded
      // projection's rows, read the way its read routes read them (the
      // projection's `requires` gate, its fold tenancy, the wire shape).
      // `one` answers the row or the not-found 404.
      kind: "projection-let";
      name: string;
      projectionName: string;
      /** `all` reads every row; `one` reads the row keyed by `key`. */
      read: { op: "all" } | { op: "one"; key: ExprIR };
      /** The arguments of a parameterised query-time projection
       *  (`Cheap(5).all()`), in declared order; absent for a projection with
       *  no parameters. */
      args?: ExprIR[];
      /** `P.get()` / `P(args).get()` — the one row of a whole-table
       *  aggregation, read with `op: "all"` and bound as a single row. */
      single?: true;
    }
  | ({
      // `let xs = Repo.all(<Retrieval>(args), page?)` — bind the named
      // query bundle's result array (retrieval.md).  Distinct from
      // `repo-let` (which forbids array returns): a `repo-run` is always
      // an aggregate array, consumable only by a `for-each` loop.  Its
      // `ignoring` stance is the inline read's (`Bypassing`).
      kind: "repo-run";
      name: string;
      repoName: string;
      aggName: string;
      /** Always `select-many`: a run binds the matching rows. */
      op: Extract<RepoOp, "select-many">;
      retrievalName: string;
      retrievalArgs: ExprIR[];
      page?: { offset?: ExprIR; limit?: ExprIR };
      /** Set when this `repo-run` was lowered from `Repo.all(<Criterion>)`
       *  (criterion.md, use site 3) rather than `Repo.all(<Retrieval>)`.  The
       *  enrich pass synthesises a `RetrievalIR` named `retrievalName` (=
       *  `findAllBy<Criterion>`) from `ctx.criteria[name]` so the call rides
       *  the existing retrieval pipeline on every backend.  `name` is the
       *  referenced criterion. */
      synthCriterion?: { name: string };
      /** `sort:` / `loads:` shaping carried from an anonymous retrieval
       *  (`Repo.run(retrieval { where <Criterion> sort: […] loads: […] })`,
       *  criterion.md use site 3).  Only set alongside `synthCriterion`; the
       *  enrich pass attaches them to the synthesised retrieval so the existing
       *  retrieval emitters apply `.orderBy(...)` + the load shape on every
       *  backend.  `retrievalName` carries a content hash of the shaping, so
       *  distinct shapes over one criterion get distinct retrievals. */
      synthSort?: SortTermIR[];
      synthLoadPlan?: LoadPlanIR;
      /** Element aggregate array type `{ kind: "array", element: entity }`. */
      returnType: TypeIR;
    } & Bypassing)
  | ({
      // `a.withdraw(x)` as a statement, or `let r = a.withdraw(x)` — a call to
      // an operation of the aggregate the local `target` holds.  Either form
      // mutates `target`; `result` is present for the `let`-bound form.
      kind: "op-call";
      target: string;
      aggName: string;
      op: string;
      args: ExprIR[];
      /** Written `n.update(cmd)`: the arguments are the record's fields (a
       *  parameter the record has no field for reads the row itself), and the
       *  request's presence travels with them. */
      fromRecord?: true;
    } & ResultBound)
  | {
      // `<Repo>.remove(o)` — a repository DELETE
      // (destroy) call inside a handler body.  `entity` is the loaded
      // aggregate reference to remove (e.g. the `o` from `let o =
      // Orders.get(id)`).  Each backend renders it to its already-emitted
      // repository delete verb, with the argument shape that backend expects
      // (aggregate value for .NET/Java/Elixir, `<entity>.id` for Hono/Python).
      // Distinct from `op-call`: a delete is not an aggregate operation, and
      // the removed entity must NOT be re-saved at handler exit (`computeSaves`
      // never registers a `repo-delete` as a mutation target).
      kind: "repo-delete";
      /** Always `remove`. */
      op: Extract<RepoOp, "remove">;
      repoName: string;
      aggName: string;
      entity: ExprIR;
    }
  | ({
      // `for <var> in <iterable> { <body> }` (retrieval.md).  Iterates an
      // aggregate array, binding each element to `var`.  Mutations to
      // `var` inside the body persist via `savesPerIteration` — the same
      // dirtiness rule as workflow-exit saves, applied to the loop scope
      // and emitted INSIDE the loop (the flat workflow-level `savesAtExit`
      // can't express a per-element save).
      kind: "for-each";
      var: string;
      varAggName: string;
      body: WorkflowStmtIR[];
      savesPerIteration: { name: string; aggName: string; repoName: string }[];
    } & (
      | {
          /** A list the body bound: `iterable` names it. */
          over: "rows";
          iterable: ExprIR;
        }
      | {
          /** Every open tenant of the registry (`for o in Org.all()` in a
           *  tenant-less body).  The platform reads their ids, so there is no
           *  expression to iterate (`src/ir/plan/tenant-loop.ts`). */
          over: "tenants";
        }
    ))
  | {
      // A bare (unbound) resource-op call statement — `files.put(k, v)`.
      // The `let`-bound form (`let x = files.get(k)`) rides
      // `expr-let` instead.  `call` is the lowered `resource-op` call IR, or a
      // `port-op` call for a port operation written as a statement.
      kind: "resource-call";
      call: ExprIR;
    }
  | {
      // A bare call into a `domainService` operation written as a workflow /
      // handler statement (`Policy.check(order)`): it runs for its guards and
      // its value is discarded.  A service changes no aggregate, so the call
      // owes no save.  It carries the resolved `service`/`op` and a
      // render-ready `call` (a `callKind: "domain-service"` Call that rides
      // each backend's `render-expr`).  The `let`-bound form
      // (`let q = Pricing.quote(...)`) rides `expr-let` instead.
      kind: "domain-service-call";
      service: string;
      op: string;
      call: ExprIR;
    }
  | ({
      // `if let <var> = Repo.find(<Criterion>) { then } else { else }`
      // (criterion.md, use site 3) — the workflow body's only option/null
      // handling construct.  Binds the lookup's first match to `var`
      // (unwrapped, non-null) in `thenBody`; `elseBody` runs on no match.
      //
      // Rides the SAME synthetic retrieval as `findAll` (`retrievalName` =
      // `findAllBy<Criterion>`): the enrich pass materialises it from
      // `ctx.criteria[name]` via `synthesizeFindAllRetrievals`, so a `find` and
      // a `findAll` over one criterion share a single internal retrieval.  The
      // if-let codegen runs it with `limit: 1` and takes the first row (or
      // null) — retrievals are internal query bundles (no route leak), unlike a
      // repository `find` which would auto-expose a query endpoint.  A plain
      // `let c = Repo.find(<Criterion>)` (a `select-one` `repo-let`) runs the
      // same retrieval the same way and binds the row or null.
      //
      // The second source form is a DECLARED optional find
      // (`if let o = Orders.byCode(c)` over `find byCode(..): Order?`):
      // `findMethod` names it, `retrievalArgs` carry its arguments, and
      // `retrievalName` / `synthCriterion.name` stay empty.  The backends call
      // the repository's own nullable find method and branch on presence —
      // no retrieval is synthesised.
      kind: "if-let";
      var: string;
      /** `select-one` for a criterion source, `load-by-key-optional` for a
       *  natural-key `Repo.findBy(…)` (`findMethod` names its method),
       *  `load-optional` for `Repo.find(id)` (`retrievalArgs` carry the
       *  id), and `bound` for an in-scope optional binding (`if let o = x`
       *  over `let x = Repo.find…`; `retrievalArgs` is the one `let` ref) —
       *  that form re-runs no read, it only narrows the binding. */
      op: IfLetOp;
      repoName: string;
      aggName: string;
      /** Name of the shared synthetic retrieval (`findAllBy<Criterion>`);
       *  empty for any other source. */
      retrievalName: string;
      /** The source call's arguments: the criterion's, or — when `findMethod`
       *  is set — the declared find's. */
      retrievalArgs: ExprIR[];
      synthCriterion: { name: string };
      /** The declared optional find the source calls, when the source is
       *  `Repo.<find>(args)` rather than `Repo.find(<Criterion>)` — or the
       *  method a natural-key `Repo.findBy(…)` source is emitted as. */
      findMethod?: string;
      // A keyed or widened source (`KeyedRead`) runs the method `findMethod`
      // names; for a widened criterion source `synthCriterion` still names the
      // criterion (it is validated like any criterion read) and
      // `retrievalName` is empty.
      thenBody: WorkflowStmtIR[];
      /** Saves for aggregates created/mutated inside `thenBody` (the bound
       *  `var` if an op-call targets it, plus factory-lets) — emitted at the
       *  end of the then-branch, the same dirtiness rule as `for-each`'s
       *  `savesPerIteration`.  Conditional branches can't hoist their saves to
       *  the flat `savesAtExit`, so each branch carries its own. */
      savesInThen: { name: string; aggName: string; repoName: string }[];
      /** Saves for aggregates created in `elseBody` (e.g. a not-found →
       *  `Agg.create(...)` fallback) — emitted at the end of the else-branch. */
      savesInElse: { name: string; aggName: string; repoName: string }[];
    } & KeyedRead &
      ElseBranch<WorkflowStmtIR>)
  | {
      // `if <cond> { then } else { else }` — a branch on a boolean.  `else if`
      // lowers to an `elseBody` holding one nested `if`.  Each branch saves,
      // at its own end, every binding it dirties (`savesInThen` /
      // `savesInElse`) — the ones it declares and the ones declared before
      // the `if` — and the enclosing body does not save them again, so a row
      // the taken branch leaves alone is not written (its version holds).
      kind: "if";
      /** One arm of a `match` over an enum value; only the frozen-target check
       *  reads it. */
      overEnum?: true;
      cond: ExprIR;
      /** The condition's `.ddd` text, for the diagram views. */
      source: string;
      thenBody: WorkflowStmtIR[];
      elseBody?: WorkflowStmtIR[];
      savesInThen: { name: string; aggName: string; repoName: string }[];
      savesInElse: { name: string; aggName: string; repoName: string }[];
    }
  | {
      // `notFound` / `notFound "detail"` — end the body with the standard
      // not-found ProblemDetails, the same answer a `getById` miss earns on
      // that backend (status `NotFound` resolves to, its reason-phrase title).
      // The detail sentence is `notFoundStmtDetail` (`ir/util/wire-policy.ts`):
      // the authored `detail`, else `<subject> not found`.  `subject` is the
      // aggregate of the `if let` whose `else` the statement sits in directly —
      // lowering knows it from the branch's source, no later pass does.
      kind: "not-found";
      detail?: string;
      subject?: string;
    }
  | {
      // `fail <Error> { … }` / `fail v` ahead of the body's own answer (an
      // `if` branch, a `for` body, an arm of a `match` other statements
      // follow): the body stops, its transaction rolls back, and the entry
      // point answers the declared `error` variant `variantTag` from `value`.
      // A `fail` that IS the body's answer — its last statement, or the tail
      // of a terminal `match` arm — is not a statement: it lowers into the
      // entry point's `returnValue` / `returnTags`, as a `return` does.
      kind: "fail";
      value: ExprIR;
      variantTag: string;
    }
  | ({
      // `send <Record> { … }` / `let r = send <Record> { … }` — the workflow
      // sends a command or query record to that record's one handler
      // (`handlerFor`, `src/ir/plan/command-bus.ts`).  `context` is the
      // record's declaring context (the sending workflow's own context for a
      // bare name).  `result` is the `let`-bound handler result; its
      // `errorVariants` must be matched (`loom.workflow-send-result-unmatched`).
      kind: "send";
      context: string;
      record: string;
      fields: { name: string; value: ExprIR }[];
    } & ResultBound)
  | {
      // `with currentTenant = <tenant> { … }` — the body runs with the
      // operating tenant replaced by `tenant`.  The caller stays the caller (nothing
      // becomes the system principal, `causedBy` never changes); inside the
      // block filters, stamps, gates, masks, nested calls, sends and local
      // emits read the new tenant.
      kind: "with-tenant";
      org: ExprIR;
      body: WorkflowStmtIR[];
      /** What the body creates or mutates, saved at the block's end, inside
       *  the new tenant's frame. */
      savesInScope: { name: string; aggName: string; repoName: string }[];
    }
  | {
      // `with currentUser = Janitor | cause { … }` — the body runs as another
      // principal: a declared service principal (its role's grants in every
      // tenant), or `cause`, the user whose request raised the event.  The
      // operating tenant and `causedBy` do not change.
      kind: "with-user";
      principal: { kind: "service"; name: string } | { kind: "cause" };
      body: WorkflowStmtIR[];
      /** What the body creates or mutates, saved at the block's end, inside
       *  the principal's frame. */
      savesInScope: { name: string; aggName: string; repoName: string }[];
    }
  | ({
      // `match <subject> { V b => { … } … else => { … } }` used for its
      // effects in a workflow / handler body — the statement twin of the
      // `match` ExprIR.  The subject is a value the body already holds (a
      // param, a `let`, a read's `T?` result); each arm runs a statement block
      // with `binding` narrowed to its variant.  A `T?` subject is a presence
      // check (`subjectShape: "absence"`): the `T` arm runs on present, with
      // its binding an alias of the subject, and the `none` arm (or `else`)
      // on absent.
      //
      // Like `if-let`, each branch saves what it creates or mutates at its
      // own end (`savesInArm` / `savesInElse`): a conditional branch cannot
      // hoist its saves to the flat `savesAtExit`.  Over a guarded call's
      // result (`let r = a.withdraw(x)` with an `error` variant) the non-error
      // branches also save what the call mutated, and the error branches drop
      // it (`discardsInArm` / `discardsInElse`).
      kind: "variant-match";
      subject: ExprIR;
      arms: ({
        varType: TypeIR;
        /** True when the variant is an `error` record. */
        isError: boolean;
        body: WorkflowStmtIR[];
        savesInArm: { name: string; aggName: string; repoName: string }[];
        /** When the subject is a guarded call's result (`CallResultBindingIR`)
         *  and this arm is an error variant: the aggregates whose tentative
         *  change the arm drops.  Absent when the arm drops nothing.  A backend
         *  whose persistence tracks loaded entities (EF Core, JPA) detaches
         *  them, so no later flush writes the change; one that writes only on
         *  an explicit save renders nothing. */
        discardsInArm?: { name: string; aggName: string; repoName: string }[];
      } & Pick<VariantArmBinding, "binding">)[];
      savesInElse: { name: string; aggName: string; repoName: string }[];
      /** `discardsInArm` for the `else` arm. */
      discardsInElse?: { name: string; aggName: string; repoName: string }[];
    } & VariantSubject &
      ElseBranch<WorkflowStmtIR>)
  | {
      // `field := value` — assignment to one of the workflow's OWN state
      // fields inside a `create`/`on` body (workflow.md, "own-state
      // mutation").  The `target` PathIR resolves to a `this-prop`
      // on the workflow's persisted correlation/instance state row; the write
      // lands on that state object (NOT an aggregate `this`).  Mirrors the
      // aggregate-op `StmtIR` `assign` (loom-ir.ts) exactly.  Only `:=` lowers
      // here — `+=`/`-=` and cross-aggregate mutations stay `__bad__` and are
      // rejected at IR-validate.
      kind: "assign";
      target: PathIR;
      value: ExprIR;
      targetType: TypeIR;
    }
) &
  Sourced &
  Written;
