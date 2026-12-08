// Context-scoped INTEGRATION test emission (test-placement.md) — the
// Elixir/vanilla-Phoenix (Ecto) backend.  The Elixir twin of the node renderer,
// but persistence goes through the plain CONTEXT MODULE (not a hand-built repo):
// a `context`-nested `test` (or `test … for <Context>`) runs cross-aggregate
// behaviour against the live Ecto repo — a create persists via
// `<Ctx>.create_<agg>(attrs)`, a named operation via
// `<Ctx>.<op>_<agg>(rec, %{"<param>" => arg})`,
// and a repository find reads back via `<Ctx>.get_<agg>(id)` / `list_<plural>()`.
//
// DB isolation uses `Ecto.Adapters.SQL.Sandbox` (config/test.exs already wires
// the sandbox pool): a per-test `checkout` + `{:shared, self()}` mode gives each
// test a transactional connection rolled back at the end.  The harness applies
// the schema once with `MIX_ENV=test mix ecto.create && mix ecto.migrate` before
// `mix test` (the standard Phoenix flow); the sandbox rolls back data per test.
//
// v1 constraint: a repository find must be LET-BOUND
// (`loom.integration-find-must-bind`, shared with node).

import { integrationIsolation } from "../../../ir/plan/test-isolation.js";
import {
  type TestPrincipalShape,
  testPrincipal,
  testPrincipalShape,
} from "../../../ir/plan/test-principal.js";
import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  pagedReturn,
} from "../../../ir/stdlib/generics.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnumIR,
  ExprIR,
  TestIR,
  TestPrincipalIR,
  TestStmtIR,
} from "../../../ir/types/loom-ir.js";
import { aggregateUsesPrincipalContextFilter } from "../../../ir/types/loom-ir.js";
import { enumPool } from "../../../ir/util/reachable-types.js";
import { bindingsAssertedAbsent } from "../../../ir/util/test-null-subjects.js";
import { elixirString, snake, upperFirst } from "../../../util/naming.js";
import { repoVerbOpAt } from "../../../util/repository-contract.js";
import { ELIXIR_RUNTIME as RT } from "../../_symbols/plan.js";
import { coerceTestArgs, testRepoReadParams } from "../../_test/arg-coercion.js";
import { renderTestPrincipal } from "../../_test/principal-target.js";
import { opUsesCurrentUser } from "../domain/predicates.js";
import { elixirFindFacadeFn } from "../find-facade-name.js";
import { internalCreateFn } from "../lifecycle-seam.js";
import { listUsesPrincipal } from "./capability-filter.js";
import { stampUsesPrincipal } from "./stamp-emit.js";
import { type Env, EX_PRINCIPAL, EX_TEST_LITERAL, renderExpect, vtExpr } from "./tests-emit.js";
import { opCallParamFields } from "./workflow-execution-emit.js";

/** The principal a test runs as, when the deployable emits the auth plug.
 *  Every context call whose seam takes the actor is handed `current_user`. */
interface PrincipalScope {
  /** The system's `user { … }` fields; absent ⇒ no principal is bound. */
  user: TestPrincipalShape | undefined;
  /** `<App>Web.Platform.Auth`, which derives a principal from a claims map. */
  authModule: string;
  /** The context's enum pool, for an enum claim's value. */
  enums: readonly EnumIR[];
  /** Bindings the test asserts null — their read keeps the `{:error, _}`. */
  absent: Set<string>;
}

const actor = (scope: PrincipalScope, takesActor: boolean): string =>
  scope.user && takesActor ? ", current_user" : "";

/** Bind `current_user` to the principal a test runs as (`testPrincipal`: the
 *  dev-stub identity with the test's `as { … }` claims replacing the fields
 *  they name, the same principal the unit tier passes), and make it the
 *  process's ambient principal (what the REST serializer's field masks and
 *  `system_principal/0` read). */
function renderActAs(p: TestPrincipalIR | undefined, scope: PrincipalScope): string[] {
  const claims = renderTestPrincipal(
    testPrincipal(scope.user ?? testPrincipalShape(undefined), p, scope.enums),
    EX_PRINCIPAL,
  );
  return [
    `current_user = ${scope.authModule}.as_principal(${claims})`,
    `Process.put(:${RT.currentPrincipal}, current_user)`,
  ];
}

/** A `<Agg>.create(...)` / named create-action call → the owning aggregate;
 *  undefined when the call is not a create. */
function createAggOf(e: ExprIR, ctx: BoundedContextIR): AggregateIR | undefined {
  if (e.kind !== "method-call" || e.receiver.kind !== "ref") return undefined;
  const agg = ctx.aggregates.find((a) => a.name === (e.receiver as { name: string }).name);
  if (!agg) return undefined;
  if (e.member === "create" || (agg.creates ?? []).some((c) => c.name === e.member)) return agg;
  return undefined;
}

