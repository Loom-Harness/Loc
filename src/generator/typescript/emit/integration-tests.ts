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

import { serviceOpReadRepos } from "../../../ir/plan/service-read-repos.js";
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
import { errorTags } from "../../../ir/util/entry-result.js";
import { isMergePatchUpdate } from "../../../ir/util/merge-patch.js";
import { enumPool } from "../../../ir/util/reachable-types.js";
import { mapExprChildren, walkExprDeep } from "../../../ir/util/walk.js";
import { escapeTsIdent, lowerFirst } from "../../../util/naming.js";
import { PRINCIPAL_ROLE } from "../../../util/principal.js";
import { repoVerbMethod, repoVerbOpAt } from "../../../util/repository-contract.js";
import { RUNTIME_ENV } from "../../../util/runtime-wire-names.js";
import { ref } from "../../_imports/symbol.js";
import { refType, tsNamed } from "../../_imports/ts.js";
import { coerceTestArgs, testRepoReadParams } from "../../_test/arg-coercion.js";
import { renderTestPrincipal } from "../../_test/principal-target.js";
import { gateNames } from "../gates-builder.js";
import {
  aggregateGatesModule,
  authModule,
  NODE_FILES,
  NODE_MODULES,
  repositoryModule,
} from "../layout.js";
import { openOnWork, repositoryRef, STORE_WORK } from "../open-repository.js";
import { renderModuleExpr } from "../render-module-expr.js";
import { T } from "../ts-symbols.js";
import {
  collectTestHelperUses,
  domainRejectionPrelude,
  renderCreateInput,
  renderExplicitMatcher,
  renderRejection,
  renderTestExpr,
  TEST_BODY_SLOTS,
  TEST_PRINCIPAL_CALL,
  TS_PRINCIPAL,
  TS_TEST_LITERAL,
  testBodyCtx,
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

/** What a body acts with: the `work` its repositories are opened on, `actOn`, which goes on
 *  with another, and names no `let` of the body binds. */
interface Acting {
  readonly ctx: BoundedContextIR;
  readonly work: string;
  readonly actOn: string;
  readonly free: () => string;
  /** A `role` in an `as { … }` clause seats a member (`contextTestsSeatMember`). */
  readonly seats: boolean;
  /** The names the body binds. */
  readonly bound: ReadonlySet<string>;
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
):
  | {
      agg: AggregateIR;
      act: string;
      row: string;
      /** The name the row is held by, where the receiver is one. */
      held: string | undefined;
      answers: TypeIR | undefined;
    }
  | undefined {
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
    held: e.receiver.kind === "ref" ? e.receiver.name : undefined,
    answers: op.returnType,
  };
}

type OperationAct = NonNullable<ReturnType<typeof operationAct>>;

/** The line that reads the row a `let` holds again, ahead of `call`.  A call that is to be
 *  `refused` may be made by a caller who cannot see the row: the test then keeps the copy
 *  it holds, for this call and for the lines after it. */
const readAgain = (call: OperationAct, { bound }: Acting, refused = false): string[] => {
  if (!bound.has(call.held ?? "")) return [];
  const read = `(await ${repoHandle(call.agg.name)}.findById(${call.row}.id))`;
  return [`${call.row} = ${read}${refused ? ` ?? ${call.row}` : "!"};`];
};

/** The call of an operation as a route makes it: the row a `let` holds is read again, the
 *  operation runs, and its row is stored, which delivers its events.  The read comes
 *  first because a save of the same row through another binding, or by a reaction, moved
 *  its version.  `answer` binds what the operation answers.  One that answers one of its
 *  `errors` left the row as it was, and a store takes no such row. */
