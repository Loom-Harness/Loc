// After convert.mjs --repositories-only on the access-record app: the tenant switch by
// hand.  The work is opened before sign-in, for nobody; sign-in gives it the caller.
// The two functions boot.ts had to register, because the middleware had no database,
// are gone.
//   node convert-registry.mjs <converted app dir>
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const mikro = existsSync(join(dir, "mikro-orm.config.ts"));
const edit = (path, ...steps) => {
  let text = readFileSync(join(dir, path), "utf8");
  for (const [find, put] of steps) {
    const next = text.replace(find, put);
    if (next === text) throw new Error(`${path}: nothing matched ${find}`);
    text = next;
  }
  writeFileSync(join(dir, path), text);
};

// The access record is a store like the others, for a system caller only.
const boot = readFileSync(join(dir, "host/boot.ts"), "utf8");
const body = boot.match(/registerAccessRecorder\(\{\n\s*async record\(actor, org, reason\) \{\n[^\n]*\n([\s\S]*?)\n {6}\}\);\n {4}\},\n {2}\}\);/)[1];
writeFileSync(
  join(dir, "platform/access-record.store.ts"),
  `// Who entered which tenant, and why: one row per actor, reason and UTC day.
import type { Work } from "./work";
import { sqlOf, type SystemScope } from "./store";
${mikro ? 'import type { EntityManager } from "@mikro-orm/postgresql";' : 'import { sql } from "drizzle-orm";\nimport type { NodePgDatabase } from "drizzle-orm/node-postgres";'}

export function openAccessRecords(work: Work<SystemScope>) {
  return {
    record: (actor: string, org: string, reason: string): Promise<void> =>
      work.transaction((work) => work.run(async (db) => {
        const ${mikro ? "em = sqlOf<EntityManager>(db)" : "tx = sqlOf<NodePgDatabase>(db)"};
${body}
      })),
  };
}
`,
);
edit("host/boot.ts",
  [/  registerAccessRecorder\(\{[\s\S]*?\n {2}\}\);\n/, ""],
  [/  registerOrgRegistry\(\{[\s\S]*?\n {2}\}\);\n/, ""],
  [/  registerAccessRecorder,\n  registerOrgRegistry,\n/, ""],
);
edit("host/app.ts",
  [/^((?:\/\/[^\n]*\n)*)/, '$1import { anonymousScope } from "../platform/store";\nimport { withWork } from "../platform/work";\n'],
  ['  app.use("*", authMiddleware);\n', `  // One request is one entry.  It starts as nobody's; sign-in gives it its caller.
  const quiet = { record: async () => [], deliver: async () => {}, failed: () => {} };
  app.use("*", (c, next) =>
    withWork(db, anonymousScope(), quiet, async (work) => {
      c.set("work" as never, work as never);
      await next();
    }),
  );
  app.use("*", authMiddleware);
`],
);
edit("platform/auth/middleware.ts",
  [/\/\*\* The registry reads the switch gate needs[\s\S]*?let orgRegistry[^\n]*\n/, ""],
  [/\/\*\* The access-record write the switch[\s\S]*?\n(?=\/\*\* The longest access reason)/, ""],
  [/async function recordAccess\([\s\S]*?\n\}\n/, ""],
  [/\/\*\* Bind the registry reads[\s\S]*?\n\}\n/, ""],
  [/async function tenantContextFor\(homeOrg/, "async function tenantContextFor(home: Work<SignedIn>, homeOrg"],
  [/orgRegistry !== null && \(await orgRegistry\.canRead\(requested\)\)/, "ORG_ID.test(requested) && (await openOrgs(home).findById(OrgId(requested))) !== null"],
  [/  const frame = requestContext\(\);\n  if \(frame\) frame\.currentUser = homeUser;\n/, `  // Not admitted anywhere yet: the caller as they are at home asks the registry.
  const home = (c as unknown as { get(k: "work"): Work<unknown> }).get("work").as(principalScope(homeUser, homeOrg || null));
`],
  ["tenantContextFor(homeOrg, requestedTenantContext)", "tenantContextFor(home, homeOrg, requestedTenantContext)"],
  ["await recordAccess(String(claims.id), operatingTenant, reason);", `// It stays when the request is rolled back, wherever this runs.
    await openAccessRecords(home.apart(systemScope("access record"))).record(String(claims.id), operatingTenant, reason);`],
  ['  c.set("currentUser", user);\n', '  c.set("currentUser", user);\n  c.set("work" as never, home.as(principalScope(user, operatingTenant)) as never);\n'],
  [/^((?:\/\/[^\n]*\n)*)/, `$1import { OrgId } from "../../directory/ids";
import { openOrgs } from "../../directory/org.repository";
import { openAccessRecords } from "../access-record.store";
import { principalScope, systemScope } from "../store";
import type { Work } from "../work";
import type { SignedIn } from "./callers";
`],
  [/const ACCESS_REASON_MAX_LENGTH/, "const ORG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;\nconst ACCESS_REASON_MAX_LENGTH"],
);
