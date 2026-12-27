// Context-scoped INTEGRATION test emission (test-placement.md) — the
// node/Hono backend.  A `test … for <Context>` (or a `context`-nested `test`)
// runs cross-aggregate behaviour IN-PROCESS against live repositories, no HTTP:
// a create persists via `repo.insert(...)`, an operation mutates-then-saves, a
// repository find reads back.  Both go through the gated functions, judged for the
// principal the test runs as, so a test is no way around a gate.  The emitted file is provisioning-agnostic — it
// reads a `PG_URL` (a Loom app already ships a compose Postgres), applies the
// generated migrations, wires the context's repositories, and runs the body.
// How it connects, migrates and opens the transaction a test runs in is the
// adapter's (`DatabaseLines`); everything else is the same on both.
//
// A context with workflows, in a deployable whose `http/workflows.ts` exports
// the SYNCHRONOUS `createInProcessDispatcher(db)` (it has event subscriptions or
// durable events), wires that dispatcher so a `save`'s emitted event fires its
// reactors inline (a placed order reserves stock before the next read); any
// other context has nothing to fan out and uses the no-op dispatcher.
//
// v1 constraint (`loom.integration-find-must-bind`): a repository find must be
// LET-BOUND (`let inv = Inventory.forSku(x)`), not written inline inside an
// `expect(...)`, so the `await` stays a statement-level concern and the assertion
// expressions render synchronously.

import { integrationIsolation } from "../../../ir/plan/test-isolation.js";
import { type TestPrincipalShape, testPrincipal } from "../../../ir/plan/test-principal.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  FindIR,
  TestIR,
  TestPrincipalIR,
  TestStmtIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { isMergePatchUpdate } from "../../../ir/util/merge-patch.js";
import { enumPool } from "../../../ir/util/reachable-types.js";
import { mapExprChildren } from "../../../ir/util/walk.js";
import { escapeTsIdent, lowerFirst } from "../../../util/naming.js";
import { repoVerbMethod, repoVerbOpAt } from "../../../util/repository-contract.js";
import { RUNTIME_ENV } from "../../../util/runtime-wire-names.js";
import { ref } from "../../_imports/symbol.js";
import { tsNamed } from "../../_imports/ts.js";
import { coerceTestArgs, testRepoReadParams } from "../../_test/arg-coercion.js";
import { renderTestPrincipal } from "../../_test/principal-target.js";
import { gateNames } from "../gates-builder.js";
import {
  aggregateGatesModule,
  barrel,
  NODE_FILES,
  NODE_MODULES,
  repositoryModule,
} from "../layout.js";
import { openOnWork } from "../open-repository.js";
import { renderTsExpr } from "../render-expr.js";
import { T } from "../ts-symbols.js";
import {
  collectTestHelperUses,
  domainRejectionPrelude,
  renderCreateInput,
  renderExplicitMatcher,
  renderRejection,
  renderTestExpr,
  TEST_PRINCIPAL_CALL,
  TS_PRINCIPAL,
  TS_TEST_LITERAL,
  testBodyValueImports,
} from "./tests.js";

/** A repository find on `agg` named `name`, or undefined. */
function findRepoQuery(name: string, aggName: string, ctx: BoundedContextIR): FindIR | undefined {
  for (const r of ctx.repositories) {
    if (r.aggregateName !== aggName) continue;
    const f = r.finds.find((q) => q.name === name);
    if (f) return f;
  }
  return undefined;
}

/** A `<Agg>.create(...)` / named create-action call → the owning aggregate + the
 *  create method name; undefined when the call is not a create. */
function createCallOf(
  e: ExprIR,
  ctx: BoundedContextIR,
): { agg: AggregateIR; method: string } | undefined {
  if (e.kind !== "method-call" || e.receiver.kind !== "ref") return undefined;
  const agg = ctx.aggregates.find((a) => a.name === (e.receiver as { name: string }).name);
  if (!agg) return undefined;
  if (e.member === "create" || (agg.creates ?? []).some((c) => c.name === e.member)) {
    return { agg, method: e.member };
  }
  return undefined;
}