function storedOperation(call: OperationAct, acting: Acting, answer?: string): string[] {
  const repo = repoHandle(call.agg.name);
  const reload = readAgain(call, acting);
  if (!call.answers) return [...reload, `await ${repo}.save(${call.act});`];
  const errors = errorTags(call.answers);
  if (answer === undefined && errors.length === 0) {
    return [...reload, `await ${repo}.save((${call.act}).row);`];
  }
  const row = acting.free();
  const result = answer ?? acting.free();
  const stands = errors.map((e) => `${result}.type !== ${JSON.stringify(e)}`).join(" && ");
  return [
    ...reload,
    `const { row: ${row}, result: ${result} } = ${call.act};`,
    `${stands === "" ? "" : `if (${stands}) `}await ${repo}.save(${row});`,
  ];
}

/** The awaited call of a domain-service operation that reads: it takes the repositories
 *  it reads ahead of its own arguments.  Undefined for anything else. */
function serviceRead(
  e: ExprIR,
  { ctx }: Acting,
): { act: string; answers: TypeIR | undefined } | undefined {
  if (e.kind !== "call" || e.callKind !== "domain-service" || !e.serviceRef) return undefined;
  const { service, op } = e.serviceRef;
  const ports = serviceOpReadRepos(ctx, service, op);
  if (ports.length === 0) return undefined;
  return {
    act: renderModuleExpr(e, {
      ...testBodyCtx(ctx),
      readRepoArgs: () => ports.map((p) => repoHandle(p.aggregate)),
    }),
    answers: ctx.domainServices
      .find((s) => s.name === service)
      ?.operations.find((o) => o.name === op)?.returnType,
  };
}

/** `e` with every act and every service read in it done ahead of it, in order: each is
 *  awaited on lines of its own (`before`), an act is stored, and each stands in `e` as the
 *  local that holds what it answered.  With `within`, `e` itself stays: only what its
 *  receiver and arguments hold goes ahead. */
function actsAhead(e: ExprIR, acting: Acting, within = false): { before: string[]; expr: ExprIR } {
  const before: string[] = [];
  const visit = (x: ExprIR): ExprIR => {
    const inner = mapExprChildren(x, visit);
    const read = serviceRead(inner, acting);
    if (read) {
      const name = acting.free();
      before.push(`const ${name} = ${read.act};`);
      const { answers: type } = read;
      return { kind: "ref", name, refKind: "let", ...(type ? { type } : {}) } as ExprIR;
    }
    const create = createAct(inner, acting);
    const call = create ? undefined : operationAct(inner, acting);
    if (!create && !call) return inner;
    const name = acting.free();
    if (create) {
      before.push(`const ${name} = await ${repoHandle(create.agg.name)}.insert(${create.act});`);
    } else if (call) {
      before.push(...storedOperation(call, acting, call.answers ? name : undefined));
    }
    const type: TypeIR | undefined = create
      ? { kind: "entity", name: create.agg.name, declKind: "aggregate" }
      : call?.answers;
    return { kind: "ref", name, refKind: "let", ...(type ? { type } : {}) } as ExprIR;
  };
  return { expr: within ? mapExprChildren(e, visit) : visit(e), before };
}

const repoHandle = (aggName: string): string => `repos.${lowerFirst(aggName)}`;

/** Every name the body of `t` binds. */
const letNames = (t: TestIR): Set<string> =>
  new Set(t.statements.flatMap((s) => (s.kind === "let" ? [s.name] : [])));

/** The names an operation is called on, each read again ahead of the call
 *  (`readAgain`), so its binding is a `let`. */