/** A `<Agg>.<op>(...)` call on a declared aggregate operation. */
function opAggOf(e: ExprIR, ctx: BoundedContextIR): AggregateIR | undefined {
  if (e.kind !== "method-call" || e.isCollectionOp || e.isIntrinsicMatcher) return undefined;
  const rt = e.receiverType;
  const aggName = rt.kind === "entity" ? rt.name : undefined;
  if (!aggName) return undefined;
  const agg = ctx.aggregates.find((a) => a.name === aggName);
  return agg?.operations.some((o) => o.name === e.member) ? agg : undefined;
}

/** A `<Agg>.<find>(...)` repository read → the context-module call binding the
 *  read result to `name`, or undefined.  Built-in `findById`/`getById` →
 *  `get_<agg>` (`{:ok, rec}`); `findAll` → `list_<plural>` (`{:ok, %{items: rec}}`).
 *  A custom find is delegated on the context module by its own name. */
function findBinding(
  e: ExprIR,
  ctx: BoundedContextIR,
  ctxMod: string,
  name: string,
  env: Env,
  scope: PrincipalScope,
  rawName: string,
): string | undefined {
  if (e.kind !== "method-call" || e.receiver.kind !== "ref") return undefined;
  const aggName = (e.receiver as { name: string }).name;
  const agg = ctx.aggregates.find((a) => a.name === aggName);
  if (!agg || !ctx.repositories.some((r) => r.aggregateName === aggName)) return undefined;
  const custom = ctx.repositories
    .filter((r) => r.aggregateName === aggName)
    .flatMap((r) => r.finds)
    .find((f) => f.name === e.member);
  const op = repoVerbOpAt(e.member, "integration-test");
  if (!op && !custom) return undefined;
  const args = coerceTestArgs(
    testRepoReadParams(e.member, aggName, ctx),
    e.args,
    (a) => vtExpr(a, env),
    EX_TEST_LITERAL,
  ).join(", ");
  if (op === "select-many") {
    const listAll = ctx.repositories
      .find((r) => r.aggregateName === aggName)
      ?.finds.find((f) => f.name === "all");
    // The actor is the list seam's trailing argument, after the paging ones.
    const listArgs =
      scope.user && listUsesPrincipal(agg, listAll)
        ? listAll && pagedReturn(listAll.returnType)
          ? `${PAGED_DEFAULT_PAGE}, ${PAGED_DEFAULT_PAGE_SIZE}, "id", "asc", current_user`
          : "current_user"
        : "";
    return `{:ok, %{items: ${name}}} = ${ctxMod}.list_${snake(agg.name)}s(${listArgs})`;
  }
  if (op === "load" || op === "load-optional") {
    const call = `${ctxMod}.get_${snake(agg.name)}(${args}${actor(scope, aggregateUsesPrincipalContextFilter(agg))})`;
    // A read the test asserts absent keeps its miss: `nil` for `{:error, _}`.
    if (scope.absent.has(rawName)) {
      return `${name} = case ${call} do
  {:ok, found} -> found
  {:error, _} -> nil
end`;
    }
    return `{:ok, ${name}} = ${call}`;
  }
  // A custom find is re-exported on the context module under its own name.
  return `{:ok, ${name}} = ${ctxMod}.${elixirFindFacadeFn(e.member, agg.name)}(${args})`;
}

/** Render an object-literal create/op argument to an Ecto attrs map. */
function attrsMap(e: ExprIR | undefined, env: Env): string {
  if (e?.kind !== "object") return "%{}";
  return `%{${e.fields.map((f) => `${snake(f.name)}: ${vtExpr(f.value, env)}`).join(", ")}}`;
}

/** Render an operation call's positional arguments to the `params` map the
 *  context op function reads — keyed by the operation's own parameter names as
 *  STRING keys (`%{"n" => -1}`), because the facade reads each one with
 *  `Map.get(params, "<name>")`.  An argument dropped here reaches the op as
 *  `nil`, so a `c.setQty(-1)` would run as `setQty(nil)` and an
 *  `assert {:error, _}` would pass for the wrong reason. */
function opParamsMap(e: ExprIR & { kind: "method-call" }, agg: AggregateIR, env: Env): string {
  const op = agg.operations.find((o) => o.name === e.member);
  const fields = opCallParamFields(
    e.args.map((a) => vtExpr(a, env)),
    op,
    `${agg.name}.${e.member}`,
  );
  return `%{${fields}}`;
}