/** A `<Agg>.<find>(...)` repository read → the aggregate + method + args, whether
 *  a declared custom find or a built-in (findById / getById / findAll);
 *  undefined otherwise.  `nullable` marks reads whose emitted method returns
 *  `<Agg> | null` (findById + an optional/union custom find) — those get a
 *  non-null assertion so a strict-null test body typechecks (a genuinely-null
 *  read then fails the test at the `.field` access). */
function findCallOf(
  e: ExprIR,
  ctx: BoundedContextIR,
):
  | {
      aggName: string;
      member: string;
      method: string;
      args: ExprIR[];
      nullable: boolean;
      paged: boolean;
    }
  | undefined {
  if (e.kind !== "method-call" || e.receiver.kind !== "ref") return undefined;
  const aggName = (e.receiver as { name: string }).name;
  const hasRepo = ctx.repositories.some((r) => r.aggregateName === aggName);
  if (!hasRepo) return undefined;
  const custom = findRepoQuery(e.member, aggName, ctx);
  // The built-in reads a context integration test accepts (the contract's
  // `integration-test` position), beside the context's declared finds.
  const op = repoVerbOpAt(e.member, "integration-test");
  if (!op && !custom) return undefined;
  const nullable =
    op === "load-optional" ||
    custom?.returnType.kind === "optional" ||
    custom?.returnType.kind === "union";
  // A built-in read calls the repository method its verb is emitted as
  // (`get` → `getById`); a declared find keeps its own name.
  // The whole-collection read (`all()`) is the repository's list method, which
  // pages when the list read is paged: ask for one page with no effective size
  // limit, and read its items.
  const paged =
    op === "select-many" && custom !== undefined && pagedReturn(custom.returnType) !== null;
  return {
    aggName,
    member: e.member,
    method: custom ? e.member : repoVerbMethod(e.member),
    args: e.args,
    nullable,
    paged,
  };
}

/** What a body acts with: the `work` its repositories are opened on, and names no `let`
 *  of the body binds. */
interface Acting {
  readonly ctx: BoundedContextIR;
  readonly work: string;
  readonly free: () => string;
}

const gateFn = (agg: AggregateIR, name: string): string =>
  ref(tsNamed(aggregateGatesModule(agg.name), name));

/** The gated create of a `<Agg>.create(…)`, awaited, or undefined for anything else. */
function createAct(
  e: ExprIR,
  { ctx, work }: Acting,
): { agg: AggregateIR; act: string } | undefined {
  const create = createCallOf(e, ctx);
  if (!create || e.kind !== "method-call") return undefined;
  const [input] = e.args;
  if (input && input.kind !== "object") return undefined;
  const given = input ? renderCreateInput(input, create.agg, ctx) : "{}";
  const act = `await ${gateFn(create.agg, gateNames(create.agg, ctx).create)}(${work}, ${given})`;
  return { agg: create.agg, act };
}

/** The gated call of an operation, awaited, or undefined for anything else.  One that
 *  `answers` a value gives back `{ row, result }`. */
function operationAct(
  e: ExprIR,
  { ctx, work }: Acting,
): { agg: AggregateIR; act: string; row: string; answers: TypeIR | undefined } | undefined {
  if (e.kind !== "method-call" || e.receiverType.kind !== "entity" || e.isCollectionOp) {
    return undefined;
  }
  const { name } = e.receiverType;
  const agg = ctx.aggregates.find((a) => a.name === name);
  const op = agg?.operations.find((o) => o.name === e.member);
  const own = agg && gateNames(agg, ctx).operation.get(e.member);
  if (!agg || !op || !own) return undefined;
  const args = coerceTestArgs(op.params, e.args, (a) => renderTestExpr(a, ctx), TS_TEST_LITERAL);
  const passed = isMergePatchUpdate(op)
    ? [`{ ${args.map((a, i) => `${op.params[i]!.name}: ${a}`).join(", ")} }`]
    : args;
  const row = renderTestExpr(e.receiver, ctx);
  return {
    agg,
    act: `await ${gateFn(agg, own.run)}(${[work, row, ...passed].join(", ")})`,
    row,
    answers: op.returnType,
  };
}