function reassignedBindings(t: TestIR): Set<string> {
  const names = new Set<string>();
  for (const s of t.statements) {
    const roots: ExprIR[] =
      s.kind === "expect-throws" ||
      s.kind === "let" ||
      s.kind === "expression" ||
      s.kind === "expect"
        ? [s.expr]
        : [];
    for (const root of roots)
      walkExprDeep(root, (e) => {
        if (
          e.kind === "method-call" &&
          e.receiverType.kind === "entity" &&
          !e.isCollectionOp &&
          e.receiver.kind === "ref"
        )
          names.add(e.receiver.name);
      });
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
      const name = escapeTsIdent(s.name);
      const decl = `${reassigned.has(s.name) ? "let" : "const"} ${name}`;
      const create = createAct(s.expr, acting);
      if (create) {
        return [`${decl} = await ${repoHandle(create.agg.name)}.insert(${create.act});`];
      }
      const find = findCallOf(s.expr, ctx);
      if (find) {
        const args = find.paged
          ? `1, Number.MAX_SAFE_INTEGER, "id", "asc"`
          : coerceTestArgs(
              testRepoReadParams(find.member, find.aggName, ctx),
              find.args,
              (a) => renderModuleExpr(a, testBodyCtx(ctx)),
              TS_TEST_LITERAL,
            ).join(", ");
        const read = `await ${repoHandle(find.aggName)}.${find.method}(${args})`;
        const call = find.paged ? `(${read}).items` : read;
        return [`${decl} = ${find.nullable ? `(${call})!` : call};`];
      }
      const call = operationAct(s.expr, acting);
      if (call?.answers) return storedOperation(call, acting, name);
      const { before, expr } = actsAhead(s.expr, acting);
      return [...before, `${decl} = ${renderModuleExpr(expr, testBodyCtx(ctx))};`];
    }
    case "expression": {
      const call = operationAct(s.expr, acting);
      if (call) return storedOperation(call, acting);
      const { before, expr } = actsAhead(s.expr, acting);
      return [...before, `${renderModuleExpr(expr, testBodyCtx(ctx))};`];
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
      // A body `as { … }` line: the rest runs for that user.
      if (!user) return [];
      return [
        seatedLine(s.principal, user, acting) ??
          `${acting.actOn}(${acting.seats ? `await ${T.actingAsMember}` : T.actingAs}(${acting.work}, ${renderPrincipalClaims(s.principal, user, ctx)}));`,
      ];
    default:
      // let / expression / expect(-throws) are the surviving integration shapes;
      // anything else is an IR-validator gap.
      throw new Error(`unsupported integration-test statement '${s.kind}'`);
  }
}

/** The line from which the test goes on as `p`, an active member of their tenant, where
 *  the clause names a `role`. */
function seatedLine(
  p: TestPrincipalIR | undefined,
  user: TestPrincipalShape,
  { ctx, work, actOn, seats }: Acting,
): string | undefined {
  const role = p?.claims.find((c) => c.name === PRINCIPAL_ROLE)?.value;
  return seats && role !== undefined
    ? `${actOn}(await ${T.seated}(${work}, ${renderPrincipalClaims(p, user, ctx)}, ${JSON.stringify(role)}));`
    : undefined;
}

/** The body of the call a rejection expects to be refused: its acts, then what is left.
 *  An operation's row is read again first, as for a call that succeeds: an earlier refusal
 *  spent the copy the test holds. */
function rejectedActs(call: ExprIR, acting: Acting): string {
  const { before: inside, expr: direct } = actsAhead(call, acting, true);
  const refused = operationAct(direct, acting);
  if (refused) return [...inside, ...readAgain(refused, acting, true), `${refused.act};`].join(" ");
  const only = createAct(direct, acting) ?? serviceRead(direct, acting);
  if (only) return [...inside, `${only.act};`].join(" ");
  const { before, expr } = actsAhead(call, acting);
  return [...before, `${renderTestExpr(expr, acting.ctx)};`].join(" ");
}

/** One `as { … }` claim value as a TS literal of the claim's declared type:
 *  an id claim goes through its branded `Ids` factory, every other settable
 *  claim (`string` / `guid` / `string[]`) is plain JSON. */
