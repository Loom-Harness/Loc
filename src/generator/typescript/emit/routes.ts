import { isChangeAudited } from "../../../ir/plan/change-audit.js";
import type { PartnerLinkPlan } from "../../../ir/plan/cross-org-emit.js";
import { INFO_PATH, SCRAPE_PATHS } from "../../../ir/plan/entry-surface.js";
import {
  hasDurableEvents,
  type MembershipRolePlan,
  routedPolymorphicRead,
} from "../../../ir/plan/index.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import type { EnrichedBoundedContextIR } from "../../../ir/types/loom-ir.js";
import { isMaterializedProjection, isQueryTimeProjection } from "../../../ir/types/loom-ir.js";
import {
  aggregatesHaveSavePreconditions,
  aggregatesHaveUniqueKeys,
  aggregatesNeedConcurrency,
} from "../../../ir/util/aggregate-flags.js";
import { contextStaticSubpathRoutes } from "../../../ir/util/api-surface.js";
import { realtimeEventTypes } from "../../../ir/util/channels.js";
import { existsReadAggregates } from "../../../ir/util/in-app-exists.js";
import { revokedSinceInviteSql } from "../../../ir/util/membership-aggregate.js";
import { opHasProvSite } from "../../../ir/util/prov-id.js";
import {
  MISSING_FILE_PART_DETAIL,
  wireCode,
  wireFixedDetail,
  wireStatus,
  wireTitle,
} from "../../../ir/util/wire-policy.js";
import { API_BASE_PATH, AUTH_BASE_PATH } from "../../../util/api-base.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst, plural } from "../../../util/naming.js";
import { RUNTIME_ENV } from "../../../util/runtime-wire-names.js";
import {
  BASELINE_SECURITY_HEADERS,
  HSTS_HEADER,
  SECURE_TRANSPORT_ENV,
  SECURE_TRANSPORT_OFF_VALUES,
} from "../../../util/security-headers.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import {
  resetTableDiscoverySql,
  TEST_CLOCK_PATH,
  TEST_FAIL_SEND_PATH,
  TEST_RESET_ENV,
  TEST_RESET_HEADER,
  TEST_RESET_PATH,
  TEST_RESET_TOKEN_ENV,
  TEST_SETTLE_PATH,
} from "../../../util/test-reset.js";
import { TOOLCHAIN_VERSION } from "../../../util/toolchain-version.js";
import { ref } from "../../_imports/symbol.js";
import { jsGlobal, tsImportSlot, tsNamed } from "../../_imports/ts.js";
import { renderHonoBaseLogCall, renderHonoLogCall } from "../../_obs/render-hono.js";
import { CHAIN_MANIFEST } from "../../_persistence/chain-folders.js";
import { PG_UNIQUE_VIOLATION } from "../../_persistence/pg-sqlstate.js";
import { baseRoutesImports, baseRoutesMount } from "../base-reader-builder.js";
import {
  authModule,
  barrel,
  NODE_MODULES,
  obsFile,
  obsModule,
  repositoryModule,
  resourceModule,
  routesModule,
} from "../layout.js";
import { drizzleScopeFnName } from "../repository-find-predicate.js";
import { savePreconditionArmLines } from "../save-precondition-arm.js";
import { T, TT } from "../ts-symbols.js";
import { tsNotFoundThrow, tsSentence } from "../wire-policy-ts.js";
import { BUILD_HASH_FILE } from "./build-info.js";
import { MIGRATIONS_DIR } from "./migrations.js";
import { rowClassOf } from "./mikroorm-entities.js";
// The per-aggregate routes file is built procedurally in
// `routes-builder.ts` because the OpenAPI annotations push it past
// what's pleasant to read in a template.  This file owns just the
// `createApp` composition entry, which mounts each aggregate's
// sub-router and exposes `/openapi.json`.
/** A per-served-api explicit-route router (unfoldable-api-derivation.md, A2) to
 *  mount in `createApp`: the exported factory name, its module path, and the
 *  base path it mounts at. */
export interface ExplicitRouterMount {
  fn: string;
  module: string;
  mountPath: string;
}

/** The token check every test hook opens with. */
function testHookGuard(): string[] {
  return [
    `      const given = Buffer.from(c.req.header(${JSON.stringify(TEST_RESET_HEADER)}) ?? "");`,
    "      const expected = Buffer.from(testResetToken);",
    "      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {",
    '        return c.json({ status: "forbidden", detail: "missing or wrong reset token" }, 403);',
    "      }",
  ];
}

/** \`settle\`: wait until the outbox holds nothing still owed delivery, then
 *  report the rows that parked since the last report.  A waiting retry is made
 *  due at once, so a listener that keeps failing parks after its attempts
 *  rather than after their backoff. */