/** `e` with every act in it done ahead of it, in order: each is awaited on a line of its
 *  own (`before`) and stands in `e` as the local that holds what it answered. */
function actsAhead(e: ExprIR, acting: Acting): { before: string[]; expr: ExprIR } {
  const before: string[] = [];
  const visit = (x: ExprIR): ExprIR => {
    const inner = mapExprChildren(x, visit);
    const create = createAct(inner, acting);
    const call = create ? undefined : operationAct(inner, acting);
    if (!create && !call) return inner;
    const name = acting.free();
    before.push(
      call?.answers
        ? `const { result: ${name} } = ${call.act};`
        : `const ${name} = ${(create ?? call)!.act};`,
    );
    const type: TypeIR | undefined = create
      ? { kind: "entity", name: create.agg.name, declKind: "aggregate" }
      : call?.answers;
    return { kind: "ref", name, refKind: "let", ...(type ? { type } : {}) } as ExprIR;
  };
  return { expr: visit(e), before };
}

const repoHandle = (aggName: string): string => `repos.${lowerFirst(aggName)}`;

/** Every name the body of `t` binds. */
const letNames = (t: TestIR): Set<string> =>
  new Set(t.statements.flatMap((s) => (s.kind === "let" ? [s.name] : [])));

/** Names of let-bound aggregates that a later operation mutates — those
 *  bindings are reassigned (reloaded fresh before the op), so they must be
 *  `let`, not `const`. */
function reassignedBindings(t: TestIR): Set<string> {
  const names = new Set<string>();
  for (const s of t.statements) {
    if (
      s.kind === "expression" &&
      s.expr.kind === "method-call" &&
      s.expr.receiverType.kind === "entity" &&
      !s.expr.isCollectionOp &&
      s.expr.receiver.kind === "ref"
    ) {
      names.add(s.expr.receiver.name);
    }
  }
  return names;
}

/** Render one integration-test statement.  Creates and mutating ops persist via
 *  the repository; let-bound finds await a repository read; everything else
 *  defers to the shared expression / matcher renderers. */
function renderStmt(
  s: TestStmtIR,
  acting: Acting,
  reassigned: Set<string>,
  user: TestPrincipalShape | undefined,
): string[] {
  const { ctx } = acting;
  switch (s.kind) {
    case "let": {
      const create = createAct(s.expr, acting);
      if (create) {
        // A binding a later op mutates must be `let` — the op reloads it fresh
        // from the repo (so its optimistic-concurrency version matches the DB
        // row) before mutating + re-saving.
        const decl = reassigned.has(s.name) ? "let" : "const";
        return [
          `${decl} ${escapeTsIdent(s.name)} = await ${repoHandle(create.agg.name)}.insert(${create.act});`,
        ];
      }
      const find = findCallOf(s.expr, ctx);
      if (find) {
        const args = find.paged
          ? `1, Number.MAX_SAFE_INTEGER, "id", "asc"`
          : coerceTestArgs(
              testRepoReadParams(find.member, find.aggName, ctx),
              find.args,
              (a) => renderTsExpr(a),
              TS_TEST_LITERAL,
            ).join(", ");
        const read = `await ${repoHandle(find.aggName)}.${find.method}(${args})`;
        const call = find.paged ? `(${read}).items` : read;
        return [`const ${escapeTsIdent(s.name)} = ${find.nullable ? `(${call})!` : call};`];
      }
      const call = operationAct(s.expr, acting);
      if (call?.answers) {
        return [`const { result: ${escapeTsIdent(s.name)} } = ${call.act};`];
      }
      const { before, expr } = actsAhead(s.expr, acting);
      return [...before, `const ${escapeTsIdent(s.name)} = ${renderTsExpr(expr)};`];
    }
    case "expression": {
      // A mutating operation on a let-bound aggregate instance → RELOAD fresh,
      // mutate, then persist (the route handler's load → mutate → save).  The
      // reload matters: an earlier save of the same row moved its
      // optimistic-concurrency version, so acting on the held object would
      // raise a ConcurrencyError.
      const call =
        s.expr.kind === "method-call" && s.expr.receiver.kind === "ref"
          ? operationAct(s.expr, acting)
          : undefined;
      if (call) {
        const repo = repoHandle(call.agg.name);
        return [
          `${call.row} = (await ${repo}.findById(${call.row}.id))!;`,
          `await ${repo}.save(${call.answers ? `(${call.act}).row` : call.act});`,
        ];
      }
      const { before, expr } = actsAhead(s.expr, acting);
      return [...before, `${renderTsExpr(expr)};`];
    }
    case "expect": {
      const { before, expr } = actsAhead(s.expr, acting);
      const explicit = renderExplicitMatcher(expr, ctx);
      if (explicit) return [...before, explicit.trimStart()];
      throw new Error("expect requires a matcher (e.g. expect(x).toBe(y)).");
    }
    case "expect-throws":
      return [renderRejection(s, ctx, (call) => rejectedActs(call, acting))];
    case "principal":
      // A body `as { … }` line: rebind the ambient frame's principal.
      if (!user) return [];
      return [`await ${T.actAsUser}(${renderPrincipalClaims(s.principal, user, ctx)});`];
    default:
      // let / expression / expect(-throws) are the surviving integration shapes;
      // anything else is an IR-validator gap.
      throw new Error(`unsupported integration-test statement '${s.kind}'`);
  }
}

