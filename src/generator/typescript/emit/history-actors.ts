// ---------------------------------------------------------------------------
// History actors — `platform/audit/actors.store.ts`, node / Hono
// (docs/tenancy.md → "Who acted, in a tenant's history").
//
// One per-project store whose `resolveHistoryActors(db, rows, tenant)` turns
// the stored principal copy of each history row (or of the entry mapped from
// it) into the actor the viewed tenant sees: a declared service principal as
// `service:<Name>`, a member by name (masked as the membership's own read masks
// it), a pseudonym for an actor whose home tenant is not the tenant, or the stored
// copy with no name.  The decisions — the kinds, their order, the
// pseudonym's spelling — are `src/ir/plan/history-actor.ts`'s; the statements
// are `src/generator/_persistence/history-actor-sql.ts`'s.  This renders them.
//
// ONE batched read of memberships covers the distinct actors of the response,
// one of access records covers its foreign actors, and one registry walk per
// distinct tenant: never a read per entry.
//
// A deployable that can look up no membership reads nothing for the names: it
// hides another tenant's actor and leaves every other entry as stored.
// ---------------------------------------------------------------------------

import {
  type HistoryActorHosts,
  HISTORY_ACTOR_KINDS as K,
  HISTORY_PSEUDONYM as P,
} from "../../../ir/plan/history-actor.js";
import type { SystemIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { ref } from "../../_imports/symbol.js";
import { jsGlobal, refType, tsNamed } from "../../_imports/ts.js";
import { renderHonoBaseLogCall } from "../../_obs/render-hono.js";
import { historyActorStatements } from "../../_persistence/history-actor-sql.js";
import { authModule, NODE_MODULES, obsModule } from "../layout.js";
import { renderTsExpr } from "../render-expr.js";
import { TT } from "../ts-symbols.js";

/** The per-project `platform/audit/actors.store.ts` module. */
export function renderHistoryActorsModule(
  sys: SystemIR,
  hosts: HistoryActorHosts,
  usingMikro: boolean,
  /** The deployable serves the audit store, whose rows are read whole. */
  rowReads = false,
): string {
  const st = historyActorStatements(sys, hosts);
  const nameField = hosts.membership?.aggregate.fields.find((f) => f.name === "name");
  const mask = nameField?.maskUnless
    ? renderTsExpr(nameField.maskUnless, { thisName: "this", principalExpr: "currentUser" })
    : undefined;
  const J = JSON.stringify;
  const Db = refType(tsNamed(NODE_MODULES.store, "Db"));
  const conn = `${ref(tsNamed(NODE_MODULES.store, "sqlOf"))}<${usingMikro ? TT.EntityManager : TT.NodePgDatabase}>(db)`;
  const run = usingMikro
    ? [
        `async function run(db: ${Db}, text: string, params: unknown[]): Promise<Row[]> {`,
        "  const { text: flat, values } = expand(text, params);",
        `  return (await ${conn}.getConnection().execute(flat, values)) as Row[];`,
        "}",
      ]
    : [
        `async function run(db: ${Db}, text: string, params: unknown[]): Promise<Row[]> {`,
        "  const { text: flat, values } = expand(text, params);",
        '  const chunks = flat.split("?");',
        '  let query = sql.raw(chunks[0] ?? "");',
        "  values.forEach((v, i) => {",
        '    query = sql`${query}${v}${sql.raw(chunks[i + 1] ?? "")}`;',
        "  });",
        `  return (await ${conn}.execute(query)).rows as Row[];`,
        "}",
      ];
  const reads = [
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
  ];
  const readsRows = st.members !== undefined || st.access !== undefined;
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    "//",
    ...(st.members
      ? [
          "// History actors: each entry's stored principal copy, resolved when the",
          "// history is read, from the viewed tenant's membership rows.  The name is",
          "// never stored in an audit row.",
        ]
      : [
          "// History actors: an actor of another tenant is shown to the viewed tenant",
          "// as an opaque id; every other entry keeps the stored copy.",
        ]),
    'import { createHmac } from "node:crypto";',
    `import { baseLogger } from "${obsModule("log")}";`,
    ...(usingMikro || !readsRows ? [] : ['import { sql } from "drizzle-orm";']),
    ...(st.members
      ? [
          `import type { User } from "${authModule("user-types")}";`,
          `import { requestContext } from "${obsModule("als")}";`,
        ]
      : []),
    "",
    ...(readsRows ? ["type Row = Record<string, unknown>;", ""] : []),
    ...(st.members ? [`const MEMBERS = ${J(st.members)};`] : []),
    ...(hosts.services.length > 0
      ? [
          "/** The declared service principals by id: no membership row names them. */",
          `const SERVICES: Readonly<Record<string, { name: string; role: string }>> = ${J(
            Object.fromEntries(
              hosts.services.map((p) => [p.id, { name: p.display, role: p.role }]),
            ),
          )};`,
        ]
      : []),
    ...(st.access ? [`const ACCESS = ${J(st.access)};`] : []),
    "",
    ...(readsRows ? reads : []),
    "/** The opaque per-tenant id of an actor whose home tenant is not the tenant:",
    ` *  HMAC-SHA256 over the tenant and the user id, keyed by \`${P.keyEnv}\`.`,
    " *  Null while that key is unset: the actor is then hidden outright. */",
    "function pseudonymOf(userId: string, tenant: string): string | null {",
    `  const key = process.env.${P.keyEnv};`,
    "  if (!key) return null;",
    `  return ${J(P.prefix)} + createHmac("sha256", key).update(\`\${tenant}\\u0000\${userId}\`).digest("hex").slice(0, ${P.hexChars});`,
    "}",
    "",
    "// Said once, when the app loads: two hidden actors cannot be told apart.",
    `if (!process.env.${P.keyEnv}) {`,
    `  ${renderHonoBaseLogCall("historyPseudonymsOff", `reason: ${J(`${P.keyEnv} is not set`)}`)}`,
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
    "/** Resolve the actor of every history row (or of the entry mapped from it)",
    " *  for the viewer of `tenant`'s rows. */",
    "export async function resolveHistoryActors<E extends { readonly actor?: unknown; readonly at: string | Date }>(",
    `  ${readsRows ? "db" : "_db"}: ${Db},`,
    "  entries: readonly E[],",
    "  tenant: string,",
    "): Promise<E[]> {",
    "  const actors = entries.map((e) => copyOf(e.actor));",
    ...(st.members
      ? [
          `  const ids = [...new ${jsGlobal("Set")}(actors.flatMap((a) => (a ? [a.id] : [])))];`,
          "  if (ids.length === 0) return [...entries];",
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
        ]
      : []),
    "  // The actors whose home tenant is not the tenant.  The system principal of a",
    "  // delivery between orgs names the sending org there: it is no person.",
    "  const foreign = new Set<string>();",
    "  for (const a of actors) if (a?.homeOrg && a.isSystem !== true && a.homeOrg !== tenant) foreign.add(a.homeOrg);",
    "",
    ...(st.access
      ? [
          "  // The access records of the foreign actors in this tenant, oldest first.",
          `  const foreignIds = [...new ${jsGlobal("Set")}(actors.flatMap((a) => (a?.homeOrg && a.isSystem !== true && foreign.has(a.homeOrg) ? [a.id] : [])))];`,
          "  const access: { actor: string; reason: string; at: number }[] = [];",
          "  if (foreignIds.length > 0) {",
          "    for (const r of await run(db, ACCESS, [tenant, foreignIds])) {",
          "      access.push({",
          "        actor: String(r.actor),",
          "        reason: String(r.reason),",
          "        at: new Date(r.first_seen as string | Date).getTime(),",
          "      });",
          "    }",
          "  }",
          "  /** The reason in force at `at`: that UTC day's latest record first seen",
          "   *  by then, else the day's earliest. */",
          "  const DAY_MS = 86_400_000;",
          "  const reasonAt = (actor: string, at: string | Date): string | null => {",
          "    const t = new Date(at).getTime();",
          "    const day = access.filter((a) => a.actor === actor && Math.floor(a.at / DAY_MS) === Math.floor(t / DAY_MS));",
          "    const before = day.filter((a) => a.at <= t);",
          "    return (before[before.length - 1] ?? day[0])?.reason ?? null;",
          "  };",
        ]
      : ["  const reasonAt = (_actor: string, _at: string | Date): string | null => null;"]),
    "",
    "  return entries.map((e, i) => {",
    "    const a = actors[i];",
    "    if (!a) return e;",
    ...(hosts.services.length > 0
      ? [
          "    const service = SERVICES[a.id];",
          st.members
            ? `    if (service !== undefined) return { ...e, actor: { ...a, kind: ${J(K.service)}, name: service.name, role: service.role } };`
            : "    if (service !== undefined) return e;",
        ]
      : []),
    ...(st.members
      ? [
          "    const m = members.get(a.id);",
          "    if (m) {",
          mask
            ? `      const shown = currentUser !== null && (${mask});`
            : "      const shown = true;",
          `      return { ...e, actor: { ...a, kind: ${J(K.member)}, name: shown ? String(m.name) : null } };`,
          "    }",
        ]
      : []),
    "    if (a.homeOrg !== null && a.isSystem !== true && foreign.has(a.homeOrg)) {",
    "      return {",
    "        ...e,",
    "        actor: {",
    `          kind: ${J(K.pseudonym)},`,
    "          id: pseudonymOf(a.id, tenant),",
    "          name: null,",
    "          role: null,",
    "          reason: reasonAt(a.id, e.at),",
    "        },",
    "      };",
    "    }",
    st.members
      ? `    return { ...e, actor: { ...a, kind: ${J(K.unknown)}, name: null } };`
      : "    return e;",
    "  });",
    "}",
    ...(rowReads
      ? [
          "",
          "/** The same for rows that may belong to several tenants, in their order: each",
          " *  is shown as the tenant `of` names may see it. */",
          "export async function resolveRowActors<E extends { readonly actor?: unknown; readonly at: string | Date }>(",
          "  db: unknown,",
          "  rows: readonly E[],",
          "  of: (row: E) => string,",
          "): Promise<E[]> {",
          "  const shown = [...rows];",
          `  for (const tenant of new ${jsGlobal("Set")}(rows.map(of))) {`,
          "    const at = rows.flatMap((r, i) => (of(r) === tenant ? [i] : []));",
          "    const resolved = await resolveHistoryActors(db, at.map((i) => rows[i]!), tenant);",
          "    at.forEach((i, n) => { shown[i] = resolved[n]!; });",
          "  }",
          "  return shown;",
          "}",
        ]
      : []),
  );
}