/** The principal a test runs as (`testPrincipal`): the default identity with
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
  names: Pick<Acting, "work" | "actOn" | "seats">,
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
  const acting: Acting = { ctx, ...names, free, bound };
  const seat = user && seatedLine(t.principal, user, acting);
  const body = [
    ...(seat ? [seat] : []),
    ...t.statements.flatMap((s) => renderStmt(s, acting, reassigned, user)),
  ];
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
  // With a sign-in a test names its user: the test principal, with the claims of its
  // `as { … }`.
  return [
    `  it(${JSON.stringify(t.name)}, () =>`,
    `    isolated(${renderPrincipalClaims(t.principal, user, ctx)}, async () => {`,
    ...body.map((l) => `      ${l}`),
    "    }));",
  ];
}

/** What the suite's database is spelled as on one persistence adapter. */
interface DatabaseLines {
  /** The connection the tests share. */
  readonly connection: string;
  /** The body of `beforeAll`: connect to `url`, then migrate. */
  readonly connect: (url: string) => string[];
  /** The body of `isolated`, with `wire` running the test on `scoped`. */
  readonly isolated: (wire: readonly string[]) => string[];
}

function drizzleLines(migrator: string | undefined): DatabaseLines {
  const migrate = ref(tsNamed(migrator ?? "drizzle-orm/node-postgres/migrator", "migrate"));
  const Pool = tsNamed("pg", "Pool");
  return {
    connection: `let pool: ${refType(Pool)};`,
    connect: (url) => [
      `pool = new ${ref(Pool)}({ connectionString: ${url} });`,
      `await ${migrate}(${T.drizzle}(pool, { schema: ${T.schema} }), { migrationsFolder: "./${NODE_FILES.migrations}" });`,
    ],
    isolated: (wire) => [
      `  const db = ${T.drizzle}(pool, { schema: ${T.schema} });`,
      "  await db",
      "    .transaction(async (scoped) => {",
      ...wire,
      "      scoped.rollback();",
      "    })",
      "    .catch((err: unknown) => {",
      `      if (!(err instanceof ${ref(tsNamed("drizzle-orm", "TransactionRollbackError"))})) throw err;`,
      "    });",
    ],
  };
}

/** The project's own MikroORM config reads `DATABASE_URL` as it loads and
 *  refuses to without one, so it is imported once the suite's is set. */