/** The body of the call a rejection expects to be refused: its acts, then what is left. */
function rejectedActs(call: ExprIR, acting: Acting): string {
  const only = createAct(call, acting) ?? operationAct(call, acting);
  if (only) return `${only.act};`;
  const { before, expr } = actsAhead(call, acting);
  return [...before, `${renderTestExpr(expr, acting.ctx)};`].join(" ");
}

/** One `as { … }` claim value as a TS literal of the claim's declared type:
 *  an id claim goes through its branded `Ids` factory, every other settable
 *  claim (`string` / `guid` / `string[]`) is plain JSON. */
/** The principal a test runs as (`testPrincipal`): the dev-stub identity with
 *  the test's `as { … }` claims replacing the fields they name — the same
 *  principal the unit tier passes. */
function renderPrincipalClaims(
  p: TestPrincipalIR | undefined,
  user: TestPrincipalShape,
  ctx: BoundedContextIR,
): string {
  return renderTestPrincipal(testPrincipal(user, p, enumPool(ctx)), TS_PRINCIPAL);
}

function renderTest(
  t: TestIR,
  ctx: BoundedContextIR,
  user: TestPrincipalShape | undefined,
  work: string,
): string[] {
  const reassigned = reassignedBindings(t);
  const bound = letNames(t);
  let n = 0;
  const free = (): string => {
    let name: string;
    do name = `acted${++n === 1 ? "" : n}`;
    while (bound.has(name));
    return name;
  };
  const acting: Acting = { ctx, work, free };
  const body = t.statements.flatMap((s) => renderStmt(s, acting, reassigned, user));
  // Each test runs inside `isolated` (the file's rollback-per-test
  // transaction, `integrationIsolation`).
  if (!user) {
    return [
      `  it(${JSON.stringify(t.name)}, () =>`,
      "    isolated(async () => {",
      ...body.map((l) => `      ${l}`),
      "    }));",
    ];
  }
  // Under auth every repository reads its principal from the ambient request
  // frame, so the body runs inside one — the test principal, with the test's
  // `as { … }` claims.
  return [
    `  it(${JSON.stringify(t.name)}, () =>`,
    "    isolated(() =>",
    `      ${T.runAsUser}(${renderPrincipalClaims(t.principal, user, ctx)}, async () => {`,
    ...body.map((l) => `        ${l}`),
    "      })));",
  ];
}

/** What the suite's database is spelled as on one persistence adapter. */
interface DatabaseLines {
  readonly imports: string[];
  /** The connection the tests share. */
  readonly connection: string;
  /** The body of `beforeAll`: connect to `url`, then migrate. */
  readonly connect: (url: string) => string[];
  /** `isolated`, with `wire` wiring the repositories on `scoped`. */
  readonly isolated: (wire: readonly string[]) => string[];
}

