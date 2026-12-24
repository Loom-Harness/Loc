// One membership per tenant and address: the check a node repository runs
// before it inserts a pending membership row (`ir/plan/membership-role.ts`).
//
// A tenant refuses a new invite to an address it already holds an active row
// for, or a pending one that has not expired (compared case-insensitively); an
// expired, revoked, left or erased row does not block.  The check and the
// insert run in the save's transaction behind an advisory lock on (tenant,
// address), so two concurrent invites make one row.  The refusal carries
// Postgres' `unique_violation` SQLSTATE, so it is answered as the active-row
// unique index is: 409, with nothing written.

import type { MembershipRolePlan } from "../../ir/plan/membership-role.js";
import { lowerFirst, plural } from "../../util/naming.js";
import { PG_UNIQUE_VIOLATION } from "../_persistence/pg-sqlstate.js";
import { rowClassOf } from "./emit/mikroorm-entities.js";
import { rowRef } from "./emit/mikroorm-shared.js";
import { T } from "./ts-symbols.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const LOCK_SQL = "pg_advisory_xact_lock(hashtextextended(";

const refusal = (pad: string): string =>
  `${pad}throw Object.assign(new Error("this tenant already has a membership or a pending invite for the address"), { code: ${JSON.stringify(PG_UNIQUE_VIOLATION)} });`;

const lockKey = (plan: MembershipRolePlan): string =>
  `const inviteKey = \`membership-invite:\${aggregate.${plan.tenantField}}:\${aggregate.${plan.bind.emailField}.toLowerCase()}\`;`;

const cutoff = (plan: MembershipRolePlan): string =>
  `new Date(Date.now() - ${plan.bind.ttlDays * DAY_MS})`;

const pending = (plan: MembershipRolePlan): string =>
  `aggregate.${plan.statusField} === ${JSON.stringify(plan.bind.invitedValue)} && aggregate.${plan.bind.emailField} != null`;

/** The drizzle lines, at the head of the save transaction (6-space indent,
 *  `tx` in scope). */
export function inviteGuardLines(plan: MembershipRolePlan): string[] {
  const t = `${T.schema}.${lowerFirst(plural(plan.aggregate.name))}`;
  const { bind: b, statusField: status, tenantField: tenant } = plan;
  return [
    `      if (${pending(plan)}) {`,
    `        const known = await tx.select({ id: ${t}.id }).from(${t}).where(${T.eq}(${t}.id, aggregate.id));`,
    `        if (known.length === 0) {`,
    `          ${lockKey(plan)}`,
    `          await tx.execute(${T.sql}\`select ${LOCK_SQL}\${inviteKey}, 0))\`);`,
    `          const taken = await tx.select({ id: ${t}.id }).from(${t}).where(${T.and}(${T.eq}(${t}.${tenant}, aggregate.${tenant}), ${T.sql}\`lower(\${${t}.${b.emailField}}) = lower(\${aggregate.${b.emailField}})\`, ${T.sql}\`(\${${t}.${status}} = ${`'${plan.activeValue}'`} or (\${${t}.${status}} = ${`'${b.invitedValue}'`} and (\${${t}.${b.invitedAtField}} is null or \${${t}.${b.invitedAtField}} > \${${cutoff(plan)}})))\`)).limit(1);`,
    `          if (taken.length > 0) {`,
    refusal("            "),
    `          }`,
    `        }`,
    `      }`,
  ];
}

/** The MikroORM twin (4-space indent, the forked `em` in scope). */
export function mikroInviteGuardLines(plan: MembershipRolePlan): string[] {
  const row = rowRef(rowClassOf(plan.aggregate.name));
  const { bind: b, statusField: status, tenantField: tenant } = plan;
  return [
    `    if (${pending(plan)}) {`,
    `      if ((await em.count(${row}, { id: aggregate.id as string }, { filters: false })) === 0) {`,
    `        ${lockKey(plan)}`,
    `        await em.getConnection().execute("select ${LOCK_SQL}?, 0))", [inviteKey], "run", em.getTransactionContext());`,
    `        const address = aggregate.${b.emailField}.replace(/[\\\\%_]/g, (m) => "\\\\" + m);`,
    `        const taken = await em.count(${row}, { ${tenant}: aggregate.${tenant}, ${b.emailField}: { $ilike: address }, $or: [{ ${status}: ${JSON.stringify(plan.activeValue)} }, { ${status}: ${JSON.stringify(b.invitedValue)}, $or: [{ ${b.invitedAtField}: null }, { ${b.invitedAtField}: { $gt: ${cutoff(plan)} } }] }] }, { filters: false });`,
    `        if (taken > 0) {`,
    refusal("          "),
    `        }`,
    `      }`,
    `    }`,
  ];
}