/** Render one integration-test statement. */
function renderStmt(
  s: TestStmtIR,
  ctx: BoundedContextIR,
  ctxMod: string,
  env: Env,
  scope: PrincipalScope,
): string[] {
  switch (s.kind) {
    case "let": {
      const createAgg = createAggOf(s.expr, ctx);
      if (createAgg && s.expr.kind === "method-call") {
        // The emitted integration test creates its own fixtures in-process, with
        // no request and no principal, so it targets the ungated seam (see
        // `../lifecycle-seam.ts`).  The GATE's runtime proof is not this tier's
        // job — it needs an authenticated-but-unauthorized principal, which the
        // OIDC negative-authz legs mint and this harness does not.
        return [
          `{:ok, ${snake(s.name)}} = ${ctxMod}.${internalCreateFn(createAgg.name, createAgg)}(${attrsMap(s.expr.args[0], env)}${actor(scope, stampUsesPrincipal(createAgg))})`,
        ];
      }
      const find = findBinding(s.expr, ctx, ctxMod, snake(s.name), env, scope, s.name);
      if (find) return [find];
      return [`${snake(s.name)} = ${vtExpr(s.expr, env)}`];
    }
    case "expression": {
      const opAgg = opAggOf(s.expr, ctx);
      if (opAgg && s.expr.kind === "method-call") {
        // A mutating op → the context handler persists and returns {:ok, rec};
        // rebind the receiver to the persisted result.
        const recv = vtExpr(s.expr.receiver, env);
        const op = opAgg.operations.find((o) => o.name === (s.expr as { member: string }).member);
        return [
          `{:ok, ${recv}} = ${ctxMod}.${snake(s.expr.member)}_${snake(opAgg.name)}(${recv}, ${opParamsMap(s.expr, opAgg, env)}${actor(scope, !!op && opUsesCurrentUser(op))})`,
        ];
      }
      return [vtExpr(s.expr, env)];
    }
    case "expect":
      return [renderExpect(s.expr, env)];
    case "expect-throws": {
      // A failed create/op returns {:error, _} on the context module.
      const inner = s.expr.kind === "paren" ? s.expr.inner : s.expr;
      const createAgg = createAggOf(inner, ctx);
      if (createAgg && inner.kind === "method-call") {
        return [
          `assert {:error, _} = ${ctxMod}.create_${snake(createAgg.name)}(${attrsMap(inner.args[0], env)})`,
        ];
      }
      const opAgg = opAggOf(inner, ctx);
      if (opAgg && inner.kind === "method-call") {
        const recv = vtExpr(inner.receiver, env);
        return [
          `assert {:error, _} = ${ctxMod}.${snake(inner.member)}_${snake(opAgg.name)}(${recv}, ${opParamsMap(inner, opAgg, env)})`,
        ];
      }
      return [`assert {:error, _} = ${vtExpr(inner, env)}`];
    }
    case "principal":
      // A body `as { … }` line: rebind the principal the calls below carry.
      return scope.user ? renderActAs(s.principal, scope) : [];
    default:
      throw new Error(`unsupported integration-test statement '${s.kind}'`);
  }
}

function renderTest(
  t: TestIR,
  ctx: BoundedContextIR,
  ctxMod: string,
  env: Env,
  base: Omit<PrincipalScope, "absent">,
): string[] {
  const scope: PrincipalScope = { ...base, absent: bindingsAssertedAbsent(t.statements) };
  // Under auth every scoped seam takes the request actor, so the test binds
  // one first: the dev-stub identity with the test's `as { … }` claims.
  const body = [
    ...(scope.user ? renderActAs(t.principal, scope) : []),
    ...t.statements.flatMap((s) => renderStmt(s, ctx, ctxMod, env, scope)),
  ].flatMap((l) => l.split("\n"));
  return [`test ${elixirString(t.name)} do`, ...body.map((l) => `  ${l}`), "end"];
}

/** Emit `test/<ctx>_integration_test.exs` for a context that declares
 *  integration tests, or null when it declares none.  `appModule` is the app
 *  root (e.g. `Api`) — `${appModule}.Repo` / `${appModule}.<Ctx>`. */
export function renderVanillaContextIntegrationTest(
  ctx: BoundedContextIR,
  appModule: string,
  /** The system's `user { … }` fields when the deployable emits the auth
   *  plug: every test then runs as a principal.  Absent ⇒ none is bound. */
  user?: TestPrincipalShape,
): string | null {
  if (ctx.tests.length === 0) return null;
  // Rollback per test (`integrationIsolation`): each test checks out an
  // `Ecto.Adapters.SQL.Sandbox` connection, which rolls back at its end.
  // Rollback per test is the one isolation the plan answers; a new answer
  // fails this line at compile time until the emitter renders it.
  integrationIsolation(ctx).kind satisfies "rollback-per-test";

  const ctxMod = `${appModule}.${upperFirst(ctx.name)}`;
  const repo = `${appModule}.Repo`;
  // A value-render Env — the integration renderer owns create/op/find itself, so
  // vtExpr only ever sees leaf values (literals / refs / member reads).
  const env: Env = {
    agg: null,
    aggMod: null,
    ctxModule: ctxMod,
    appModule,
    validatableVos: new Set(),
    derivedAccessors: new Set(),
  };

  const base = { user, authModule: `${appModule}Web.Platform.Auth`, enums: enumPool(ctx) };
  const blocks = ctx.tests.map((t) => renderTest(t, ctx, ctxMod, env, base));
  const body = blocks.flatMap((block) => ["", ...block.map((l) => (l === "" ? "" : `  ${l}`))]);

  return `# Auto-generated.  Do not edit by hand.
defmodule ${ctxMod}IntegrationTest do
  use ExUnit.Case, async: false

  setup do
    :ok = Ecto.Adapters.SQL.Sandbox.checkout(${repo})
    Ecto.Adapters.SQL.Sandbox.mode(${repo}, {:shared, self()})
    :ok
  end
${body.join("\n")}
end
`;
}