function drizzleLines(migrator: string | undefined): DatabaseLines {
  return {
    imports: [
      `import { Pool } from "pg";`,
      `import { TransactionRollbackError } from "drizzle-orm";`,
      `import { drizzle } from "drizzle-orm/node-postgres";`,
      `import { migrate } from ${JSON.stringify(migrator ?? "drizzle-orm/node-postgres/migrator")};`,
      `import * as schema from "${barrel("schema")}";`,
    ],
    connection: "let pool: Pool;",
    connect: (url) => [
      `pool = new Pool({ connectionString: ${url} });`,
      `await migrate(drizzle(pool, { schema }), { migrationsFolder: "./${NODE_FILES.migrations}" });`,
    ],
    isolated: (wire) => [
      "  const db = drizzle(pool, { schema });",
      "  await db",
      "    .transaction(async (tx) => {",
      "      const scoped = tx as unknown as typeof db;",
      ...wire,
      "      await body();",
      "      tx.rollback();",
      "    })",
      "    .catch((err: unknown) => {",
      "      if (!(err instanceof TransactionRollbackError)) throw err;",
      "    });",
    ],
  };
}

/** The project's own MikroORM config reads `DATABASE_URL` as it loads and
 *  refuses to without one, so it is imported once the suite's is set. */
function mikroLines(migrator: string | undefined): DatabaseLines {
  return {
    imports: [
      `import { MikroORM } from "@mikro-orm/postgresql";`,
      ...(migrator ? [`import { migrate } from ${JSON.stringify(migrator)};`] : []),
    ],
    connection: "let orm: MikroORM;",
    connect: (url) => [
      `process.env.DATABASE_URL = ${url};`,
      `const { default: config } = await import("${NODE_MODULES.mikroConfig}");`,
      "orm = await MikroORM.init(config);",
      ...(migrator
        ? [`await migrate(orm.em, { migrationsFolder: "./${NODE_FILES.migrations}" });`]
        : []),
    ],
    isolated: (wire) => [
      '  const undo = new Error("rolled back");',
      "  await orm.em",
      "    .fork()",
      "    .transactional(async (scoped) => {",
      ...wire,
      "      await body();",
      "      throw undo;",
      "    })",
      "    .catch((err: unknown) => {",
      "      if (err !== undo) throw err;",
      "    });",
    ],
  };
}

/** Emit `test/<ctx>.integration.test.ts` for a context that declares integration
 *  tests, or null when it declares none.  `inProcessDispatcher` says whether the
 *  deployable's `http/workflows.ts` exports `createInProcessDispatcher` — the
 *  caller reads it off the emitted file, so the import cannot name a symbol
 *  that does not exist. */
