// ---------------------------------------------------------------------------
// History actors — `audit/actors.ts`, node / Hono (docs/tenancy.md →
// "Who acted, in a tenant's history").
//
// One per-project module whose `resolveHistoryActors(db, entries, tenant)` turns
// each history entry's stored principal copy into the actor the viewed tenant
// sees: a member by name (masked as the membership's own read masks it), a
// pseudonym for an actor from outside the tenant's top-level org, or the
// stored copy with no name.  The decisions — the kinds, their order, the
// pseudonym's spelling — are `src/ir/plan/history-actor.ts`'s; the statements
// are `src/generator/_persistence/history-actor-sql.ts`'s.  This renders them.
//
// ONE batched read of memberships covers the distinct actors of the response,
// one of access records covers its foreign actors, and one registry walk per
// distinct org: never a read per entry.
// ---------------------------------------------------------------------------

import {
  type HistoryActorHosts,
  HISTORY_ACTOR_KINDS as K,
  HISTORY_PSEUDONYM as P,
} from "../../../ir/plan/history-actor.js";
import type { SystemIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { UUID_PATTERN } from "../../_auth/claim-decode.js";
import { historyActorStatements } from "../../_persistence/history-actor-sql.js";
import { renderTsExpr } from "../render-expr.js";

/** The per-project `audit/actors.ts` module. */
export function renderHistoryActorsModule(
  sys: SystemIR,
  hosts: HistoryActorHosts,
  usingMikro: boolean,
): string {
  const st = historyActorStatements(sys, hosts);
  const nameField = hosts.membership.aggregate.fields.find((f) => f.name === "name");
  const mask = nameField?.maskUnless
    ? renderTsExpr(nameField.maskUnless, { thisName: "this", principalExpr: "currentUser" })
    : undefined;
  const J = JSON.stringify;
  const run = usingMikro
    ? [
        "async function run(db: unknown, text: string, params: unknown[]): Promise<Row[]> {",
        "  const { text: flat, values } = expand(text, params);",
        "  const conn = (db as { getConnection(): { execute(t: string, p: unknown[]): Promise<Row[]> } }).getConnection();",
        "  return await conn.execute(flat, values);",
        "}",
      ]
    : [
        "async function run(db: unknown, text: string, params: unknown[]): Promise<Row[]> {",
        "  const { text: flat, values } = expand(text, params);",
        '  const chunks = flat.split("?");',
        '  let query = sql.raw(chunks[0] ?? "");',
        "  values.forEach((v, i) => {",
        '    query = sql`${query}${v}${sql.raw(chunks[i + 1] ?? "")}`;',
        "  });",
        "  const res = (await (db as { execute(q: unknown): Promise<unknown> }).execute(query)) as { rows: Row[] };",
        "  return res.rows;",
        "}",
      ];
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    "//",
    "// History actors: each entry's stored principal copy, resolved when the",
    "// history is read, from the viewed tenant's membership rows.  The name is",
    "// never stored in an audit row.",
    'import { createHmac } from "node:crypto";',
    ...(usingMikro ? [] : ['import { sql } from "drizzle-orm";']),
    'import type { User } from "../auth/user-types";',
    'import { requestContext } from "../obs/als";',
    'import type { AuditEntry } from "./history";',
    "",
    "type Row = Record<string, unknown>;",
    "",
    `const MEMBERS = ${J(st.members)};`,
    ...(st.access ? [`const ACCESS = ${J(st.access)};`] : []),
    ...(st.ancestors
      ? [`const ANCESTORS = ${J(st.ancestors)};`, `const ORG_ID = /${UUID_PATTERN}/i;`]
      : []),
    "",
    "/** `?` marks a value; an array value is a list, spelled `?, ?, …`. */",
    "function expand(text: string, params: unknown[]): { text: string; values: unknown[] } {",
    '  const parts = text.split("?");',
    "  const values: unknown[] = [];",
    '  let out = parts[0] ?? "";',
    "  params.forEach((p, i) => {",
    "    const list = Array.isArray(p) ? p : [p];",
    "    values.push(...list);",
    '    out += list.map(() => "?").join(", ") + (parts[i + 1] ?? "");',
    "  });",
    "  return { text: out, values };",
    "}",
    "",
    ...run,
    "",
    "/** The opaque per-tenant id of an actor from outside the tenant's top org:",
    ` *  HMAC-SHA256 over the tenant and the user id, keyed by \`${P.keyEnv}\`. */`,
    "function pseudonymOf(userId: string, tenant: string): string {",
    `  const key = process.env.${P.keyEnv};`,
    "  if (!key) {",
    `    throw new Error(${J(`${P.keyEnv} must be set to show a history actor from another organization`)});`,
    "  }",
    `  return ${J(P.prefix)} + createHmac("sha256", key).update(\`\${tenant}\\u0000\${userId}\`).digest("hex").slice(0, ${P.hexChars});`,
    "}",
    "",
    "interface Copy {",
    "  id: string;",
    "  homeOrg: string | null;",
    "  [key: string]: unknown;",
    "}",
    "",
    "function copyOf(actor: unknown): Copy | null {",
    '  if (actor === null || typeof actor !== "object") return null;',
    "  const a = actor as Record<string, unknown>;",
    "  if (a.id === null || a.id === undefined) return null;",
    "  return { ...a, id: String(a.id), homeOrg: a.homeOrg === null || a.homeOrg === undefined ? null : String(a.homeOrg) };",
    "}",
    "",
    ...(st.ancestors
      ? [
          "/** The org and every org above it on the registry tree. */",
          "async function orgsAbove(db: unknown, org: string): Promise<Set<string>> {",
          "  const out = new Set<string>([org]);",
          "  if (!ORG_ID.test(org)) return out;",
          "  for (const r of await run(db, ANCESTORS, [org])) out.add(String(r.id));",
          "  return out;",
          "}",
          "",
        ]
      : []),
    "/** Resolve every entry's actor for the viewer of `tenant`'s rows. */",
    "export async function resolveHistoryActors(",
    "  db: unknown,",
    "  entries: AuditEntry[],",
    "  tenant: string,",
    "): Promise<AuditEntry[]> {",
    "  const actors = entries.map((e) => copyOf(e.actor));",
    "  const ids = [...new Set(actors.flatMap((a) => (a ? [a.id] : [])))];",
    "  if (ids.length === 0) return entries;",
    "  const currentUser = (requestContext()?.currentUser ?? null) as User | null;",
    "",
    "  // One read of the viewed tenant's memberships for every distinct actor; an",
    "  // active row wins over a left one.",
    "  const members = new Map<string, Row>();",
    "  for (const r of await run(db, MEMBERS, [tenant, ids])) {",
    "    const id = String(r.member);",
    "    const prev = members.get(id);",
    '    if (!prev || (r.status === "active" && prev.status !== "active")) members.set(id, r);',
    "  }",
    "",
    "  // The actors whose home top org is not the tenant's.",
    "  const foreign = new Set<string>();",
    ...(st.ancestors
      ? [
          "  const tenantTree = await orgsAbove(db, tenant);",
          "  const homes = [...new Set(actors.flatMap((a) => (a?.homeOrg && a.homeOrg !== tenant ? [a.homeOrg] : [])))];",
          "  for (const home of homes) {",
          "    const tree = await orgsAbove(db, home);",
          "    if (![...tree].some((o) => tenantTree.has(o))) foreign.add(home);",
          "  }",
        ]
      : [
          "  for (const a of actors) if (a?.homeOrg && a.homeOrg !== tenant) foreign.add(a.homeOrg);",
        ]),
    "",
    ...(st.access
      ? [
          "  // The access records of the foreign actors in this tenant, oldest first.",
          "  const foreignIds = [...new Set(actors.flatMap((a) => (a?.homeOrg && foreign.has(a.homeOrg) ? [a.id] : [])))];",
          "  const access: { actor: string; reason: string; at: string }[] = [];",
          "  if (foreignIds.length > 0) {",
          "    for (const r of await run(db, ACCESS, [tenant, foreignIds])) {",
          "      access.push({",
          "        actor: String(r.actor),",
          "        reason: String(r.reason),",
          "        at: new Date(r.first_seen as string | Date).toISOString(),",
          "      });",
          "    }",
          "  }",
          "  /** The reason in force at `at`: that UTC day's latest record first seen",
          "   *  by then, else the day's earliest. */",
          "  const reasonAt = (actor: string, at: string): string | null => {",
          "    const day = access.filter((a) => a.actor === actor && a.at.slice(0, 10) === at.slice(0, 10));",
          "    const before = day.filter((a) => a.at <= at);",
          "    return (before[before.length - 1] ?? day[0])?.reason ?? null;",
          "  };",
        ]
      : ["  const reasonAt = (_actor: string, _at: string): string | null => null;"]),
    "",
    "  return entries.map((e, i) => {",
    "    const a = actors[i];",
    "    if (!a) return e;",
    "    const m = members.get(a.id);",
    "    // A member from another tree who entered by membership left no access",
    "    // record that day, and is named as a member.",
    "    if (a.homeOrg !== null && foreign.has(a.homeOrg) && (!m || reasonAt(a.id, e.at) !== null)) {",
    "      return {",
    "        ...e,",
    "        actor: {",
    `          kind: ${J(K.pseudonym)},`,
    "          id: pseudonymOf(a.id, tenant),",
    "          name: null,",
    "          role: m ? String(m.role) : null,",
    "          reason: reasonAt(a.id, e.at),",
    "        },",
    "      };",
    "    }",
    "    if (m) {",
    mask ? `      const shown = currentUser !== null && (${mask});` : "      const shown = true;",
    `      return { ...e, actor: { ...a, kind: ${J(K.member)}, name: shown ? String(m.name) : null } };`,
    "    }",
    `    return { ...e, actor: { ...a, kind: ${J(K.unknown)}, name: null } };`,
    "  });",
    "}",
  );
}
