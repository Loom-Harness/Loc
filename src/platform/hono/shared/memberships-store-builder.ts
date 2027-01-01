// `platform/memberships.store.ts`: who belongs to which tenant.
//
//   openMemberships(db, systemScope("…")).isActive(user, tenant)   // the tenant gate
//   openMemberships(db, systemScope("…")).bind(…)               // claim invites
//   activeRole(db, caller, user, tenant)                           // `currentUser.role`
//
// The first two cross tenants: the gate asks about a tenant the caller has not
// entered, and an invite binds wherever it was made.  `activeRole` names its tenant
// AND reads under the membership's own read scope, whose tenant floor is the tenant
// the caller works in: asked for a caller in another tenant it answers no role, never
// one held elsewhere.

import { ref } from "../../../generator/_imports/symbol.js";
import { jsGlobal, refType, tsNamed } from "../../../generator/_imports/ts.js";
import {
  activeMembershipSql,
  membershipTable,
} from "../../../generator/_persistence/membership-sql.js";
import { PG_UNIQUE_VIOLATION } from "../../../generator/_persistence/pg-sqlstate.js";
import { tsTableConst } from "../../../generator/_symbols/plan.js";
import { renderCacheEvict } from "../../../generator/typescript/emit/by-id-cache.js";
import { rowClassOf } from "../../../generator/typescript/emit/mikroorm-entities.js";
import { authModule, barrel, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { drizzleScopeFnName } from "../../../generator/typescript/repository-find-predicate.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import type { CachedByIdRead } from "../../../ir/plan/cache.js";
import type { MembershipRolePlan } from "../../../ir/plan/membership-role.js";
import { seatFills } from "../../../ir/plan/test-members.js";
import type { AggregateIR, SystemIR } from "../../../ir/types/loom-ir.js";
import { columnNamed } from "../../../ir/util/column-name.js";
import { revokedSinceInviteSql } from "../../../ir/util/membership-aggregate.js";
import { lines } from "../../../util/code-builder.js";
import { ROW_VERSION_COLUMN, ROW_VERSION_FIELD } from "../../../util/row-version.js";

export interface MembershipsStoreOptions {
  readonly sys: SystemIR;
  readonly plan: MembershipRolePlan;
  readonly usingMikro: boolean;
  /** Row-level security is on. */
  readonly rowsSecured: boolean;
  /** An active membership admits its holder into the tenant (`orgAdmission`). */
  readonly admits: boolean;
  /** The model's tests seat members (`seatMember`, behind the test reset). */
  readonly seats: boolean;
  /** The membership's by-id read is cached: a claim is a write past its repository. */
  readonly cached?: CachedByIdRead;
}

/** Whether the rows of `agg` hold the counter every save raises. */
const countsSaves = (agg: AggregateIR): boolean =>
  agg.fields.some((f) => f.name === ROW_VERSION_FIELD && f.access === "token");

export function renderMembershipsStore(o: MembershipsStoreOptions): string {
  const { plan, usingMikro, rowsSecured } = o;
  const { bind: b } = plan;
  /** One statement of `bind`, which stands on no `work`: each is its own, so a claim that
   *  is refused leaves the others stored, and a cached row goes once it has changed. */
  const own = (statement: string): string =>
    rowsSecured ? `each(async (conn) => ${statement})` : statement;
  const fork = (kept: string): string =>
    rowsSecured ? "conn.fork({ keepTransactionContext: true })" : kept;
  const handle = usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`;
  const row = ref(tsNamed(barrel("entities"), rowClassOf(plan.aggregate.name)));
  const table = `${T.schema}.${tsTableConst(plan.aggregate.name)}`;
  const cutoff = `new Date(Date.now() - ${b.ttlDays * 24 * 60 * 60 * 1000})`;
  // A statement beside the save raises the version of its row as a save does.
  const raised = !countsSaves(plan.aggregate)
    ? ""
    : `, ${ROW_VERSION_FIELD}: ${
        usingMikro
          ? `${T.raw}('"${ROW_VERSION_COLUMN}" + 1')`
          : `${T.sql}\`\${${table}.${ROW_VERSION_FIELD}} + 1\``
      }`;
  const claimed = `${plan.userField}: userId, ${plan.statusField}: ${JSON.stringify(plan.activeValue)}, ...(name === null ? {} : { ${b.nameField}: name })${raised}`;
  // A concurrent request of the same person may claim a tenant first: the
  // active-row unique index refuses the second claim, which is then done.
  const unlessClaimed = [
    ".catch((err: unknown) => {",
    `          if (${T.sqlState}(err) !== "${PG_UNIQUE_VIOLATION}") throw err;`,
    "        });",
  ];
  const invited = JSON.stringify(b.invitedValue);
  const active = JSON.stringify(plan.activeValue);
  const sql = activeMembershipSql(o.sys, plan);
  const text = (param: string): string => sql.replace(/\{(user|org)\}/g, param);
  const isActive = usingMikro
    ? `(await conn.execute(${JSON.stringify(text("?"))}, [user, org])) as unknown[]`
    : `(await conn.execute(${T.sql}\`${text("${$1}")}\`)).rows as unknown[]`;
  // An invite issued before the caller's latest revocation in its tenant stays
  // pending (`revokedSinceInviteSql`).
  const pending = usingMikro
    ? [
        // The entity's tenant filter would narrow these to the frame's tenant.
        ...(rowsSecured ? [] : ["      const em = conn.fork();"]),
        '      const address = email.replace(/[\\\\%_]/g, (m) => "\\\\" + m);',
        `      const invites = await ${own(`${fork("em")}.find(${row}, { ${plan.statusField}: ${invited}, ${b.emailField}: { $ilike: address }, $or: [{ ${b.invitedAtField}: null }, { ${b.invitedAtField}: { $gt: ${cutoff} } }] }, { filters: false, orderBy: [{ ${b.invitedAtField}: "asc" }, { id: "asc" }] })`)};`,
        `      const held = new ${jsGlobal("Set")}((await ${own(`${fork("em")}.find(${row}, { ${plan.userField}: userId, ${plan.statusField}: ${active} }, { filters: false })`)}).map((m) => m.${plan.tenantField}));`,
        `      const meta = ${rowsSecured ? "conn" : "em"}.getMetadata().get(${row});`,
        '      const table = [meta.schema, meta.tableName].filter(Boolean).map((part) => `"${part}"`).join(".");',
        `      const stale = new ${jsGlobal("Set")}((await ${own(`conn.execute<{ id: string }[]>(\`select i."id" from \${table} i where ${revokedSinceInviteSql("i", "${table}", "?")}\`, [userId])`)}).map((r) => r.id));`,
      ]
    : [
        `      const open = ${T.and}(${T.eq}(${table}.${plan.statusField}, ${invited}), ${T.sql}\`lower(\${${table}.${b.emailField}}) = lower(\${email})\`, ${T.sql}\`(\${${table}.${b.invitedAtField}} is null or \${${table}.${b.invitedAtField}} > \${${cutoff}})\`, ${T.sql}\`not ${revokedSinceInviteSql(`\${${table}}`, `\${${table}}`, "${userId}")}\`);`,
        `      const invites = await ${own(`conn.select({ id: ${table}.id, tenant: ${table}.${plan.tenantField} }).from(${table}).where(open).orderBy(${table}.${b.invitedAtField}, ${table}.id)`)};`,
        `      const held = new ${jsGlobal("Set")}((await ${own(`conn.select({ tenant: ${table}.${plan.tenantField} }).from(${table}).where(${T.and}(${T.eq}(${table}.${plan.userField}, userId), ${T.eq}(${table}.${plan.statusField}, ${active})))`)}).map((m) => m.tenant));`,
      ];
  const tenantOf = usingMikro ? `invite.${plan.tenantField}` : "invite.tenant";
  const claim = usingMikro
    ? `await ${own(`${fork("conn.fork()")}.nativeUpdate(${row}, { id: invite.id, ${plan.statusField}: ${invited} }, { ${claimed} }, { filters: false })`)}`
    : `await ${own(`conn.update(${table}).set({ ${claimed} }).where(${T.and}(${T.eq}(${table}.id, invite.id), ${T.eq}(${table}.${plan.statusField}, ${invited})))`)}`;
  const role = usingMikro
    ? `(await ${ref(tsNamed(NODE_MODULES.callerFilters, "managerFor"))}(${T.sqlOf}<${handle}>(db), by).findOne(${row}, { ${plan.tenantField}: org, ${plan.userField}: user, ${plan.statusField}: ${active} }))?.${plan.roleField} ?? null`
    : `(await ${T.sqlOf}<${handle}>(db).select({ role: ${table}.${plan.roleField} }).from(${table}).where(${T.and}(${T.eq}(${table}.${plan.userField}, user), ${T.eq}(${table}.${plan.tenantField}, org), ${T.eq}(${table}.${plan.statusField}, ${active}), ${ref(tsNamed(barrel("read-scopes"), drizzleScopeFnName(plan.aggregate)))}({ by }))).limit(1))[0]?.role ?? null`;
  return lines(
    "// Auto-generated — the memberships, read across orgs.",
    "",
    `export function openMemberships(db: ${TT.Db}, ${rowsSecured ? "within" : "_within"}: ${TT.SystemScope}) {`,
    `  const conn = ${T.sqlOf}<${handle}>(db);`,
    ...(rowsSecured
      ? [
          `  const each = <R>(ask: (conn: ${handle}) => Promise<R>): Promise<R> => ${ref(tsNamed(NODE_MODULES.work, "callAs"))}(db, within, (db) => ask(${T.sqlOf}<${handle}>(db)));`,
        ]
      : []),
    "  return {",
    ...(o.admits
      ? [
          "    /** `user` holds an active membership in `org`. */",
          "    async isActive(user: string, org: string): Promise<boolean> {",
          `      const found = ${isActive};`,
          "      return found.length > 0;",
          "    },",
        ]
      : []),
    "    /** Give `userId` the oldest pending invite sent to `email` in every tenant",
    "     *  where they are not active yet: a person holds one membership in each. */",
    "    async bind(userId: string, email: string, name: string | null): Promise<void> {",
    ...pending,
    "      for (const invite of invites) {",
    ...(usingMikro ? ["        if (stale.has(invite.id)) continue;"] : []),
    `        if (held.has(${tenantOf})) continue;`,
    `        held.add(${tenantOf});`,
    `        ${claim}${unlessClaimed[0]}`,
    ...unlessClaimed.slice(1),
    ...(o.cached ? [`        await ${renderCacheEvict(o.cached, "invite.id")};`] : []),
    "      }",
    "    },",
    "  };",
    "}",
    "",
    "/** The role of the user's active membership in `org`, asked as a caller who works there. */",
    `export async function activeRole(db: ${TT.Db}, by: ${refType(tsNamed(authModule("callers"), "SignedIn"))}, user: string, org: string): Promise<string | null> {`,
    `  return ${role};`,
    "}",
    "",
    ...(o.seats ? renderSeatMember(o) : []),
  );
}

/** The test hook's write: one active membership of `user` in `tenant` with
 *  `role`.  The row is written past the domain, as a seed row is. */
function renderSeatMember(o: MembershipsStoreOptions): string[] {
  const { plan, usingMikro } = o;
  const table = membershipTable(o.sys, plan);
  const q = (field: string): string => `"${columnNamed(plan.aggregate.fields, field)}"`;
  const seat = seatFills(plan);
  const fills = "fills" in seat ? seat.fills : [];
  const inserted: [string, string][] = [
    [plan.tenantField, "{tenant}"],
    [plan.userField, "{user}"],
    [plan.roleField, "{role}"],
    [plan.bind.nameField, "{user}"],
    [plan.bind.emailField, "{email}"],
    [plan.statusField, `'${plan.activeValue}'`],
    ...fills.map((f): [string, string] => [f.field, f.fill === "now" ? "now()" : "{user}"]),
  ];
  const raised = countsSaves(plan.aggregate)
    ? `, ${ROW_VERSION_COLUMN} = ${ROW_VERSION_COLUMN} + 1`
    : "";
  const held =
    `update ${table} set ${q(plan.roleField)} = {role}${raised} where ${q(plan.userField)} = {user} ` +
    `and ${q(plan.tenantField)} = {tenant} and ${q(plan.statusField)} = '${plan.activeValue}' returning 1`;
  const insert =
    `insert into ${table} ("id", ${inserted.map(([f]) => q(f)).join(", ")}) ` +
    `values (gen_random_uuid(), ${inserted.map(([, v]) => v).join(", ")})`;
  const run = (statement: string): string => {
    if (!usingMikro)
      return `(await conn.execute(${T.sql}\`${statement.replace(/\{(\w+)\}/g, "${$1}")}\`)).rows as unknown[]`;
    const args = [...statement.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    return `(await conn.execute(${JSON.stringify(statement.replace(/\{\w+\}/g, "?"))}, [${args.join(", ")}])) as unknown[]`;
  };
  const handle = usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`;
  return [
    "/** Give `user` one active membership in `tenant` with `role`: the write behind",
    " *  the test hook that seats an `as { role: … }` principal. */",
    `export async function seatMember(db: ${TT.Db}, _within: ${TT.SystemScope}, user: string, tenant: string, role: string, email: string | null): Promise<void> {`,
    `  const conn = ${T.sqlOf}<${handle}>(db);`,
    `  const held = ${run(held)};`,
    "  if (held.length > 0) return;",
    `  ${run(insert).replace(/^\((.*)\)(\.rows)? as unknown\[\]$/, "$1")};`,
    "}",
    "",
  ];
}