function renderTestSettleRoute(
  usingMikro: boolean,
  tables: SystemTables,
  severalDatabases: boolean,
  outbox: boolean,
): string[] {
  const t = tables.ref("outbox");
  const run = (statement: string): string =>
    usingMikro
      ? `(await db.getConnection().execute(${JSON.stringify(statement)}))`
      : `(await db.execute(${T.sql}.raw(${JSON.stringify(statement)}))).rows`;
  const owed = "dispatched_at is null and dead_at is null";
  const perDatabase = (body: string[]): string[] =>
    severalDatabases
      ? [
          `        for (const { name } of ${T.DATABASES}) {`,
          `          const db = ${T.databaseHandle}(name);`,
          ...body.map((l) => `  ${l}`),
          "        }",
        ]
      : body;
  return [
    "    const reportedParked = new Set<string>();",
    `    app.post(${JSON.stringify(TEST_SETTLE_PATH)}, async (c) => {`,
    ...testHookGuard(),
    "      const body = (await c.req.json()) as { forget?: unknown };",
    "      const parked: { type: string; destination: string | null; error: string | null }[] = [];",
    ...(outbox
      ? [
          "      const deadline = performance.now() + 30_000;",
          "      for (;;) {",
          "        let pending = 0;",
          ...perDatabase([
            `        ${usingMikro ? "await db.getConnection().execute(" : `await db.execute(${T.sql}.raw(`}${JSON.stringify(`update ${t} set next_attempt_at = null where ${owed} and next_attempt_at is not null`)}${usingMikro ? ")" : "))"};`,
            `        const counted = ${run(`select count(*)::int as n from ${t} where ${owed}`)} as { n: number }[];`,
            "        pending += counted[0]?.n ?? 0;",
          ]),
          "        if (pending === 0) break;",
          "        if (performance.now() > deadline) return c.json({ settled: false, parked: [] });",
          "        await new Promise((resolve) => setTimeout(resolve, 25));",
          "      }",
          ...(severalDatabases
            ? [
                `      for (const { name } of ${T.DATABASES}) {`,
                `      const db = ${T.databaseHandle}(name);`,
              ]
            : []),
          `      const dead = ${run(`select id::text as id, type, destination, last_error from ${t} where dead_at is not null`)} as { id: string; type: string; destination: string | null; last_error: string | null }[];`,
          "      for (const row of dead) {",
          "        if (reportedParked.has(row.id)) continue;",
          "        reportedParked.add(row.id);",
          "        parked.push({ type: row.type, destination: row.destination, error: row.last_error });",
          "      }",
          ...(severalDatabases ? ["      }"] : []),
        ]
      : []),
    "      return c.json({ settled: true, parked: body.forget === true ? [] : parked });",
    "    });",
  ];
}

/** \`fail send\`: switch the named records' workflow sends to failing. */
function renderTestFailSendRoute(): string[] {
  return [
    `    app.post(${JSON.stringify(TEST_FAIL_SEND_PATH)}, async (c) => {`,
    ...testHookGuard(),
    "      const body = (await c.req.json()) as { records?: string[]; clear?: unknown };",
    `      if (body.clear === true) ${T.clearSendFaults}();`,
    `      ${T.failSends}(body.records ?? []);`,
    '      return c.json({ status: "ok" });',
    "    });",
  ];
}

/** The test clock's hook (`src/util/test-reset.ts`), inside the reset's opt-in:
 *  `{ ms }` moves this process's clock forward and runs the timers that came
 *  due, `{ reset: true }` puts it back on the wall clock.  A production process
 *  registers neither, so it has no way to move time. */
function renderTestClockRoute(
  usingMikro: boolean,
  timerTables: readonly string[],
  noMigrator: boolean,
): string[] {
  const clear = timerTables.map((t) => {
    const statement = JSON.stringify(`delete from ${t}`);
    return usingMikro
      ? `        await db.getConnection().execute(${statement});`
      : noMigrator
        ? `        await db.execute(${T.sql}.raw(${statement}));`
        : `        await ${T.asMigrator}(db, async (db) => { await db.execute(${T.sql}.raw(${statement})); });`;
  });
  return [
    `    ${T.installTestClock}();`,
    `    app.post(${JSON.stringify(TEST_CLOCK_PATH)}, async (c) => {`,
    `      const given = Buffer.from(c.req.header(${JSON.stringify(TEST_RESET_HEADER)}) ?? "");`,
    "      const expected = Buffer.from(testResetToken);",
    "      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {",
    '        return c.json({ status: "forbidden", detail: "missing or wrong reset token" }, 403);',
    "      }",
    "      const body = (await c.req.json()) as { ms?: unknown; reset?: unknown };",
    "      if (body.reset === true) {",
    ...(clear.length > 0
      ? [
          "        // A period claimed in the moved clock's future would hold its timer back.",
          `        if (${T.resetTestClock}()) {`,
          ...clear.map((l) => `  ${l}`),
          "        }",
        ]
      : [`        ${T.resetTestClock}();`]),
    '        return c.json({ status: "reset" });',
    "      }",
    '      if (typeof body.ms !== "number" || !Number.isSafeInteger(body.ms) || body.ms < 0) {',
    `        return c.json({ status: "bad-request", detail: "ms must be a whole number of milliseconds" }, ${wireStatus("malformed-body")});`,
    "      }",
    `      await ${T.advanceTestClock}(body.ms);`,
    '      return c.json({ status: "advanced" });',
    "    });",
  ];
}

/**
 * The dev-only state-reset route (`src/util/test-reset.ts`).
 *
 * The emitted `e2e/` suite calls this before every test so each block sees
 * only the rows it creates.  Without it the suite is green on a fresh
 * database and red on the second run of the same one — and since the
 * generated compose stack keeps a named `pgdata` volume, the second run is
 * the documented one (F3).
 *
 * REGISTRATION IS THE SERVER-SIDE HALF OF THE SAFETY CONTRACT.  The route is
 * wrapped in a runtime `if`, not merely guarded inside the handler: unless an
 * operator sets BOTH `TEST_RESET=1` and a `TEST_RESET_TOKEN`, the
 * path is never registered, so a request answers through the ordinary
 * not-found floor having touched nothing.  Nothing is inferred from
 * `NODE_ENV`: the reset used to be on by default outside production, which
 * made `npm run dev` expose an unauthenticated truncate (finding H-30).  With
 * the switch on but no token the route stays unregistered and boot says why.
 *
 * Each request must carry the token in `x-test-reset-token`, compared with
 * `timingSafeEqual`; anything else is a 403 that touches nothing.  The path is
 * in the auth middleware's bypass list (an auth-bearing suite need not mint a
 * principal to empty a table), so the token is its authentication.
 *
 * The client half lives in the emitted suite, which only SENDS the request
 * when it holds the token and its base URL is loopback (`__isLoopbackBase`).
 *
 * Tables are discovered at RUNTIME rather than baked in at generation time,
 * so the reset also reaches what the model does not describe but the backend
 * creates — the outbox, materialized projections, the seed marker — and
 * cannot drift from a migration chain that has moved on.  One `TRUNCATE` for
 * the whole set: `CASCADE` must see every table at once or a foreign key
 * makes the order significant, and `RESTART IDENTITY` puts sequences back so
 * a generated id is stable from run to run.
 *
 * Seeds are re-applied afterwards when the deployable has any, because the
 * truncate takes the `_seed` marker with it.  A reset restores the
 * just-migrated-AND-seeded state, not an empty database: a test whose
 * fixtures assume seeded rows must still find them.
 */
function renderTestResetRoute(
  usingMikro: boolean,
  hasSeeds: boolean,
  tables: SystemTables,
  /** Clear every database of a deployable that keeps state in several, each
   *  as its own migrator. */
  severalDatabases = false,
  /** The project ships no migrator module (it owns no migrations): the reset
   *  runs on the handle it was given. */
  noMigrator = false,
  testClock?: { timerTables: readonly string[] },
  testDelivery?: { settle: boolean; faults: boolean; outbox: boolean },
): string[] {
  // `await asMigrator(<handle>, async (db) => { … }[, url])`, or the same
  // body called on the handle itself.
  const asOwner = (handle: string): string =>
    noMigrator ? "await (async () => {" : `await ${T.asMigrator}(${handle}, async (db) => {`;
  // MikroORM spells raw SQL `em.getConnection().execute(sql)` and hands back
  // the rows directly; drizzle spells it `db.execute(sql\`…\`)` and wraps them
  // in `{ rows }`.  The same two-line seam the timer scheduler's store uses
  // (`scheduler-builder.ts`), and the only place these handlers diverge.
  const discoverySql = JSON.stringify(resetTableDiscoverySql(tables));
  const discover = usingMikro
    ? [
        `      const found = (await db.getConnection().execute(`,
        `        ${discoverySql},`,
        `      )) as Array<{ schemaname: string; tablename: string }>;`,
      ]
    : [
        `      const found = (`,
        `        await db.execute(${T.sql}.raw(${discoverySql}))`,
        `      ).rows as Array<{ schemaname: string; tablename: string }>;`,
      ];
  const truncate = usingMikro
    ? "        await db.getConnection().execute(statement);"
    : `        await db.execute(${T.sql}.raw(statement));`;
  return [
    "  // Dev-only state reset for the emitted e2e suite — see the note on",
    "  // `renderTestResetRoute`.  Registered only when an operator opts in by",
    "  // name AND supplies a shared secret; never inferred from a profile.",
    `  const testResetToken = process.env.${TEST_RESET_TOKEN_ENV} ?? "";`,
    `  if (process.env.${TEST_RESET_ENV} === "1" && testResetToken === "") {`,
    "    console.warn(",
    `      "${TEST_RESET_ENV}=1 but ${TEST_RESET_TOKEN_ENV} is unset — the ${TEST_RESET_PATH} route is NOT registered.",`,
    "    );",
    "  }",
    `  if (process.env.${TEST_RESET_ENV} === "1" && testResetToken !== "") {`,
    `    app.post(${JSON.stringify(TEST_RESET_PATH)}, async (c) => {`,
    `      const given = Buffer.from(c.req.header(${JSON.stringify(TEST_RESET_HEADER)}) ?? "");`,
    "      const expected = Buffer.from(testResetToken);",
    "      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {",
    '        return c.json({ status: "forbidden", detail: "missing or wrong reset token" }, 403);',
    "      }",
    // The truncate and the re-seed are DDL-adjacent work the runtime role does
    // not hold privileges for; under drizzle they run as the migrator.
    ...(usingMikro
      ? severalDatabases
        ? [
            "      const resetTables: string[] = [];",
            `      for (const { name } of ${T.DATABASES}) {`,
            `      const db = ${T.databaseHandle}(name);`,
          ]
        : []
      : severalDatabases
        ? [
            "      const targets: string[] = [];",
            `      for (const { name${noMigrator ? "" : ", migratorUrl"} } of ${T.DATABASES}) {`,
            ...(noMigrator ? [`      const db = ${T.databaseHandle}(name);`] : []),
            `      targets.push(...(${asOwner(`${T.databaseHandle}(name)`)}`,
          ]
        : [`      const targets = ${asOwner("db")}`]),
    ...discover,
    "      const targets = found.map(",
    '        (t) => `"${t.schemaname}"."${t.tablename}"`,',
    "      );",
    "      if (targets.length > 0) {",
    // One statement for the whole set: `CASCADE` must see every table at
    // once or a foreign key makes the order significant, and `RESTART
    // IDENTITY` puts sequences back so a generated id is stable across runs.
    "        const statement =",
    '          `truncate table ${targets.join(", ")} restart identity cascade`;',
    truncate,
    "      }",
    ...(hasSeeds
      ? [
          `      // The truncate took \`${tables.name.seed}\` with it, so this re-applies the`,
          "      // declared seed data: a reset restores the just-migrated-AND-seeded",
          "      // state, not an empty database.",
          severalDatabases
            ? `      await ${T.runSeeds}(db, name);`
            : `      await ${T.runSeeds}(db);`,
        ]
      : []),
    ...(usingMikro
      ? severalDatabases
        ? ["      resetTables.push(...targets);", "      }", "      const targets = resetTables;"]
        : []
      : severalDatabases
        ? [
            "      return targets;",
            noMigrator ? "      })()));" : "      }, migratorUrl)));",
            "      }",
          ]
        : ["      return targets;", noMigrator ? "      })();" : "      });"]),
    '      return c.json({ status: "reset", tables: targets.length });',
    "    });",
    ...(testClock ? renderTestClockRoute(usingMikro, testClock.timerTables, noMigrator) : []),
    ...(testDelivery?.settle
      ? renderTestSettleRoute(usingMikro, tables, severalDatabases, testDelivery.outbox)
      : []),
    ...(testDelivery?.faults ? renderTestFailSendRoute() : []),
    "  }",
  ];
}

/** The registry-style object `membershipRoleMiddleware` is given: `roleOf` reads
 *  the role of the user's active membership row in the tenant it is given (the
 *  request's operating tenant, or the one a `with` block enters), or null; `bind` claims the pending rows invited by the caller's e-mail.
 *  `roleOf` names that tenant AND reads through the aggregate's own read scope,
 *  whose tenant floor is the ambient operating tenant: a caller asking from
 *  another tenant's frame gets no role, never a role held elsewhere.  `bind` crosses tenants by design (an invite binds wherever it was made),
 *  so under mikroorm it turns the entity's tenant filter off — left on, the
 *  filter narrows the update to the operating tenant and an invite made in any
 *  other tenant never binds. */
function renderMembershipRoleLookup(
  plan: MembershipRolePlan,
  usingMikro: boolean,
  /** The membership's database, on a deployable with several. */
  database: string | undefined,
): string {
  const { aggregate: agg, bind: b } = plan;
  const ttlMs = b.ttlDays * 24 * 60 * 60 * 1000;
  const cutoff = `new Date(Date.now() - ${ttlMs})`;
  const nameSet = (name: string) => `...(${name} === null ? {} : { ${b.nameField}: ${name} })`;
  // A concurrent request of the same person may claim a tenant first: the
  // active-row unique index refuses the second claim, which is then done.
  const claimed = `.catch((err: unknown) => {\n          const e = err as { code?: string; cause?: { code?: string } };\n          if ((e.code ?? e.cause?.code) !== "${PG_UNIQUE_VIOLATION}") throw err;\n        })`;
  if (usingMikro) {
    const row = ref(tsNamed(barrel("entities"), rowClassOf(agg.name)));
    return [
      "{",
      "    async roleOf(userId, org) {",
      `      return (await db.fork().findOne(${row}, { ${plan.tenantField}: org, ${plan.userField}: userId, ${plan.statusField}: ${JSON.stringify(plan.activeValue)} }))?.${plan.roleField} ?? null;`,
      "    },",
      "    async bind(userId, email, name) {",
      "      const em = db.fork();",
      `      const address = email.replace(/[\\\\%_]/g, (m) => "\\\\" + m);`,
      `      const rows = await em.find(${row}, { ${plan.statusField}: ${JSON.stringify(b.invitedValue)}, ${b.emailField}: { $ilike: address }, $or: [{ ${b.invitedAtField}: null }, { ${b.invitedAtField}: { $gt: ${cutoff} } }] }, { filters: false, orderBy: [{ ${b.invitedAtField}: "asc" }, { id: "asc" }] });`,
      `      const held = new ${jsGlobal("Set")}((await em.find(${row}, { ${plan.userField}: userId, ${plan.statusField}: ${JSON.stringify(plan.activeValue)} }, { filters: false })).map((m) => m.${plan.tenantField}));`,
      // An invite issued before the caller's latest revocation in its tenant
      // stays pending (`revokedSinceInviteSql`).
      `      const meta = em.getMetadata().get(${row});`,
      '      const table = [meta.schema, meta.tableName].filter(Boolean).map((part) => `"${part}"`).join(".");',
      `      const stale = new ${jsGlobal("Set")}((await em.getConnection().execute<{ id: string }[]>(\`select i."id" from \${table} i where ${revokedSinceInviteSql("i", "${table}", "?")}\`, [userId])).map((r) => r.id));`,
      "      for (const invite of rows) {",
      "        if (stale.has(invite.id)) continue;",
      `        if (held.has(invite.${plan.tenantField})) continue;`,
      `        held.add(invite.${plan.tenantField});`,
      `        await db.fork().nativeUpdate(${row}, { id: invite.id, ${plan.statusField}: ${JSON.stringify(b.invitedValue)} }, { ${plan.userField}: userId, ${plan.statusField}: ${JSON.stringify(plan.activeValue)}, ${nameSet("name")} }, { filters: false })${claimed};`,
      "      }",
      "    },",
      "  }",
    ].join("\n");
  }
  const t = `${T.schema}.${lowerFirst(plural(agg.name))}`;
  const scope = ref(tsNamed(barrel("read-scopes"), drizzleScopeFnName(agg)));
  const on =
    database === undefined
      ? "((handle ?? db) as typeof db)"
      : `${ref(tsNamed(NODE_MODULES.databases, "readingOn"))}(${JSON.stringify(database)}, handle)`;
  return [
    "{",
    // A lookup inside a body reads through the body's transaction.
    "    async roleOf(userId, org, handle) {",
    `      return (await ${on}.select({ role: ${t}.${plan.roleField} }).from(${t}).where(${T.and}(${T.eq}(${t}.${plan.userField}, userId), ${T.eq}(${t}.${plan.tenantField}, org), ${T.eq}(${t}.${plan.statusField}, ${JSON.stringify(plan.activeValue)}), ${scope}())).limit(1))[0]?.role ?? null;`,
    "    },",
    "    async bind(userId, email, name) {",
    // One row per tenant, the oldest invite, and none in a tenant where the
    // caller is already active: a person holds one membership there.
    `      const open = ${T.and}(${T.eq}(${t}.${plan.statusField}, ${JSON.stringify(b.invitedValue)}), ${T.sql}\`lower(\${${t}.${b.emailField}}) = lower(\${email})\`, ${T.sql}\`(\${${t}.${b.invitedAtField}} is null or \${${t}.${b.invitedAtField}} > \${${cutoff}})\`, ${T.sql}\`not ${revokedSinceInviteSql(`\${${t}}`, `\${${t}}`, "${userId}")}\`);`,
    `      const invites = await db.select({ id: ${t}.id, tenant: ${t}.${plan.tenantField} }).from(${t}).where(open).orderBy(${t}.${b.invitedAtField}, ${t}.id);`,
    `      const held = new ${jsGlobal("Set")}((await db.select({ tenant: ${t}.${plan.tenantField} }).from(${t}).where(${T.and}(${T.eq}(${t}.${plan.userField}, userId), ${T.eq}(${t}.${plan.statusField}, ${JSON.stringify(plan.activeValue)})))).map((m) => m.tenant));`,
    "      for (const invite of invites) {",
    "        if (held.has(invite.tenant)) continue;",
    "        held.add(invite.tenant);",
    `        await db.update(${t}).set({ ${plan.userField}: userId, ${plan.statusField}: ${JSON.stringify(plan.activeValue)}, ${nameSet("name")} }).where(${T.and}(${T.eq}(${t}.id, invite.id), ${T.eq}(${t}.${plan.statusField}, ${JSON.stringify(b.invitedValue)})))${claimed};`,
    "      }",
    "    },",
    "  }",
  ].join("\n");
}

/** The partner read `bindPartnerLookup` is given: does the operating tenant hold
 *  a partner row naming `from`?  Under drizzle it reads through the
 *  aggregate's own read scope, whose tenant floor is the operating tenant. */
function renderPartnerLookup(plan: PartnerLinkPlan, usingMikro: boolean): string {
  const { aggregate: agg } = plan;
  if (usingMikro) {
    const row = ref(tsNamed(barrel("entities"), rowClassOf(agg.name)));
    return `async function partnerOf(from: string) {\n    return (await db.fork().findOne(${row}, { ${plan.tenantField}: ${ref(tsNamed(authModule("middleware"), "currentEventOrigin"))}()?.tenant ?? "", ${plan.field}: from })) !== null;\n  }`;
  }
  const t = `${T.schema}.${lowerFirst(plural(agg.name))}`;
  const scope = ref(tsNamed(barrel("read-scopes"), drizzleScopeFnName(agg)));
  return `async function partnerOf(from: string, handle?: unknown) {\n    return (await ((handle ?? db) as typeof db).select({ id: ${t}.id }).from(${t}).where(${T.and}(${T.eq}(${t}.${plan.field}, from), ${scope}())).limit(1)).length > 0;\n  }`;
}

export function renderHttpIndex(
  ctx: EnrichedBoundedContextIR,
  options: {
    /** Where the deployable keeps its system tables. */
    systemTables: SystemTables;
    /** The served OpenAPI document's `info.title`. */
    apiTitle: string;
    /** The deployable keeps state in several databases (`platform/databases.ts`):
     *  the test reset clears each one, and `createApp` registers the handle it
     *  wraps. */
    severalDatabases?: boolean;
    /** The model's tests move time (`advance`): the test-clock hook is
     *  registered beside the reset, under the same opt-in. */
    testClock?: { timerTables: readonly string[] };
    /** The model's tests settle or fail a send: those hooks, under the reset's
     *  opt-in.  \`outbox\` is false on a deployable with no durable delivery. */
    testDelivery?: { settle: boolean; faults: boolean; outbox: boolean };
    authRequired?: boolean;
    /** The browser signs in with a cookie (`auth { oidc }`), so a request that
     *  carries it is checked for its origin. */
    cookieSession?: boolean;
    /** The deployable's `tenant: path` source: the first path segment of a
     *  request that is a tenant id names the tenant and is stripped before routing. */
    tenantPath?: boolean;
    persistence?: string;
    /** The boot migrator ships with drizzle: `/ready` also compares the
     *  database's tables and columns with the ones the app was built with. */
    checkSchema?: boolean;
    /** Explicit `route <M> <p> -> <Ctx>.<Handler>` routers (A2) — mounted after
     *  the aggregate/workflow routers, before `/openapi.json`.  Empty /
     *  absent → byte-identical to the pre-A2 output. */
    explicitRouters?: readonly ExplicitRouterMount[];
    /** File upload/download wiring.  Present iff the deployable hosts
     *  a `File`-bearing aggregate AND binds an `objectStore` dataSource;
     *  `resource` is that binding's name, `sourceType` its storage type (the
     *  `resources/<sourceType>.ts` module exposing `<resource>$putBytes` /
     *  `<resource>$getBytes`).  Absent → no `/files` routes emitted
     *  (byte-identical output). */
    fileUpload?: { resource: string; sourceType: string };
    /** The deployable's outbox tier (`channelPlan(...).hasOutbox`): durable
     *  events are captured in `_outbox` exactly when the relay runs.
     *  Absent (a single-context emit) → captured when a hosted workflow
     *  subscribes and the context carries a durable channel. */
    outbox?: boolean;
    /** The deployable announces read-model completion notices
     *  (\`readModelNotices\`), so the stream is mounted for them too. */
    notices?: boolean;
    /** A typed in-system call to an `auth: required` callee forwards the
     *  caller's credential, so the request's credential is captured right
     *  after the auth middleware.  Absent → byte-identical output. */
    forwardCallerCredential?: boolean;
    /** Another deployable calls this one's api: a mutating request with an
     *  idempotency key answers once (`keepsIdempotencyStore`).  Absent →
     *  byte-identical output. */
    idempotencyKeys?: boolean;
    /** A request may leave a write that survives its rollback
     *  (`platform/settled-writes.ts`).  Absent → byte-identical output. */
    settledWrites?: boolean;
    /** The deployable caches by-id reads (`cache/by-id-cache.ts`): imported
     *  here, before any repository is written through, so every write evicts. */
    byIdCache?: boolean;
    /** The system's membership aggregate, when this deployable hosts its
     *  context: `currentUser.role` is read off the caller's active membership
     *  row (`membershipRoleMiddleware`).  Absent → byte-identical output. */
    membershipRole?: MembershipRolePlan;
    /** The database its rows are in, on a deployable with several. */
    membershipDatabase?: string;
    /** The partner rows a cross-tenant emit's check reads (`hostedPartnerLink`),
     *  bound to this deployable's db.  Absent → byte-identical output. */
    partnerLink?: PartnerLinkPlan;
    /** A tenant can be closed: the statement binding the middleware's closed-tenant
     *  read to this deployable's db.  Present → the default dispatcher drops a
     *  closed tenant's events.  Absent → byte-identical output. */
    bindClosedOrgs?: string;
    /** The project ships no migrator module.  Absent → byte-identical. */
    noMigrator?: boolean;
  },
): string {
  const authRequired = !!options.authRequired;
  const explicitRouters = options.explicitRouters ?? [];
  // File upload/download — global `POST /files` + `GET /files/:key`
  // over the deployable's bound objectStore adapter.  Absent → no import, no
  // routes (byte-identical).
  const fileUpload = options.fileUpload;
  const files = fileUpload && {
    upload: ref(tsNamed(NODE_MODULES.filesStore, "uploadFile")),
    download: ref(tsNamed(NODE_MODULES.filesStore, "downloadFile")),
  };
  // Persistence selection (D-REALIZATION-AXES) — the `db` handle createApp
  // threads is drizzle's `NodePgDatabase` by default, or a MikroORM
  // `EntityManager` when `persistence: mikroorm`.
  const usingMikro = options.persistence === "mikroorm";
  const checkSchema = !usingMikro && options.checkSchema === true;
  // Abstract bases (aggregate-inheritance.md) own only the shared TPH table —
  // no domain module, repository, or routes — so they're never mounted here.
  const aggregates = ctx.aggregates.filter((a) => !a.isAbstract);
  const aggregateImports = aggregates.flatMap((a) => [
    `import { ${lowerFirst(a.name)}Routes } from "${routesModule(a.name)}";`,
    `import { ${a.name}Repository } from "${repositoryModule(a.name)}";`,
  ]);
  // Polymorphic base reads (aggregate-inheritance.md) — the paged
  // `GET /api/<bases>` of each abstract base whose read is routed, on either
  // persistence adapter.
  const routedBases = ctx.aggregates.filter((a) => a.isAbstract && !!routedPolymorphicRead(a, ctx));
  const baseImports = routedBases.flatMap(baseRoutesImports);
  const baseRoutes = routedBases.map(baseRoutesMount);
  const aggregateRoutes = aggregates.map((a) => {
    // Aggregates with a provenanced public operation also receive `db` +
    // `events` so the route can run its save + provenance flush in one
    // transaction (matches the transactional router signature in
    // routes-builder).
    const needsTx =
      a.operations.some((o) => o.visibility === "public" && opHasProvSite(o)) ||
      existsReadAggregates(a).length > 0 ||
      isChangeAudited(a);
    const repoArg = `new ${a.name}Repository(db, events)`;
    const args = needsTx ? `${repoArg}, db, events` : repoArg;
    return `  app.route("${API_BASE_PATH}/${routeSegmentFor(a.name)}", ${lowerFirst(a.name)}Routes(${args}));`;
  });
  // Extern operations (extern (b)) re-home to aggregate-owned hooks
  // implemented by a scaffold-once subclass — a missing implementation is a
  // COMPILE error (unimplemented abstract), so there is no boot-time registry
  // verify anymore.
  // baseLogger is needed at boot for any info/debug line that fires BEFORE the
  // first request (auth enabled, etc.), and by the root framework-fault
  // handlers below (which fire for requests no sub-router claimed, so the
  // per-request child logger the sub-routers use was never bound).
  const baseLoggerImport = `import { baseLogger } from "${obsModule("log")}";`;
  const hasWorkflows = ctx.workflows.length > 0;
  // In-process event dispatch (channels.md): when this deployable has any
  // channel-routed subscription, the generated `http/workflows.ts` exports
  // `createInProcessDispatcher`, and `createApp` defaults `events` to it
  // (routing emitted events to reactors / event-creates) instead of the no-op.
  // The MikroORM adapter is included: the workflow correlation store is now
  // persistence-neutral (usingMikro branch → EntityManager), so the synchronous
  // in-process saga cascade runs on mikro exactly as on drizzle.
  // Workflow saga dispatch: driven by WORKFLOW subscriptions only (projection
  // subs carry a `projection` discriminant and are handled by the projectionTee
  // below).  Excluding them keeps a workflow-only project byte-identical and a
  // projection-only project from importing the never-emitted
  // `createInProcessDispatcher`.
  const wireDispatcher = ctx.eventSubscriptions.some((s) => !s.projection);
  // Projection folds (projection.md): a dispatcher decorator that upserts read
  // models, composed over the workflow dispatcher (or the Noop).
  // FOLDED projections drive the event-fold tee + `http/projections.ts` mount.
  // Query-time projections (read-path-architecture.md rev.13) have no folds —
  // they mount their own `/projections` router from `http/query-projections.ts`.
  // FOLDED projections emit on BOTH persistence adapters (the MikroORM
  // read-model store + fold routes ride `buildProjectionsFile(..., usingMikro)`),
  // so the fold tee + `/projections` mount are NOT drizzle-gated.
  const hasProjections = ctx.projections.some(isMaterializedProjection);
  // Persistence-neutral (the query-projection routes emit on both adapters),
  // so the `/projections` mount is NOT drizzle-gated.
  const hasQueryProjections = ctx.projections.some(isQueryTimeProjection);
  // Transactional-outbox tier (docs/channels.md): when any
  // channel asks for durability (`retention: log | work`), createApp's
  // default dispatcher wraps the in-process one — durable events are
  // recorded in _outbox and the relay (started by boot.ts) delivers
  // them; ephemeral events keep the inline at-most-once path.
  // Persistence-neutral since M-T6.23: the MikroORM adapter emits the
  // same two exports over the `LoomOutboxRow` EntitySchema, so a durable channel
  // is at-least-once on both adapters (it silently degraded to the at-most-once
  // in-process path here before).
  const wireOutbox = options.outbox ?? (wireDispatcher && hasDurableEvents(ctx));
  // Realtime SSE wire (channels.md Part I): any `delivery: broadcast`
  // channel makes its carried events UI-observable — createApp wraps its
  // default dispatcher with the realtime tee and mounts GET /realtime/events.
  // Persistence-neutral: `http/realtime.ts` emits on both adapters (it reads no
  // `db`), so the tee + the `/realtime` mount are NOT drizzle-gated.
  const wireRealtime = realtimeEventTypes(ctx).size > 0 || !!options.notices;
  const realtimeMount = wireRealtime
    ? `  app.route("${API_BASE_PATH}/realtime", ${T.realtimeRoutes}());`
    : null;
  // Compose the default dispatcher chain: outbox short-circuits durable
  // events to the table (the relay re-enters through the tee), the tee
  // copies every dispatched event onto the SSE wire, the in-process
  // dispatcher (or Noop) does the actual handler fan-out.
  // Request-path instance: reactor failures are isolated (H-28) — the command
  // that raised the event has already committed when its reactors run.
  // What a reactor raises passes through the same layers: folded, streamed and
  // captured, never handed to the bare dispatcher.
  const layered = (base: string): string => {
    const folded = hasProjections ? `${T.projectionTee}(db, ${base})` : base;
    const streamed = wireRealtime ? `${T.realtimeTee}(${folded})` : folded;
    return wireOutbox ? `${T.createOutboxDispatcher}(db, ${streamed})` : streamed;
  };
  const raise = layered("self") === "self" ? "" : `, raise: (self) => ${layered("self")}`;
  const inProcessExpr = wireDispatcher
    ? `${T.createInProcessDispatcher}(db, { isolateReactorFailures: true${raise} })`
    : T.NoopDomainEventDispatcher;
  // The projection tee wraps the in-process/Noop base so folds run on every
  // dispatched event before the (workflow) fan-out; realtime + outbox wrap that.
  const defaultEventsExpr = options.bindClosedOrgs
    ? `${T.dropClosedOrgs}(${layered(inProcessExpr)})`
    : layered(inProcessExpr);
  const workflowMount = hasWorkflows
    ? `  app.route("${API_BASE_PATH}/workflows", ${T.workflowsRoutes}(db, events));`
    : null;
  const projectionMount = hasProjections
    ? `  app.route("${API_BASE_PATH}/projections", ${T.projectionsRoutes}(db));`
    : null;
  // Query-time projection router — a second sub-app mounted at the same
  // `/projections` prefix (Hono merges routers by prefix); reads through the
  // aggregate repositories, so it takes `(db, events)` unlike the folded one.
  const queryProjectionMount = hasQueryProjections
    ? `  app.route("${API_BASE_PATH}/projections", ${T.queryProjectionsRoutes}(db, events));`
    : null;
  // Explicit-route routers (unfoldable-api-derivation.md, A2) — one per served
  // api with resolvable `route` bindings.  Byte-identical when none.
  const explicitRouterImports = explicitRouters.map((r) => tsImportSlot(r.module));
  const explicitRouterMounts = explicitRouters.map(
    (r) => `  app.route("${r.mountPath}", ${ref(tsNamed(r.module, r.fn))}(db, events));`,
  );
  // Auth wiring — when the deployable opts in via `auth: required`,
  // we import the middleware + verifier registry and mount the middleware
  // after CORS but before any business route.  Whether a verifier is
  // registered is asserted at boot (`bootApp`), not here: the app factory
  // stays constructible with no verifier, which is what reading the served
  // document needs.
  const authImport = [
    tsImportSlot(authModule("middleware")),
    tsImportSlot(authModule("verifier")),
    tsImportSlot(authModule("handshake")),
  ];
  const authMount = authRequired
    ? options.forwardCallerCredential
      ? `  app.use("*", ${T.authMiddleware});\n  app.use("*", ${ref(tsNamed(resourceModule("api-clients"), "forwardCallerCredential"))});`
      : `  app.use("*", ${T.authMiddleware});`
    : null;
  const membershipMount =
    authRequired && options.membershipRole
      ? `  app.use("*", ${T.membershipRoleMiddleware}(${renderMembershipRoleLookup(options.membershipRole, usingMikro, options.membershipDatabase)}));`
      : null;
  const partnerMount =
    authRequired && options.partnerLink
      ? `  ${ref(tsNamed(authModule("middleware"), "bindPartnerLookup"))}(${renderPartnerLookup(options.partnerLink, usingMikro)});`
      : null;
  // The dev-only reset re-applies seed data after truncating (it takes the
  // `_seed` marker with it), so it needs `runSeeds` when — and only
  // when — this deployable has any.  Read off the SAME `ctx.seeds` gate the
  // seed emitter uses, so the import can never name a module that was not
  // emitted.
  const hasSeeds = ctx.seeds.length > 0;
  const testResetRoute = renderTestResetRoute(
    usingMikro,
    hasSeeds,
    options.systemTables,
    !!options.severalDatabases,
    !!options.noMigrator,
    options.testClock,
    options.testDelivery,
  );
  // Auth session routes mount under the API base (`/api/auth`): `/api/auth/me`
  // (the frontend guard's session probe) always, plus the OIDC login redirect
  // + callback (which the middleware bypasses) when an `auth { oidc }` block is
  // present.  Same origin as the domain routes — the frontend already targets
  // `${API_BASE_URL}/auth/...`.
  const authRoutesMount = authRequired
    ? `  app.route("${AUTH_BASE_PATH}", ${T.authRoutes}());`
    : null;
  // File routes: multipart upload mints a uuid key, stores the raw
  // bytes via the objectStore adapter, and returns the FileRef the wire
  // schemas expect; download streams the object back with its stored
  // contentType.  A deleted File-bearing row leaves its object (no lifecycle
  // coupling — owner decision).
  const fileRoutes = fileUpload
    ? [
        `  // File upload — multipart POST, stores raw bytes in the '${fileUpload.resource}' object store,`,
        `  // returns a FileRef { url, key, contentType, size } to persist on a File field.`,
        `  app.post("/files", async (c) => {`,
        `    const body = await c.req.parseBody();`,
        `    const file = body["file"];`,
        `    if (!(file instanceof File)) {`,
        // A missing part is the same malformed-request 400 every unreadable body
        // earns: the root \`onError\` renders an \`HTTPException\` as problem+json.
        `      throw new ${T.HTTPException}(${wireStatus("malformed-body")}, { message: ${JSON.stringify(MISSING_FILE_PART_DETAIL)} });`,
        `    }`,
        `    const bytes = new Uint8Array(await file.arrayBuffer());`,
        `    const contentType = file.type || "application/octet-stream";`,
        `    return c.json(await ${files!.upload}(bytes, contentType), 201);`,
        `  });`,
        `  // File download — only to a caller entitled to the row that holds it.`,
        `  app.get("/files/:key", async (c) => {`,
        `    const key = c.req.param("key");`,
        `    const obj = await ${files!.download}(db, events, key);`,
        // M-T6.39 — an absent object raises the app's ONE 404 producer instead of
        // hand-building a body.  This route is mounted on the ROOT app, which
        // carries the domain ladder below, so the throw is rendered as
        // the same RFC 7807 envelope every other absent read answers with —
        // including the `httpStatus NotFound -> <Code>` override, which a
        // hand-built body would not honour.
        `    if (!obj) ${tsNotFoundThrow("File", "key")}`,
        `    // Copy into a standalone ArrayBuffer — Hono's c.body() rejects a`,
        `    // Uint8Array whose backing buffer is only ArrayBufferLike.`,
        `    const ab = obj.body.buffer.slice(`,
        `      obj.body.byteOffset,`,
        `      obj.body.byteOffset + obj.body.byteLength,`,
        `    ) as ArrayBuffer;`,
        `    return c.body(ab, 200, { "content-type": obj.contentType });`,
        `  });`,
      ].join("\n")
    : null;
  // ── the root DOMAIN ladder ──────────────────────────────────
  // The FLOOR every mounted sub-app inherits when it declares no `onError` of
  // its own.  Same rungs, same statuses and same fault counters as the
  // per-aggregate router's ladder (`routes-builder.ts`), resolved through the
  // api's `httpStatus` override map so an override retargets the floor too;
  // with no override the statuses collapse to 403 / 409 / 422 / 404 / 500.
  //
  // The `23505` and `ConcurrencyError` rungs are presence-gated exactly as they
  // are per-router — on a declared `unique (…)` key and on `versioned` /
  // event-sourced respectively — because only such a project can raise them
  // (and `ConcurrencyError` is not even emitted into `domain/errors.ts`
  // otherwise).
  const rootForbiddenStatus = wireStatus("forbidden", ctx.structuralErrorStatuses);
  const rootDisallowedStatus = wireStatus("state-gate", ctx.structuralErrorStatuses);
  const rootDomainStatus = wireStatus("domain-floor", ctx.structuralErrorStatuses);
  const rootUniquenessStatus = wireStatus("unique-conflict", ctx.structuralErrorStatuses);
  const rootConcurrencyStatus = wireStatus("version-conflict", ctx.structuralErrorStatuses);
  // The domain NOT-FOUND rung, resolved like every other one (M-T5.20 final
  // slice).  Distinct from the FRAMEWORK 404 below it (`no route for …`), which
  // is about the URL space and stays literal on all five backends.
  const rootNotFoundStatus = wireStatus("not-found", ctx.structuralErrorStatuses);
  const rootNeedsConcurrency = aggregatesNeedConcurrency(ctx.aggregates);
  const rootHasUniqueKeys = aggregatesHaveUniqueKeys(ctx.aggregates);
  const rootProblemStatuses = new Set<number>([
    rootForbiddenStatus,
    rootNotFoundStatus,
    rootDomainStatus,
    wireStatus("internal"),
    rootDisallowedStatus,
  ]);
  if (rootHasUniqueKeys) rootProblemStatuses.add(rootUniquenessStatus);
  if (rootNeedsConcurrency) rootProblemStatuses.add(rootConcurrencyStatus);
  const rootProblemUnion = [...rootProblemStatuses].sort((a, b) => a - b).join(" | ");
  const rootLadderErrorClasses = [
    "AggregateNotFoundError",
    ...(rootNeedsConcurrency ? ["ConcurrencyError"] : []),
    ...(aggregatesHaveSavePreconditions(ctx.aggregates) ? ["SavePreconditionError"] : []),
    "DisallowedError",
    "DomainError",
    "ExternHandlerError",
    "ForbiddenError",
  ];
  const rootDomainLadder = [
    // The request middleware mounts on THIS app (`app.use("*", …)`), so a fault
    // from a mounted sub-app has a request id to correlate on — same read, same
    // cast bridge as the sub-routers use.
    `    const traceId = c.get("requestId") ?? "";`,
    `    const problem = (status: ${rootProblemUnion}, title: string, detail: string, code: string, params?: Record<string, unknown>) => c.body(JSON.stringify({ type: "about:blank", title, status, detail, instance: c.req.path, code, ...problemParams(code, c.req.path, params) }), status, { "content-type": "application/problem+json", "x-request-id": traceId });`,
    `    if (err instanceof ${T.ForbiddenError}) {`,
    `      ${renderHonoBaseLogCall("forbidden", `message: err.message, status: ${rootForbiddenStatus}`)}`,
    '      recordDomainFault("forbidden");',
    // `err.detail` (ruling D4): the constant `Forbidden`, never the gate source.
    `      return problem(${rootForbiddenStatus}, ${JSON.stringify(wireTitle("forbidden", ctx.structuralErrorStatuses))}, err.detail, ${JSON.stringify(wireCode("forbidden"))});`,
    "    }",
    `    if (err instanceof ${T.DisallowedError}) {`,
    `      ${renderHonoBaseLogCall("disallowed", `message: err.message, status: ${rootDisallowedStatus}`)}`,
    '      recordDomainFault("disallowed");',
    `      return problem(${rootDisallowedStatus}, ${JSON.stringify(wireTitle("state-gate"))}, err.message, ${JSON.stringify(wireCode("state-gate"))});`,
    "    }",
    `    if (err instanceof ${T.DomainError}) {`,
    `      ${renderHonoBaseLogCall("domainError", `message: err.message, status: ${rootDomainStatus}`)}`,
    '      recordDomainFault("domain_error");',
    `      return problem(${rootDomainStatus}, ${JSON.stringify(wireTitle("domain-floor", ctx.structuralErrorStatuses))}, err.message, err.problemCode);`,
    "    }",
    `    if (err instanceof ${T.AggregateNotFoundError}) {`,
    `      ${renderHonoBaseLogCall("notFound", `status: ${rootNotFoundStatus}`)}`,
    '      recordDomainFault("not_found");',
    `      return problem(${rootNotFoundStatus}, ${JSON.stringify(wireTitle("not-found", ctx.structuralErrorStatuses))}, err.message, ${JSON.stringify(wireCode("not-found"))});`,
    "    }",
    ...(rootHasUniqueKeys
      ? [
          // PG unique_violation, read through drizzle's wrapper exactly as the
          // aggregate router reads it (SQLSTATE on `err` OR on `err.cause`).
          `    if (err && typeof err === "object" && (((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) === "23505")) {`,
          `      ${renderHonoBaseLogCall("disallowed", `message: (err as { constraint?: string }).constraint ?? (err as { cause?: { constraint?: string } }).cause?.constraint ?? "unique_violation", status: ${rootUniquenessStatus}`)}`,
          '      recordDomainFault("disallowed");',
          `      return problem(${rootUniquenessStatus}, ${JSON.stringify(wireTitle("unique-conflict"))}, ${JSON.stringify(wireFixedDetail("unique-conflict"))}, ${JSON.stringify(wireCode("unique-conflict"))});`,
          "    }",
        ]
      : []),
    ...(rootNeedsConcurrency
      ? [
          `    if (err instanceof ${T.ConcurrencyError}) {`,
          `      ${renderHonoBaseLogCall("conflict", `message: err.message, status: ${rootConcurrencyStatus}`)}`,
          '      recordDomainFault("conflict");',
          `      return problem(${rootConcurrencyStatus}, ${JSON.stringify(wireTitle("version-conflict"))}, err.message, ${JSON.stringify(wireCode("version-conflict"))});`,
          "    }",
        ]
      : []),
    ...savePreconditionArmLines([ctx]),
    `    if (err instanceof ${T.ExternHandlerError}) {`,
    `      ${renderHonoBaseLogCall("externHandlerThrew", "aggregate: err.aggName, op: err.opName, error: err.message")}`,
    // RS-28 — sanitized: the operator gets op + aggregate + the inner message on
    // the log line; the wire gets the same "internal" every other 500 sends.
    `      return problem(${wireStatus("internal")}, ${JSON.stringify(wireTitle("internal"))}, ${JSON.stringify(wireFixedDetail("internal"))}, ${JSON.stringify(wireCode("internal"))}, { requestId: traceId });`,
    "    }",
  ];
  return (
    lines(
      "// Auto-generated.",
      'import { OpenAPIHono } from "@hono/zod-openapi";',
      'import type { Context } from "hono";',
      'import { cors } from "hono/cors";',
      'import { HTTPException } from "hono/http-exception";',
      'import { secureHeaders } from "hono/secure-headers";',
      'import { TrieRouter } from "hono/router/trie-router";',
      'import type { ContentfulStatusCode } from "hono/utils/http-status";',
      `import { emptyBodyAsEmptyObject, frameworkProblemBody, problemParams } from "${NODE_MODULES.problemDetails}";`,
      tsImportSlot("drizzle-orm"),
      `import { requestIdMiddleware } from "${obsModule("request-id")}";`,
      // `recordDomainFault` joins `registry` here for the root DOMAIN ladder
      //: a fault answered by the floor must count exactly as the same
      // fault answered by a sub-router, or the fault counters under-report by
      // whichever router forgot its ladder.
      `import { recordDomainFault, registry } from "${obsModule("metrics")}";`,
      `import { ${rootLadderErrorClasses.join(", ")} } from "${NODE_MODULES.errors}";`,
      baseLoggerImport,
      ...authImport,
      ...aggregateImports,
      ...baseImports,
      tsImportSlot(NODE_MODULES.workflows),
      tsImportSlot(NODE_MODULES.realtime),
      tsImportSlot(NODE_MODULES.projections),
      tsImportSlot(NODE_MODULES.queryProjections),
      ...explicitRouterImports,
      ...(fileUpload ? [tsImportSlot(NODE_MODULES.filesStore)] : []),
      tsImportSlot("@mikro-orm/postgresql"),
      tsImportSlot("drizzle-orm/node-postgres"),
      tsImportSlot(barrel("schema")),
      tsImportSlot(NODE_MODULES.seed),
      'import { timingSafeEqual } from "node:crypto";',
      'import { promises as fs } from "node:fs";',
      tsImportSlot(barrel("events"), {
        inlineType: true,
      }),
      // (NoopDomainEventDispatcher stays imported on the no-dispatch path —
      // the realtime tee wraps it there.)
      "",
      "// The verbs a method-mismatch probe asks about (see `allowedFor` below).",
      "// Deliberately not hono's exported METHODS: that list carries `options`,",
      "// which the CORS middleware answers for every path, so probing it would",
      "// report an `Allow` on routes that serve nothing.",
      'const PROBE_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;',
      "",
      "export function createApp(",
      usingMikro ? `  db: ${T.EntityManager},` : `  db: ${TT.NodePgDatabase}<typeof ${TT.schema}>,`,
      // When dispatch is wired, the default builds the in-process dispatcher
      // from `db` (a later default param may reference an earlier one); a caller
      // can still pass an explicit dispatcher (e.g. a broker publisher).
      `  events: ${TT.DomainEventDispatcher} = ${defaultEventsExpr},`,
      `): ${T.OpenAPIHono} {`,
      ...(options.idempotencyKeys
        ? [
            // The routes follow the request's transaction through both; the key
            // middleware takes the connection itself.
            `  const request = ${ref(tsNamed(NODE_MODULES.requestTransaction, "requestTransaction"))}();`,
            "  const connection = db;",
            // A wrapped handle is a new object, so it is registered as the
            // primary database's, or other contexts would run on it.
            options.severalDatabases
              ? `  db = ${T.ownedBy}(${T.DATABASES}[0].name, request.db(db));`
              : "  db = request.db(db);",
            "  events = request.events(events);",
          ]
        : []),
      ...(options.byIdCache
        ? [`  ${ref(tsNamed(NODE_MODULES.byIdCache, "installByIdCacheEviction"))}();`]
        : []),
      `  const app = new ${T.OpenAPIHono}();`,
      "  // Per-request correlation id + structured request_start /",
      "  // request_end JSON log lines.  Mounted FIRST so every",
      "  // downstream handler + onError sees the id; honours an",
      "  // inbound X-Request-Id header so callers can thread their",
      "  // own id through.",
      '  app.use("*", requestIdMiddleware);',
      ...(options.settledWrites
        ? [
            "  // Ahead of everything that opens a transaction: writes that survive a",
            "  // rollback run here, once the request's own have settled.",
            `  app.use("*", ${ref(tsNamed(NODE_MODULES.settledWrites, "settledWrites"))}(db));`,
          ]
        : []),
      ...renderHonoSecureHeaders(),
      "  // CORS: the compose stack sets CORS_ORIGIN to the frontend origin(s) —",
      "  // a comma-separated allowlist.  When set, only those origins are",
      "  // allowed (with credentials, so the session cookie flows cross-origin).",
      "  // When unset, the fallback is permissive '*' ONLY for an auth-less",
      "  // system; an auth-bearing system denies cross-origin by default (a",
      "  // session cookie reflected against '*' is unsafe).  Pin host/app.ts",
      "  // in .loomignore to override.",
      '  const corsAllowlist = (process.env.CORS_ORIGIN ?? "")',
      '    .split(",")',
      "    .map((s) => s.trim())",
      "    .filter(Boolean);",
      `  const corsAllowAnyFallback = ${!authRequired};`,
      "  app.use(",
      '    "*",',
      "    cors({",
      "      origin: (origin) =>",
      "        corsAllowlist.length > 0",
      "          ? corsAllowlist.includes(origin)",
      "            ? origin",
      "            : null",
      "          : corsAllowAnyFallback",
      '            ? origin || "*"',
      "            : null,",
      "      credentials: true,",
      "    }),",
      "  );",
      ...(authRequired && options.cookieSession
        ? [
            "  // A page of another origin may not use the caller's session cookie.",
            `  app.use("*", ${T.cookieOriginGuard}());`,
          ]
        : []),
      "  // An empty request body reads as `{}` on every route — so a",
      "  // parameterless command answers a body-less POST the way it answers `{}`.",
      '  app.use("*", emptyBodyAsEmptyObject);',
      authMount,
      membershipMount,
      partnerMount,
      options.bindClosedOrgs ?? null,
      options.idempotencyKeys
        ? `  app.use("*", ${ref(tsNamed(NODE_MODULES.idempotency, "idempotencyKeys"))}(connection, request));`
        : null,
      authRoutesMount,
      "  // Liveness probe — cheap, no I/O.  K8s livenessProbe / docker-compose",
      '  // healthcheck use this to decide "is the process alive?".  A DB blip',
      "  // must NOT mark the pod not-alive (that restarts the container);",
      "  // DB-touching checks live on /ready instead.  Emits health_ok",
      "  // (debug) so probe traffic shows up under LOG_LEVEL=debug — useful",
      "  // when diagnosing why a load balancer considers the pod down.",
      '  app.get("/health", (c) => {',
      `    ${renderHonoLogCall("healthOk", `checks: ["liveness"]`)}`,
      '    return c.json({ status: "ok" });',
      "  });",
      "  // Readiness probe — pings the DB.  K8s readinessProbe uses this to",
      '  // decide "should I send traffic to this pod?".  On failure, emits',
      "  // db_error (error) + health_degraded (debug) so an operator can",
      "  // pin the cause without exec'ing into the pod; the 503 envelope",
      "  // still carries the message for the probe log.",
      ...(checkSchema
        ? [
            "  // Also answers 503 while the database lacks what the app reads or writes:",
            "  // an applied migration is never re-run, so an unrecorded model change would",
            "  // otherwise serve errors behind a green probe.  Checked until it first passes.",
            "  let schemaMatches = false;",
          ]
        : []),
      '  app.get("/ready", async (c) => {',
      "    try {",
      usingMikro
        ? '      await db.getConnection().execute("select 1");'
        : `      await db.execute(${T.sql}\`select 1\`);`,
      ...(checkSchema
        ? [
            "      if (!schemaMatches) {",
            options.severalDatabases
              ? `        const dbs = ${T.DATABASES}.map(({ name }) => ${T.databaseHandle}(name));`
              : "        const dbs = [db];",
            `        const gaps = await ${T.schemaGaps}(dbs, ${T.schema});`,
            "        if (gaps.length > 0) {",
            `          ${renderHonoLogCall("dbError", 'error: `database does not match the model: ${gaps.join("; ")}. Record the change with \\`ddd migrate add\\` and redeploy.`')}`,
            '          return c.json({ status: "not_ready", error: "database does not match the model; see the server log" }, 503);',
            "        }",
            "        schemaMatches = true;",
            "      }",
          ]
        : []),
      `      ${renderHonoLogCall("healthOk", `checks: ["readiness", "db"]`)}`,
      '      return c.json({ status: "ready" });',
      "    } catch (err) {",
      "      const message = err instanceof Error ? err.message : String(err);",
      `      ${renderHonoLogCall("dbError", "error: message")}`,
      `      ${renderHonoLogCall("healthDegraded", `checks: ["db"]`)}`,
      '      return c.json({ status: "not_ready", error: message }, 503);',
      "    }",
      "  });",
      // The operations surfaces answer only the scrape token: a Prometheus
      // scrape or an operator, never an anonymous caller.  Middleware rather
      // than a check per handler, so the spec route `app.doc31` registers takes
      // it too.  Matched exactly; an unset token refuses every request.
      `  const scrapeToken = process.env.${RUNTIME_ENV.scrapeToken} ?? "";`,
      "  const scrapeGate = async (c: Context, next: () => Promise<void>) => {",
      '    const given = Buffer.from(c.req.header("authorization") ?? "");',
      "    const expected = Buffer.from(`Bearer ${scrapeToken}`);",
      '    if (scrapeToken === "" || given.length !== expected.length || !timingSafeEqual(given, expected)) {',
      `      return frameworkProblem(c, ${wireStatus("unauthenticated")}, ${tsSentence("unauthenticated", "${c.req.method} ${c.req.path}")}, {`,
      '        "www-authenticate": \'Bearer realm="scrape"\',',
      "      });",
      "    }",
      "    await next();",
      "  };",
      ...SCRAPE_PATHS.map((p) => `  app.use(${JSON.stringify(p)}, scrapeGate);`),
      "  // Prometheus scrape target — the text exposition of the registry in",
      `  // ${obsFile("metrics")} (default process/runtime metrics + the HTTP`,
      "  // counter/histogram recorded by the request-id middleware).  Sits",
      "  // behind the scrape token; a Prometheus server or the OTel collector",
      "  // scrapes it on the deployable's port.",
      '  app.get("/metrics", async (c) => {',
      "    const body = await registry.metrics();",
      '    return c.text(body, 200, { "Content-Type": registry.contentType });',
      "  });",
      // What is running, behind the scrape token: `build` is the hash of the
      // generated project the image was built from (the Dockerfile writes it
      // next to the bundle; outside an image there is none), `schema` the last
      // migration this database applied (its migration ledger, named through
      // the shipped journal), `toolchain` the version that generated it.
      `  app.get(${JSON.stringify(INFO_PATH)}, async (c) => {`,
      `    const build = await fs.readFile(new URL("./${BUILD_HASH_FILE}", import.meta.url), "utf8").then(`,
      "      (text) => text.trim() || null,",
      "      () => null,",
      "    );",
      // `schema` is the last migration each chain applied, by kind: the
      // deployable's own chain and each context's, as the chain manifest lists
      // them (`chainFolder`); each chain's ledger sits in its history schema.
      // `null` for a chain that applied none, or when there is no database.
      "    const lastApplied = async (historySchema: string, folder: string): Promise<string | null> => {",
      "      try {",
      `        const ledger = '"' + historySchema.replace(/"/g, '""') + '".${options.systemTables.name.migrations}';`,
      '        const chainKey = "\'" + folder.replace(/\'/g, "\'\'") + "\'";',
      ...(usingMikro
        ? [
            "        const found = (await db.getConnection().execute(",
            "          'select created_at::text as at from ' + ledger + ' where chain = ' + chainKey + ' order by created_at desc limit 1',",
            "        )) as Array<{ at?: string }>;",
            "        const at = found[0]?.at;",
          ]
        : [
            "        const found = await db.execute(",
            `          ${T.sql}.raw('select created_at::text as at from ' + ledger + ' where chain = ' + chainKey + ' order by created_at desc limit 1'),`,
            "        );",
            "        const at = (found.rows[0] as { at?: string } | undefined)?.at;",
          ]),
      "        if (at === undefined) return null;",
      "        const journal = JSON.parse(",
      `          await fs.readFile(${JSON.stringify(MIGRATIONS_DIR + "/")} + folder + "/meta/_journal.json", "utf8"),`,
      "        ) as { entries: Array<{ when: number; tag: string }> };",
      "        return journal.entries.find((e) => String(e.when) === at)?.tag ?? null;",
      "      } catch {",
      "        return null;",
      "      }",
      "    };",
      "    const schema: { deployable: string | null; contexts: Record<string, string | null> } = {",
      "      deployable: null,",
      "      contexts: {},",
      "    };",
      `    const manifest = await fs.readFile(${JSON.stringify(`${MIGRATIONS_DIR}/${CHAIN_MANIFEST}`)}, "utf8").then(`,
      "      (text) => JSON.parse(text) as { chains: Array<{ folder: string; schema: string }> },",
      "      () => ({ chains: [] }),",
      "    );",
      "    for (const chain of manifest.chains) {",
      "      const tag = await lastApplied(chain.schema, chain.folder);",
      '      const [kind, name] = chain.folder.split("/");',
      '      if (kind === "contexts" && name) schema.contexts[name] = tag;',
      "      else schema.deployable = tag;",
      "    }",
      `    return c.json({ build, schema, toolchain: ${JSON.stringify(TOOLCHAIN_VERSION)} });`,
      "  });",
      ...testResetRoute,
      ...staticSubpathGuard(contextStaticSubpathRoutes([ctx])),
      // Explicit routes mount AHEAD of the aggregate routers: Hono answers with
      // the first registered match, so `GET /api/orders/{id}` would otherwise
      // take `GET /api/orders/order_by_code` (`id = "order_by_code"`, a 422)
      // before the routed handler declared for that exact path.  The routers
      // of every other backend rank the literal segment first on their own.
      ...explicitRouterMounts,
      ...aggregateRoutes,
      ...baseRoutes,
      workflowMount,
      realtimeMount,
      projectionMount,
      queryProjectionMount,
      fileRoutes,
      // ── framework-originated faults ──────────────────────────────────
      // Every sub-router carries its own `app.onError` mapping DOMAIN errors
      // to RFC 7807.  A request that never reaches one — an unmatched path, a
      // body the router itself refused — bypassed all of them and fell
      // through to Hono's defaults: `text/plain` "404 Not Found" and a bare
      // 500.  That is a SECOND error contract on a wire that already
      // committed to `application/problem+json`, and a client cannot parse
      // both.  These two root handlers close it.  Registered on the parent
      // app; a sub-app that declares its OWN `onError` still wins for its
      // requests (hono's `route()` wraps each of that sub-app's handlers in it),
      // so these answer (a) requests no sub-router claimed and (b) faults raised
      // inside a sub-app that declared NO handler.
      //
      // (b) is why the root ladder below is not framework-only.  Not
      // every mounted router declares a ladder: `http/projections.ts` is built
      // on a bare `new OpenAPIHono()` and `http/realtime.ts` likewise, so a
      // DOMAIN fault raised there — the folded-projection show's own
      // `AggregateNotFoundError`, most of all — inherited only the framework
      // arms and answered **500 `"internal"`** where every other backend
      // answered 404.  The floor therefore carries the same domain ladder the
      // sub-routers do, and a per-router handler is a refinement rather than the
      // only line of defence.
      "  const frameworkProblem = (",
      "    c: Context,",
      "    status: ContentfulStatusCode,",
      "    detail: string,",
      "    extraHeaders: Record<string, string> = {},",
      "  ) => {",
      `    ${renderHonoBaseLogCall("clientError", "error: detail, status")}`,
      "    return c.body(frameworkProblemBody(status, detail, c.req.path), status, {",
      '      "content-type": "application/problem+json",',
      "      ...extraHeaders,",
      "    });",
      "  };",
      // `app.notFound` fires for BOTH a path that does not exist and a path
      // that exists under a different verb — hono keys its router on
      // (method, path), so the miss carries no reason and everything came back
      // 404.  RFC 9110 §15.5.6 reserves 405 for the second, and the difference
      // matters to the caller: one means "fix the URL", the other "fix the
      // verb", and only the second can carry an `Allow` header they can act on.
      //
      // A second router answers it.  Built from `app.routes`, which by this
      // point carries every mounted sub-router's routes at their FULL paths, so
      // one probe covers the whole surface.
      //
      // Two details are load-bearing:
      //   * `ALL` entries are skipped.  That is the method `app.use("*", …)`
      //     registers middleware under, and it matches every path — counting it
      //     would report every unknown URL as a method mismatch.
      //   * built LAZILY, on the first miss.  `app.doc()` below registers the
      //     spec route AFTER these handlers, so a probe built eagerly here
      //     would answer 404 for a `POST /openapi.json`.
      "  let methodProbe: TrieRouter<string> | null = null;",
      "  const allowedFor = (path: string): string[] => {",
      "    if (!methodProbe) {",
      "      methodProbe = new TrieRouter<string>();",
      "      for (const r of app.routes) {",
      '        if (r.method !== "ALL") methodProbe.add(r.method, r.path, r.method);',
      "      }",
      "    }",
      "    const probe = methodProbe;",
      "    return PROBE_METHODS.filter((m) => probe.match(m, path)[0].length > 0);",
      "  };",
      "  app.notFound((c) => {",
      "    const allow = allowedFor(c.req.path).filter((m) => m !== c.req.method);",
      "    if (allow.length > 0) {",
      "      return frameworkProblem(",
      "        c,",
      `        ${wireStatus("method-not-allowed")},`,
      "        `method ${c.req.method} is not supported for ${c.req.path}`,",
      '        { allow: allow.join(", ") },',
      "      );",
      "    }",
      `    return frameworkProblem(c, ${wireStatus("no-route")}, ${tsSentence("no-route", "${c.req.method} ${c.req.path}")});`,
      "  });",
      "  app.onError((err, c) => {",
      ...rootDomainLadder,
      // HTTPException is what Hono itself throws for the faults it detects
      // (unreadable body, an aborted request); anything else reaching here is
      // a genuine server fault and must not put its message on the wire.
      // LAST among the typed arms, exactly as in the per-router ladders, so no
      // domain class it might subclass loses its own mapping.
      `    if (err instanceof ${T.HTTPException}) {`,
      "      return frameworkProblem(c, err.status as ContentfulStatusCode, err.message);",
      "    }",
      "    const message = err instanceof Error ? err.message : String(err);",
      `    ${renderHonoBaseLogCall("internalError", `error: message, status: ${wireStatus("internal")}`)}`,
      `    return frameworkProblem(c, ${wireStatus("internal")}, ${JSON.stringify(wireFixedDetail("internal"))});`,
      "  });",
      "  // OpenAPI 3.1 spec assembled from every sub-router's createRoute()",
      "  // calls.  Diffed against the .NET-emitted /openapi.json by",
      "  // the cross-platform contract check.",
      ...(authRequired
        ? [
            // The middleware authenticates every operation the document
            // lists, so the served document states it (auth/openapi-security.ts).
            '  app.get("/openapi.json", (c) =>',
            `    c.json(${T.withOpenApiSecurity}(app.getOpenAPI31Document({`,
            '      openapi: "3.1.0",',
            `      info: { title: ${JSON.stringify(options.apiTitle)}, version: "1.0.0" },`,
            "    }))),",
            "  );",
          ]
        : [
            '  app.doc31("/openapi.json", {',
            '    openapi: "3.1.0",',
            `    info: { title: ${JSON.stringify(options.apiTitle)}, version: "1.0.0" },`,
            "  });",
          ]),
      ...(options.tenantPath ? renderTenantPathRewrite() : []),
      "  return app;",
      "}",
    ) + "\n"
  );
}

/** `tenant: path` — a tenant id leading the path names the tenant: it is stripped
 *  before routing and carried to the auth middleware in an internal header
 *  (never trusted from the client).  A path with no leading tenant id is a tenant-less
 *  route and routes unchanged. */
function renderTenantPathRewrite(): string[] {
  return [
    "  // `tenant: path`: `/<org id>/…` names the tenant; the rest is the route.",
    "  const routeFetch = app.fetch;",
    "  app.fetch = ((req: Request, ...rest: unknown[]) => {",
    "    const url = new URL(req.url);",
    "    const headers = new Headers(req.headers);",
    '    headers.delete("x-tenant-from-path");',
    "    const m = /^\\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\\/.*)?$/i.exec(url.pathname);",
    "    if (m) {",
    '      headers.set("x-tenant-from-path", m[1]);',
    '      url.pathname = m[2] ?? "/";',
    "    }",
    "    return (routeFetch as (r: Request, ...a: unknown[]) => unknown)(new Request(url, new Request(req, { headers })), ...rest);",
    "  }) as typeof app.fetch;",
  ];
}

/** The baseline security-header mount inside `createApp`: hono's
 *  `secureHeaders` narrowed to exactly the shared baseline set
 *  (`src/util/security-headers.ts`).  Its other defaults stay off on purpose —
 *  `Cross-Origin-Resource-Policy: same-origin` would stop a separate-origin
 *  frontend from rendering an uploaded file in an `<img>`, and the rest are
 *  headers no other backend sends. */
function renderHonoSecureHeaders(): string[] {
  const baseline = new Map(BASELINE_SECURITY_HEADERS);
  const value = (name: string): string => baseline.get(name) ?? "";
  // hono renders `permissionsPolicy` from an object; `feature=()` ⇔ `feature: []`.
  const permissions = value("Permissions-Policy")
    .split(",")
    .map((d) => d.trim().replace(/=\(\)$/, ""))
    .map((f) => `${JSON.stringify(f)}: []`)
    .join(", ");
  return [
    "  // Baseline security headers on every response (errors included).",
    `  // Strict-Transport-Security only while ${SECURE_TRANSPORT_ENV} is on (the`,
    "  // default); the local compose stack serves plain http and turns it off.",
    `  const secureTransport = ![${SECURE_TRANSPORT_OFF_VALUES.map((v) => JSON.stringify(v)).join(", ")}].includes(`,
    `    (process.env.${SECURE_TRANSPORT_ENV} ?? "").trim().toLowerCase(),`,
    "  );",
    "  app.use(",
    '    "*",',
    "    secureHeaders({",
    `      xContentTypeOptions: ${JSON.stringify(value("X-Content-Type-Options"))},`,
    `      xFrameOptions: ${JSON.stringify(value("X-Frame-Options"))},`,
    `      referrerPolicy: ${JSON.stringify(value("Referrer-Policy"))},`,
    `      permissionsPolicy: { ${permissions} },`,
    `      strictTransportSecurity: secureTransport ? ${JSON.stringify(HSTS_HEADER[1])} : false,`,
    "      crossOriginResourcePolicy: false,",
    "      crossOriginOpenerPolicy: false,",
    "      originAgentCluster: false,",
    "      xDnsPrefetchControl: false,",
    "      xDownloadOptions: false,",
    "      xPermittedCrossDomainPolicies: false,",
    "      xXssProtection: false,",
    "    }),",
    "  );",
  ];
}

/** The app-level guard that turns a wrong verb on a static sub-path of an
 *  aggregate collection (`/api/customers/by_email`) into the honest 405 +
 *  `Allow` instead of the sibling `/{id}` route's validator answering 422.
 *
 *  One middleware on the root app, keyed by absolute path, ahead of every
 *  router: the `/{id}` route that would capture the path may sit on an api
 *  router or an aggregate router, and the `@hono/zod-openapi` param validator
 *  runs inside the matched route, so the check has to run before routing.  It
 *  reads the shared table (`contextStaticSubpathRoutes`) python, .NET and Java
 *  guard from.  `app.use` registers under method ALL, which the root router's
 *  method probe skips, so `app.notFound` keeps its answers for every other
 *  path. */
function staticSubpathGuard(statics: Record<string, string[]>): string[] {
  if (Object.keys(statics).length === 0) return [];
  const entries = Object.entries(statics)
    .map(([path, methods]) => `${JSON.stringify(path)}: ${JSON.stringify(methods)}`)
    .join(", ");
  return [
    `  const staticSubpathMethods: Record<string, string[]> = { ${entries} };`,
    `  app.use("${API_BASE_PATH}/*", async (c, next) => {`,
    "    // `Object.hasOwn`, never a bare index: the path is caller-supplied, and a",
    "    // plain lookup reaches Object.prototype.",
    "    const allow = Object.hasOwn(staticSubpathMethods, c.req.path)",
    "      ? staticSubpathMethods[c.req.path]",
    "      : undefined;",
    "    if (allow && !allow.includes(c.req.method)) {",
    "      return c.body(",
    `        frameworkProblemBody(${wireStatus("method-not-allowed")}, \`method \${c.req.method} is not supported for \${c.req.path}\`, c.req.path),`,
    `        ${wireStatus("method-not-allowed")},`,
    '        { "content-type": "application/problem+json", allow: allow.join(", ") },',
    "      );",
    "    }",
    "    await next();",
    "  });",
  ];
}
