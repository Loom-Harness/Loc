// `platform/memberships.store.ts`: who belongs to which tenant.
//
//   openMemberships(db, systemScope("…")).isActive(user, tenant)   // the tenant gate
//   openMemberships(db, systemScope("…")).bind(…)               // claim invites
//   activeRole(db, user, tenant)                                   // `currentUser.role`
//
// The first two cross tenants: the gate asks about a tenant the caller has not
// entered, and an invite binds wherever it was made.  `activeRole` names its tenant
// AND reads under the membership's own read scope, whose tenant floor is the tenant
// of the frame: asked from another tenant's frame it answers no role, never one held
// elsewhere.

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { activeMembershipSql } from "../../../generator/_persistence/membership-sql.js";
import { rowClassOf } from "../../../generator/typescript/emit/mikroorm-entities.js";
import { barrel } from "../../../generator/typescript/layout.js";
import { drizzleScopeFnName } from "../../../generator/typescript/repository-find-predicate.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import type { MembershipRolePlan } from "../../../ir/plan/membership-role.js";
import type { SystemIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst, plural } from "../../../util/naming.js";

export interface MembershipsStoreOptions {
  readonly sys: SystemIR;
  readonly plan: MembershipRolePlan;
  readonly usingMikro: boolean;
  /** An active membership admits its holder into the tenant (`orgAdmission`). */
  readonly admits: boolean;
}

export function renderMembershipsStore(o: MembershipsStoreOptions): string {
  const { plan, usingMikro } = o;
  const { bind: b } = plan;
  const handle = usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`;
  const row = ref(tsNamed(barrel("entities"), rowClassOf(plan.aggregate.name)));
  const table = `${T.schema}.${lowerFirst(plural(plan.aggregate.name))}`;
  const cutoff = `new Date(Date.now() - ${b.ttlDays * 24 * 60 * 60 * 1000})`;
  const claimed = `${plan.userField}: userId, ${plan.statusField}: ${JSON.stringify(plan.activeValue)}, ...(name === null ? {} : { ${b.nameField}: name })`;
  const invited = JSON.stringify(b.invitedValue);
  const active = JSON.stringify(plan.activeValue);
  const sql = activeMembershipSql(o.sys, plan);
  const text = (param: string): string => sql.replace(/\{(user|org)\}/g, param);
  const isActive = usingMikro
    ? `(await conn.fork().getConnection().execute(${JSON.stringify(text("?"))}, [user, org])) as unknown[]`
    : `(await conn.execute(${T.sql}\`${text("${$1}")}\`)).rows as unknown[]`;
  const bind = usingMikro
    ? // The entity's tenant filter would narrow the update to the frame's org.
      `await conn.fork().nativeUpdate(${row}, { ${plan.statusField}: ${invited}, ${b.emailField}: { $ilike: email.replace(/[\\\\%_]/g, (m) => "\\\\" + m) }, $or: [{ ${b.invitedAtField}: null }, { ${b.invitedAtField}: { $gt: ${cutoff} } }] }, { ${claimed} }, { filters: false });`
    : `await conn.update(${table}).set({ ${claimed} }).where(${T.and}(${T.eq}(${table}.${plan.statusField}, ${invited}), ${T.sql}\`lower(\${${table}.${b.emailField}}) = lower(\${email})\`, ${T.sql}\`(\${${table}.${b.invitedAtField}} is null or \${${table}.${b.invitedAtField}} > \${${cutoff}})\`));`;
  const role = usingMikro
    ? `(await ${T.sqlOf}<${handle}>(db).fork().findOne(${row}, { ${plan.tenantField}: org, ${plan.userField}: user, ${plan.statusField}: ${active} }))?.${plan.roleField} ?? null`
    : `(await ${T.sqlOf}<${handle}>(db).select({ role: ${table}.${plan.roleField} }).from(${table}).where(${T.and}(${T.eq}(${table}.${plan.userField}, user), ${T.eq}(${table}.${plan.tenantField}, org), ${T.eq}(${table}.${plan.statusField}, ${active}), ${ref(tsNamed(barrel("read-scopes"), drizzleScopeFnName(plan.aggregate)))}())).limit(1))[0]?.role ?? null`;
  return lines(
    "// Auto-generated — the memberships, read across orgs.",
    "",
    `export function openMemberships(db: ${TT.Db}, _within: ${TT.SystemScope}) {`,
    `  const conn = ${T.sqlOf}<${handle}>(db);`,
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
    "    /** Give `userId` every pending invite sent to `email`, in any tenant. */",
    "    async bind(userId: string, email: string, name: string | null): Promise<void> {",
    `      ${bind}`,
    "    },",
    "  };",
    "}",
    "",
    "/** The role of the user's active membership in `org`, asked from that tenant's frame. */",
    `export async function activeRole(db: ${TT.Db}, user: string, org: string): Promise<string | null> {`,
    `  return ${role};`,
    "}",
    "",
  );
}