function mikroLines(migrator: string | undefined): DatabaseLines {
  return {
    connection: `let orm: ${refType(tsNamed("@mikro-orm/postgresql", "MikroORM"))};`,
    connect: (url) => [
      `process.env.DATABASE_URL = ${url};`,
      `const { default: config } = await import("${NODE_MODULES.mikroConfig}");`,
      `orm = await ${T.MikroORM}.init(config);`,
      ...(migrator
        ? [
            `await ${ref(tsNamed(migrator, "migrate"))}(orm.em, { migrationsFolder: "./${NODE_FILES.migrations}" });`,
          ]
        : []),
    ],
    isolated: (wire) => [
      '  const undo = new Error("rolled back");',
      "  await orm.em",
      "    .fork()",
      "    .transactional(async (scoped) => {",
      ...wire,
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
    /** The project has `platform/caller-lookups.ts`: a reaction the test starts may run a
     *  block for another caller, and there is no app here to bind it. */
    callerLookups?: boolean;
    /** A test of the context seats its user as a member. */
    seatsMembers?: boolean;
    /** Module `migrate` is imported from: the project's own runner, when it
     *  ships one. */
    migrator?: string;
    /** The system's `user { … }` fields when the project emits the auth
     *  layer (`auth/middleware.ts`): every test then names its user.  Absent ⇒
     *  a test runs for nobody. */
    user?: TestPrincipalShape;
    /** The database the suite connects to when the environment names none:
     *  the deployable's own, which `db-init/` creates.  Another project's
     *  suite migrating the same database collides with this one. */
    database: string;
  },
): string | null {
  if (ctx.tests.length === 0) return null;

  const unbound = (name: string): string =>
    ctx.tests.some((t) => letNames(t).has(name)) ? unbound(`${name}_`) : name;
  const names = {
    work: unbound("work"),
    actOn: unbound("actOn"),
    seats: opts.seatsMembers === true,
  };
  const { work, actOn } = names;
  const body: string[] = [`describe(${JSON.stringify(`${ctx.name} (integration)`)}, () => {`];
  const uses = collectTestHelperUses(() => {
    for (const t of ctx.tests) {
      body.push(...renderTest(t, ctx, opts.user, names));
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
      new RegExp(`\\b${repoHandle(a.name)}\\b`).test(bodyStr),
  );
  // A context that runs workflows wires the SYNCHRONOUS in-process dispatcher
  // so a `save`'s emitted event fires its reactors inline (a placed order
  // reserves stock before the next read) — when the deployable emits one;
  // without event subscriptions there is no reactor to fire and
  // `createInProcessDispatcher` does not exist, so the no-op stands in.
  const cascade = ctx.workflows.length > 0 && opts.inProcessDispatcher;

  const database = (opts.persistence === "mikroorm" ? mikroLines : drizzleLines)(opts.migrator);
  const lines: string[] = [
    "// Auto-generated.  Do not edit by hand.",
    'import { describe, it, expect, beforeAll } from "vitest";',
    ...TEST_BODY_SLOTS,
  ];
  if (uses.rejection || uses.gate || uses.value) lines.push(...domainRejectionPrelude(uses, true));
  if (bodyStr.includes(TEST_PRINCIPAL_CALL)) {
    // The principal a currentUser-reading operation takes: the one the test runs for.
    lines.push(
      "",
      `function ${TEST_PRINCIPAL_CALL.slice(0, -2)}() {`,
      `  return ${T.userOf}(${work}.caller);`,
      "}",
    );
  }
  lines.push("");
  lines.push(
    `let repos: { ${usedAggs.map((a) => `${lowerFirst(a.name)}: ${refType(tsNamed(repositoryModule(a.name), `${a.name}Repository`))}`).join("; ")} };`,
  );
  // The work of the running test, for whoever it runs as.
  const usesWork =
    bodyStr.includes(TEST_PRINCIPAL_CALL) || new RegExp(`\\(${work}, `).test(bodyStr);
  if (usesWork) lines.push(`let ${work}: ${STORE_WORK};`);
  lines.push(
    "/** Go on with `opened`: its caller, and repositories on it. */",
    `function ${actOn}(opened: ${STORE_WORK}): void {`,
    ...(usesWork ? [`  ${work} = opened;`] : []),
    `  repos = { ${usedAggs
      .map((a) => `${lowerFirst(a.name)}: ${openOnWork(repositoryRef(a.name), "opened")}`)
      .join(", ")} };`,
    "}",
    "",
  );
  // Rollback per test is the one isolation the plan answers; a new answer
  // fails this line at compile time until the emitter renders it.
  integrationIsolation(ctx).kind satisfies "rollback-per-test";
  lines.push(database.connection);
  lines.push("");
  const url = `process.env.${RUNTIME_ENV.testDatabaseUrl} ?? "postgres://postgres:postgres@localhost:5432/${opts.database}"`;
  lines.push(
    "beforeAll(async () => {",
    ...(cascade && opts.callerLookups ? [`  ${T.bindStoredLookups}();`] : []),
    ...database.connect(url).map((l) => `  ${l}`),
    "});",
  );
  lines.push("");
  lines.push(
    "/** Run one test inside a transaction rolled back at its end, so every test starts",
    " *  from the database the migrations left.  The repositories' own transactions",
    " *  become savepoints inside it. */",
    `async function isolated(${opts.user ? `claims: ${refType(tsNamed(authModule("user-types"), "UserClaims"))}, ` : ""}body: () => Promise<void>): Promise<void> {`,
    ...database.isolated([
      cascade
        ? `      const events = ${T.createInProcessDispatcher}(scoped);`
        : `      const events = ${T.NoopDomainEventDispatcher};`,
      `      await ${T.testing}(scoped, events, ${opts.user ? "claims, " : ""}(opened) => {`,
      `        ${actOn}(opened);`,
      "        return body();",
      "      });",
    ]),
    "}",
  );
  lines.push("");
  lines.push(...body);
  return `${lines.join("\n")}\n`;
}