export function renderContextIntegrationTest(
  ctx: BoundedContextIR,
  opts: {
    inProcessDispatcher: boolean;
    persistence: "drizzle" | "mikroorm";
    /** Module `migrate` is imported from: the project's own runner, when it
     *  ships one. */
    migrator?: string;
    /** The system's `user { … }` fields when the project emits the auth
     *  layer (`auth/middleware.ts` + `auth/dev-stub.ts`): every test then runs
     *  inside `runAsUser`.  Absent ⇒ no principal is bound. */
    user?: TestPrincipalShape;
    /** The database the suite connects to when the environment names none:
     *  the deployable's own, which `db-init/` creates.  Another project's
     *  suite migrating the same database collides with this one. */
    database: string;
  },
): string | null {
  if (ctx.tests.length === 0) return null;

  let work = "work";
  while (ctx.tests.some((t) => letNames(t).has(work))) work += "_";
  const body: string[] = [`describe(${JSON.stringify(`${ctx.name} (integration)`)}, () => {`];
  const uses = collectTestHelperUses(() => {
    for (const t of ctx.tests) {
      body.push(...renderTest(t, ctx, opts.user, work));
      body.push("");
    }
  });
  body.push("});");
  const bodyStr = body.join("\n");

  // Repositories referenced by the body (a create/op/find on the aggregate) →
  // the ones to import + wire.  Narrow so an unused import doesn't trip tsc/biome.
  const usedAggs = ctx.aggregates.filter(
    (a) =>
      ctx.repositories.some((r) => r.aggregateName === a.name) &&
      bodyStr.includes(`${repoHandle(a.name)}.`),
  );
  // Value objects, enums, `Ids` and `Decimal` the body constructs or names —
  // the same body-derived set the aggregate-level unit tests import.
  const value = testBodyValueImports(bodyStr, ctx);
  // A context that runs workflows wires the SYNCHRONOUS in-process dispatcher
  // so a `save`'s emitted event fires its reactors inline (a placed order
  // reserves stock before the next read) — when the deployable emits one;
  // without event subscriptions there is no reactor to fire and
  // `createInProcessDispatcher` does not exist, so the no-op stands in.
  const cascade = ctx.workflows.length > 0 && opts.inProcessDispatcher;

  const lines: string[] = [];
  lines.push("// Auto-generated.  Do not edit by hand.");
  lines.push(`import { describe, it, expect, beforeAll } from "vitest";`);
  lines.push(...value.decimal);
  const database = (opts.persistence === "mikroorm" ? mikroLines : drizzleLines)(opts.migrator);
  lines.push(...database.imports);
  if (cascade) {
    lines.push(`import { createInProcessDispatcher } from "${NODE_MODULES.workflows}";`);
  } else {
    lines.push(`import { NoopDomainEventDispatcher } from "${barrel("events")}";`);
  }
  for (const a of usedAggs) {
    lines.push(`import { ${a.name}Repository } from "${repositoryModule(a.name)}";`);
  }
  lines.push(...value.domain);
  if (uses.rejection || uses.gate || uses.value) lines.push(...domainRejectionPrelude(uses, true));
  if (bodyStr.includes(TEST_PRINCIPAL_CALL)) {
    // The principal a currentUser-reading operation takes: the one the test
    // has bound in the ambient frame.
    lines.push(
      "",
      `function ${TEST_PRINCIPAL_CALL.slice(0, -2)}() {`,
      `  return ${T.requireCurrentUser}();`,
      "}",
    );
  }
  lines.push("");
  lines.push(
    `let repos: { ${usedAggs.map((a) => `${lowerFirst(a.name)}: ${a.name}Repository`).join("; ")} };`,
  );
  // The work of the running test, for whoever it runs as.
  const acts = new RegExp(`\\(${work}, `).test(bodyStr);
  if (acts) lines.push(`let ${work}: ReturnType<typeof ${T.ambientWork}>;`);
  lines.push("");
  // Rollback per test is the one isolation the plan answers; a new answer
  // fails this line at compile time until the emitter renders it.
  integrationIsolation(ctx).kind satisfies "rollback-per-test";
  lines.push(database.connection);
  lines.push("");
  const url = `process.env.${RUNTIME_ENV.testDatabaseUrl} ?? "postgres://postgres:postgres@localhost:5432/${opts.database}"`;
  lines.push("beforeAll(async () => {", ...database.connect(url).map((l) => `  ${l}`), "});");
  lines.push("");
  lines.push(
    "/** Run one test inside a transaction rolled back at its end, so every test starts",
    " *  from the database the migrations left.  The repositories' own transactions",
    " *  become savepoints inside it. */",
    "async function isolated(body: () => Promise<void>): Promise<void> {",
    ...database.isolated([
      cascade
        ? "      const events = createInProcessDispatcher(scoped);"
        : "      const events = NoopDomainEventDispatcher;",
      `      ${acts ? "" : "const "}${work} = ${T.ambientWork}(scoped, events);`,
      `      repos = { ${usedAggs
        .map((a) => `${lowerFirst(a.name)}: ${openOnWork(`${a.name}Repository`, work)}`)
        .join(", ")} };`,
    ]),
    "}",
  );
  lines.push("");
  lines.push(...body);
  return `${lines.join("\n")}\n`;
}
