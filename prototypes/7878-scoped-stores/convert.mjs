// Turns the app `ddd generate system` writes for desk.ddd (whole) or shapes.ddd
// (repositories and projections, with the flag) into one where every
// repository is opened with a `work` and nothing reads an ambient caller.
//   node convert.mjs <generated deployable dir> <out dir> [--repositories-only]
// With the flag it stops after the first conversion step: the repositories take
// a `work`, and every caller hands them the ambient one (kit/ambient-work.ts).
// Every rewrite must hit; a miss is an error, so the output is never half done.
// It stands in for the emitters, which this branch does not touch.
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [from, to, only] = process.argv.slice(2);
const bridge = only === "--repositories-only";
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true, filter: (p) => !/node_modules|package-lock/.test(p) });
const mikro = existsSync(join(to, "mikro-orm.config.ts"));

const edit = (path, ...steps) => {
  let text = readFileSync(join(to, path), "utf8");
  for (const [find, put, optional] of steps) {
    const next = typeof find === "string" ? text.replaceAll(find, put) : text.replace(find, put);
    if (next === text && !optional) throw new Error(`${path}: nothing matched ${find}`);
    text = next;
  }
  writeFileSync(join(to, path), text);
};
/** Prepends imports after the header comment. */
const imports = (...lines) => [/^((?:\/\/[^\n]*\n)*)/, (h) => `${h}${lines.join("\n")}\n`];
const upper = (s) => s[0].toUpperCase() + s.slice(1);

const HANDLE = mikro ? "EntityManager" : "NodePgDatabase<typeof schema>";
const HANDLE_RE = mikro ? "EntityManager" : "NodePgDatabase<typeof schema>";

// ── platform ────────────────────────────────────────────────────────────────
cpSync(join(here, "kit/work.ts"), join(to, "platform/work.ts"));
cpSync(join(here, "kit/callers.ts"), join(to, "platform/auth/callers.ts"));
edit(
  "platform/store.ts",
  // The tenant a `with currentTenant` block was entered from: what it raises
  // crosses from there.
  [/(export type (?:Principal|Reaction)Scope<User> = \{[\s\S]*?readonly tenant: string \| null;\n)/g, "$1  readonly enteredFrom: string | null;\n"],
  ["  user: User,\n  tenant: string | null,\n): PrincipalScope<User> {\n  return { kind: \"principal\", user, tenant }", "  user: User,\n  tenant: string | null,\n  enteredFrom: string | null = null,\n): PrincipalScope<User> {\n  return { kind: \"principal\", user, tenant, enteredFrom }"],
  ["  why: string,\n): ReactionScope<User> {\n  return { kind: \"reaction\", user, tenant, why }", "  why: string,\n  enteredFrom: string | null = null,\n): ReactionScope<User> {\n  return { kind: \"reaction\", user, tenant, why, enteredFrom }"],
);

if (bridge) {
  cpSync(join(here, "kit/ambient-work.ts"), join(to, "platform/auth/ambient-work.ts"));
  edit("platform/work.ts",
    ["  readonly origin: unknown;\n", "  readonly origin: unknown;\n  readonly rowTenant?: string | null;\n"],
    [/$/, `
/** Temporary, for \`ambientWork\` alone: a caller that is looked up on each use. */
export function openAmbientWork<Caller>(db: Db, caller: () => Caller, delivery: Delivery): Work<Caller> {
  return new (class extends Work<Caller> {
    override get caller(): Caller {
      return caller();
    }
  })(db, db, undefined as Caller, delivery, unit(undefined));
}
`],
    ["  readonly caller: Caller;\n\n", "  readonly #caller: Caller;\n  get caller(): Caller {\n    return this.#caller;\n  }\n\n"],
    ["    this.caller = caller;", "    this.#caller = caller;"],
  );
  if (!readFileSync(join(to, "platform/auth/middleware.ts"), "utf8").includes("const SERVICE_PRINCIPALS")) {
    edit("platform/auth/callers.ts", [/\/\*\* `with currentUser = Janitor[\s\S]*?\n\}\n/, ""], ["SERVICE_PRINCIPALS, ", ""]);
  } else edit("platform/auth/middleware.ts", ["const SERVICE_PRINCIPALS", "export const SERVICE_PRINCIPALS"]);
  edit("platform/auth/callers.ts", ["({ event, origin: raisedIn })", "({ event, origin: raisedIn, rowTenant })"], ["    correlationId: randomUUID(),\n", "    correlationId: randomUUID(),\n    currentUser: null,\n"]);
} else {
// The middleware keeps sign-in and the value functions; everything that read or
// opened an ambient caller goes.
{
  const path = join(to, "platform/auth/middleware.ts");
  let text = readFileSync(path, "utf8");
  const gone = [
    "requireCurrentUser", "runAsUser", "actAsUser", "currentEventOrigin", "systemPrincipal",
    "runAsEventOrigin", "deliveredInto", "bindOrgRoleLookup", "runInOrg", "runAsPrincipal",
    "crossOrgAllowed", "auditCrossOrgEmit", "raiseInOrg", "crossOrgRaiseAllowed", "raiseInFrame",
    "raisedOrigin", "runAsRaised", "runInRowTenant", "bindPartnerLookup",
  ];
  for (const name of gone) {
    const re = new RegExp(`(?:/\\*\\*(?:(?!\\*/)[\\s\\S])*\\*/\\n)?(?:export )?(?:async )?function ${name}\\b[\\s\\S]*?\\n\\}(?:\\n|$)`);
    if (re.test(text)) text = text.replace(re, "");
    else if (name !== "bindPartnerLookup") throw new Error(`middleware: no ${name}`);
  }
  text = text
    .replace(/(?:\/\*\*(?:(?!\*\/)[\s\S])*\*\/\n)?(?:let|const) (?:orgRoleLookup|partnerLookup|sendingOrg|sentFrom|raisedIn)\b[^\n]*\n/g, "")
    .replace("const SERVICE_PRINCIPALS", "export const SERVICE_PRINCIPALS")
    .replace("  const frame = requestContext();\n  if (frame) frame.currentUser = homeUser;\n", "")
    .replace("tenantContextFor(homeOrg, requestedTenantContext)", "tenantContextFor(homeUser, homeOrg, requestedTenantContext)")
    .replace("async function tenantContextFor(homeOrg", "async function tenantContextFor(home: User, homeOrg")
    .replace("orgRegistry.canRead(requested)", "orgRegistry.canRead(home, requested)")
    .replace("canRead(org: string, handle?: unknown)", "canRead(home: User, org: string)")
    .replace("  if (ctx) ctx.currentUser = user;\n", "")
    .replace(/^import \{ principalCopy \}[^\n]*\n/m, "")
    .replace(/^import \{ randomUUID \}[^\n]*\n/m, "")
    .replace(/^import \{ baseLogger \}[^\n]*\n/m, "")
    .replace("  requestContextStore,\n", "");
  writeFileSync(path, text);
}
edit("platform/obs/als.ts", [/  \/\*\* The verified principal, or null[\s\S]*?  currentUser: unknown;\n/, ""]);
edit("platform/obs/request-id.ts", [/ *currentUser: null,\n/, ""]);
}

edit(
  "platform/audit-stamp.ts",
  imports('import { actorOf, type SignedIn, stampedTenant } from "./auth/callers";'),
  [/import \{ requestContext \}[^\n]*\n|import type \{ User \}[^\n]*\n|import \{ ForbiddenError \}[^\n]*\n/g, ""],
  [/(export function stampInsert\w+<[^(]*)\(row: T\): T \{([\s\S]*?)\n\}/g, (_, head, body) =>
    `${head}(row: T, caller: SignedIn): T {\n${body.includes("createdBy") ? "  const actorId = actorOf(caller) ?? NOBODY;\n" : ""}  return { ...row${body.includes("tenantId:") ? ", tenantId: stampedTenant(caller)" : ""}${body.includes("createdBy") ? ", createdBy: actorId, updatedBy: actorId" : ""} };\n}`],
  [/(export function stampUpdate\w+<[^(]*)\(row: T\)(: Partial<T> \{\n)[\s\S]*?(  const \{ tenantId)/g,
    "$1(row: T, caller: SignedIn)$2  const actorId = actorOf(caller) ?? NOBODY;\n$3", true],
  [/$/, '\nconst NOBODY = "00000000-0000-0000-0000-000000000000";\n'],
);

/** The projection stores open with a `work` like every other store: a read with
 *  the caller's, a fold with one tenant's. */
function projections() {
  if (!existsSync(join(to, "host/projections.store.ts"))) return;
  const orm = mikro ? "EntityManager" : HANDLE;
  const tenant = readFileSync(join(to, "host/projections.store.ts"), "utf8").includes("within: TenantScope");
  edit(
    "host/projections.store.ts",
    imports('import type { SignedIn } from "../platform/auth/callers";', 'import type { Work } from "../platform/work";'),
    [/^import type \{ User \}[^\n]*\n/m, "", true],
    [/import \{\n  type Db,[\s\S]*?\} from "\.\.\/platform\/store";/, `import { sqlOf, type ${tenant ? "TenantScope" : "SystemScope"} } from "../platform/store";`],
    [/export function open(\w+)\(db: Db(?:, within: PrincipalScope<User>)?\) \{\n[^\n]*\n/g, "export function open$1(work: Work<SignedIn>) {\n"],
    [/within\.tenant \?\? ""/g, 'work.caller.tenant ?? ""', true],
    [/return \((await conn[^\n]*)\) as (\w+\[\]);/g, (_, q, t) => `return work.run(async (db) => (${q.replace("conn", `sqlOf<${orm}>(db)`)}) as ${t});`],
    [/const rows = (await conn[^\n]*);/g, (_, q) => `const rows = await work.run(async (db) => ${q.replace("conn", `sqlOf<${orm}>(db)`)});`, mikro],
    [/return \(\((await conn[^\n]*)\) \?\? undefined\) as ([^;]*);/g, (_, q, t) => `return work.run(async (db) => ((${q.replace("conn", `sqlOf<${orm}>(db)`)}) ?? undefined) as ${t});`, !mikro],
    [/  db: Db,\n  within: TenantScope,\n|  db: Db,\n/, `  work: Work<${tenant ? "TenantScope" : "SystemScope"}>,\n`],
    [/within\.tenant/g, "work.caller.tenant", true],
    ...(mikro
      ? [[/  const conn = sqlOf<EntityManager>\(db\)\.fork\(\);\n([\s\S]*?)\n\}/, "  await work.transaction((work) => work.run(async (db) => {\n  const conn = sqlOf<EntityManager>(db).fork({ keepTransactionContext: true });\n$1\n  }));\n}"],
         ["conn.fork()", "conn.fork({ keepTransactionContext: true })", true], ["(db).fork()", "(db).fork({ keepTransactionContext: true })", true]]
      : [[/  await sqlOf<[^\n]*\(db\)\.transaction\(async \(tx\) => \{\n([\s\S]*?)\n  \}\);\n\}/, `  await work.transaction((work) => work.run(async (db) => {\n    const tx = sqlOf<${orm}>(db);\n$1\n  }));\n}`]]),
  );
  // The callers are not converted, so they open the ambient work.
  edit(
    "host/projections.ts",
    imports('import { ambientWork } from "../platform/auth/ambient-work";', 'import { withWork } from "../platform/work";', 'import { NoopDomainEventDispatcher } from "./events";', ...(tenant ? [] : ['import { systemScope } from "../platform/store";'])),
    [/open(\w+)\(db(?:, principalScope\([^\n]*?\)\))?\)\./g, "open$1(ambientWork(db, NoopDomainEventDispatcher))."],
    [/  const user = requireCurrentUser\(\);\n/g, "", true],
    [/  await (foldInto\w+)\(db, (tenantScope\([^)]*\), )?([\s\S]*?\n  \})\);\n/g, (_, f, scope, rest) => `  await withWork(db, ${scope ? scope.slice(0, -2) : `systemScope("${f}")`}, QUIET, (work) => ${f}(work, ${rest}));\n`],
    [/$/, "\n/** A fold raises nothing. */\nconst QUIET = { record: async () => [], deliver: async () => {}, failed: () => {} };\n"],
  );
  edit(
    "host/query-projections.ts",
    imports('import { ambientWork } from "../platform/auth/ambient-work";', 'import { sqlOf } from "../platform/store";', ...(mikro ? ['import { scopedRows } from "./entities";'] : [])),
    [/new (\w+)Repository\((\w+), (\w+)\)/g, "new $1Repository(ambientWork($2, $3))", true],
    [/(\n  _events: DomainEventDispatcher,[\s\S]*?\{\n)([\s\S]*?)\n\}/, (_, head, body) => `${head}  const work = ambientWork(db, _events);\n  return work.run(async (handle) => {\n${body
      .replace("await db.select", `await sqlOf<${orm}>(handle).select`)
      .replace("db.createQueryBuilder", "scopedRows(handle, work.caller).createQueryBuilder")
      .replace(/Scope\(\)/, "Scope(work.caller)")}\n  });\n}`],
  );
}

/** The registry read of the tenant switch, given the caller's home principal. */
function rewriteBoot() {
  const path = join(to, "host/boot.ts");
  writeFileSync(path, readFileSync(path, "utf8")
    .replace(/orgScope\(\)/, 'orgScope(principalScope(requireCurrentUser(), requireCurrentUser().operatingTenant))')
    .replace(/db\.fork\(\)\.findOne\(OrgRow/, "scopedRows(db, principalScope(requireCurrentUser(), requireCurrentUser().operatingTenant)).findOne(OrgRow")
    .replace(/import \{ OrgRow \} from/, "import { OrgRow, scopedRows } from")
    .replace(/^((?:\/\/[^\n]*\n)*)/, '$1import { principalScope } from "../platform/store";\nimport { requireCurrentUser } from "../platform/auth/middleware";\n'));
}

// ── repositories ────────────────────────────────────────────────────────────
const contexts = {};
for (const dir of readdirSync(to, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== "node_modules")) {
  const found = readdirSync(join(to, dir.name)).filter((f) => f.endsWith(".repository.ts")).map((f) => f.replace(".repository.ts", ""));
  if (found.length) contexts[dir.name] = found;
}
/** An event-sourced save: append and raise in one transaction of the work. */
function eventSourcedSave(text) {
  return text.replace(/  async save\(aggregate: \w+\): Promise<void> \{\n[\s\S]*?_streamVersion[\s\S]*?\n  \}\n/, (save) => {
    const raise = `await work.raise(raisedBy(work.caller, pending${save.includes("aggregate.tenantId") ? ", aggregate.tenantId" : ""}));`;
    return save
      .replace("    let dispatchAfterCommit = pending;\n    const origin = currentEventOrigin();\n", "")
      .replace(/stamp(Insert\w+)\((\{[^}]*\})\)/, "stamp$1($2, this.work.caller)")
      .replace(/await this\.db\.transaction\(async \(tx\) => \{\n( *)await tx(\.insert[^\n]*)\n[^\n]*\n/, (_, i, insert) => `await this.work.transaction(async (work) => {\n${i}await work.run((db) => sqlOf<Db>(db)${insert.replace(";", "")});\n${i}${raise}\n`)
      // MikroORM: the rows are built first and written on the transaction's handle.
      .replace("    const em = this.em.fork({ keepTransactionContext: true });\n", "    const rows: BooksEventRow[] = [];\n")
      .replace("em.persist(r);", "rows.push(r);")
      .replace("await em.flush();", `await this.work.transaction(async (work) => {\n          await work.run((db) => scopedRows(db, work.caller).persist(rows).flush());\n          ${raise}\n        });`)
      .replace(/    const dispatchAll = [\s\S]*?\n    \} else \{[\s\S]*?\n    \}\n/, "")
      .replace(/    for \(const event of pending\) \{\n      requestLog[\s\S]*?\n    \}\n/, "");
  });
}
for (const [ctx, aggs] of Object.entries(contexts)) {
  if (!mikro && existsSync(join(to, `${ctx}/read-scopes.ts`)))
    edit(
      `${ctx}/read-scopes.ts`,
      imports('import type { SignedIn } from "../platform/auth/callers";'),
      [/import \{ requireCurrentUser \}[^\n]*\n/, ""],
      [/Scope\(use: ScopeUse = \{\}\)/g, "Scope(caller: SignedIn, use: ScopeUse = {})"],
      ["requireCurrentUser().operatingTenant", "(caller.tenant ?? \"\")", true],
      ["requireCurrentUser()", "caller.user", true],
    );
  for (const agg of aggs) {
    const A = upper(agg);
    const path = `${ctx}/${agg}.repository.ts`;
    edit(
      path,
      imports(
        `import { ${mikro ? "" : "type "}SignedIn${mikro ? "" : ""}, raisedBy } from "../platform/auth/callers";`.replace("{ SignedIn", "{ type SignedIn"),
        'import { sqlOf } from "../platform/store";',
        'import { type HandedWork, own, type Work } from "../platform/work";',
        ...(mikro ? ['import { scopedRows } from "../host/entities";'] : []),
      ),
      // The constructor takes the work and nothing else.
      [/  private readonly (?:db|em): \w+;\n  private readonly events[\s\S]*?\n  \}\n/, "  private readonly work: Work<SignedIn>;\n  constructor(work: Work<SignedIn>) {\n    this.work = work;\n  }\n"],
      [/import type \{ DomainEventDispatcher \}[^\n]*\n/, ""],
      [/import \{ runInRowTenant \}[^\n]*\n/, "", true],
      [/$/, `\n/** ${A}'s rows, as \`work\`'s caller may see and write them. */\nexport function open${A}s(work: HandedWork<SignedIn>): ${A}Repository {\n  return new ${A}Repository(own(work));\n}\n`],
      ...(mikro ? [] : [[/Scope\(\{/g, "Scope(this.work.caller, {", true], [/(\w+Scope)\(\)/g, "$1(this.work.caller)", true]]),
      [/(stamp(?:Insert|Update)\w+)\((\{[^}]*\}|rootRow|data)\)/g, "$1($2, this.work.caller)", true],
    );
    let text = eventSourcedSave(readFileSync(join(to, path), "utf8"))
      .replace(/const currentUser = requireCurrentUser\(\);/g, "const currentUser = this.work.caller.user;")
      .replace(/requireCurrentUser\(\)/g, "this.work.caller.user")
      .replace(/import \{ requireCurrentUser \}[^\n]*\n|import \{\n(?:  (?:requireCurrentUser|runInRowTenant|currentEventOrigin),\n)+\} from "\.\.\/platform\/auth\/middleware";\n/g, "");
    // A MikroORM document save hands its events on after its transaction, so a
    // durable one is not recorded with the row.  Give it the common shape first.
    if (mikro) text = text.replace(/  async save\((aggregate: \w+, expectedVersion\?: number)\): Promise<void> \{\n    let savedVersion([\s\S]*?)\n    \}\);\n([\s\S]*?)\n    for \(const event of aggregate\.pullEvents\(\)\) \{[\s\S]*?\n    \}/, (_, args, inner, tail) => `  async save(${args}): Promise<void> {\n    const pendingEvents = aggregate.pullEvents();\n    let dispatchAfterCommit = pendingEvents;\n    let savedVersion${inner}\n      dispatchAfterCommit = (await runInRowTenant(aggregate.tenantId, async () => this.events.recordDurable?.(pendingEvents, em))) ?? pendingEvents;\n    });\n${tail}`);
    // `save` opens its transaction on the work, and raises inside it.
    text = text.replace(
      /  async save\(([\s\S]*?)\): Promise<void> \{\n([\s\S]*?)\n  \}\n/,
      (all, args, body) => {
        if (!body.includes("pullEvents") || !body.includes("recordDurable")) return all;
        const rowTenant = body.match(/runInRowTenant\((aggregate\.\w+)/)?.[1];
        const next = body
          .replace(/    let dispatchAfterCommit = pendingEvents;\n/, "")
          .replace(/ *dispatchAfterCommit = [^\n]*\n/, "")
          .replace(/\n+    for \(const event of dispatchAfterCommit\) \{[\s\S]*?\n    \}/, "")
          .replace(/await this\.db\.transaction\(async \(tx\) => \{([\s\S]*?)\n    \}\);/, (_, b) =>
            `await this.work.transaction(async (work) => {\n    await work.run(async (db) => {\n      const tx = sqlOf<Db>(db);${b}\n    });\n      await work.raise(raisedBy(work.caller, pendingEvents${rowTenant ? `, ${rowTenant}` : ""}));\n    });`)
          .replace(/await this\.em\.fork\(\{ keepTransactionContext: true \}\)\.transactional\(async \(em\) => \{([\s\S]*?)\n    \}\);/, (_, b) =>
            `await this.work.transaction(async (work) => {\n    await work.run(async (db) => {\n      const em = scopedRows(db, work.caller);${b}\n    });\n      await work.raise(raisedBy(work.caller, pendingEvents${rowTenant ? `, ${rowTenant}` : ""}));\n    });`);
        return `  async save(${args}): Promise<void> {\n${next}\n  }\n`;
      },
    );
    // Every other method runs its statements through `work.run`.
    text = text.replace(
      /  (private )?async (\w+)\(([\s\S]*?)\): Promise<([\s\S]*?)> \{\n([\s\S]*?)\n  \}\n/g,
      (all, hidden, name, args, ret, body) => {
        if (!/this\.(db|em)\b/.test(body)) return all;
        const handle = mikro ? "" : "      const conn = sqlOf<Db>(db);\n";
        const inner = body
          .replaceAll("this.db", "conn")
          .replaceAll("this.em.fork({ keepTransactionContext: true })", "scopedRows(db, this.work.caller)")
          .replaceAll("this.em.fork()", "scopedRows(db, this.work.caller)");
        return `  ${hidden ?? ""}${name}(${args}): Promise<${ret}> {\n    return this.work.run(async (db) => {\n${handle}${inner}\n    });\n  }\n`;
      },
    );
    if (/this\.(db|em|events)\b/.test(text)) throw new Error(`${path}: a statement still uses the old handle`);
    writeFileSync(join(to, path), text);
  }
}
if (mikro)
  edit(
    "host/entities.ts",
    imports('import type { SignedIn } from "../platform/auth/callers";', 'import { type Db, sqlOf } from "../platform/store";', 'import type { EntityManager } from "@mikro-orm/postgresql";'),
    [/import \{ requireCurrentUser \}[^\n]*\n/, ""],
    ["cond: () => (", "cond: ({ caller }: Within) => ("],
    ["requireCurrentUser().operatingTenant", "(caller.tenant ?? \"\")"],
    ["requireCurrentUser()", "caller.user"],
    [/$/, `
interface Within { caller: SignedIn }

/** The handle a repository reads through: its own identity map, with the
 *  caller every row filter asks for.  A handle that was not opened here has no
 *  caller, and a filtered read on it throws. */
export function scopedRows(db: Db, caller: SignedIn): EntityManager {
  const em = sqlOf<EntityManager>(db).fork({ keepTransactionContext: true });
  for (const filter of ["tenancy", "tenantOwned"]) em.setFilterParams(filter, { caller });
  return em;
}
`],
  );

// The first step ends here: each place that opened a repository hands it the
// ambient work.
if (bridge) {
  projections();
  const routes = readdirSync(to).filter((d) => existsSync(join(to, d, "routes.ts"))).map((d) => `${d}/routes.ts`);
  for (const path of [...Object.keys(contexts).map((c) => `${c}/dispatch.ts`), ...routes, "host/app.ts", "host/seed.ts", "host/workflows.ts"])
    if (existsSync(join(to, path)) && /new \w+Repository\(\w+, \w+\)/.test(readFileSync(join(to, path), "utf8"))) edit(
      path,
      imports('import { ambientWork } from "../platform/auth/ambient-work";'),
      [/new (\w+)Repository\((\w+), (\w+)\)/g, "new $1Repository(ambientWork($2, $3))"],
    );
  // What the filter helpers' other readers pass.
  rewriteBoot();
  process.exit(0);
}

// The buffering dispatcher goes: a transaction holds its own events back.
edit("host/events.ts", [/\n\/\*\*\n \* Pluggable boundary[\s\S]*$/, "\n"], [/import \{ AsyncLocalStorage \}[^\n]*\n/, ""]);

// ── bodies: handlers, workflows, reactors, routes ───────────────────────────
const opened = Object.values(contexts).flat();
const bodies = (text) => {
  // One name, `work`, is the only way to a store: each use opens it.
  for (const agg of opened) {
    const list = `${agg}s`;
    if (!new RegExp(`const ${list} = new ${upper(agg)}Repository\\(`).test(text)) continue;
    text = text
      .replace(new RegExp(` *const ${list} = new ${upper(agg)}Repository\\([^\\n]*\\);\\n`, "g"), "")
      .replace(new RegExp(`(?<![\\w."'/])${list}\\.(?=\\w+\\()`, "g"), `open${upper(agg)}s(work).`);
  }
  return text
    .replace(new RegExp(`\\(\\n?\\s*db: ${HANDLE_RE.replace(/[<>]/g, "\\$&")},\\s*events: DomainEventDispatcher,\\s*`, "g"), "(work: Work<SignedIn>, ")
    .replace(/, __currentUser\?: import\("[^"]*"\)\.User/g, "")
    .replace(/__currentUser as import\("[^"]*"\)\.User/g, "work.caller.user")
    .replace(/ *const __deferred = deferredDispatcher\(events\);\n/g, "")
    .replace(/ *await __deferred\.flush\(\);\n/g, "")
    .replace(/\bdb\.transaction(?:al)?\(async \(tx\) => \{/g, "work.transaction(async (work) => {")
    .replace(/(dispatch\w+)\((?:tx|db), (?:__deferred|events), /g, "$1(work, ")
    .replace(/runInOrg\(/g, "inTenant(work, ")
    .replace(/runAsPrincipal\(/g, "asPrincipal(work, ")
    .replace(/async \(currentUser\) => \{\n( *)void currentUser;/g, "async (work) => {\n$1const currentUser = work.caller.user;\n$1void currentUser;")
    .replace(/^( *)\}, (?:tx|db)\);$/gm, "$1});")
    .replace(/const workflowEvents: Events\.DomainEvent\[\] = \[\];/g, "const raised: Raised[] = [];")
    .replace(/workflowEvents\.push\(raiseInFrame<Events\.DomainEvent>\((.*)\)\);/g, "raised.push(...raisedBy<Events.DomainEvent>(work.caller, [$1]));")
    .replace(/workflowEvents\.push\((.*)\);/g, "raised.push(...raisedBy<Events.DomainEvent>(work.caller, [$1]));")
    .replace(/workflowEvents\.splice\([^\n]*\);/g, "await work.raise(raised);")
    .replace(/ *for \(const ev of workflowEvents\)[^\n]*\n/g, "");
};
const rewrite = (path, f) => writeFileSync(join(to, path), f(readFileSync(join(to, path), "utf8")));
const AUTH = (names, up = "..") => `import { ${names} } from "${up}/platform/auth/callers";`;

for (const [ctx, aggs] of Object.entries(contexts)) {
  rewrite(`${ctx}/dispatch.ts`, bodies);
  edit(
    `${ctx}/dispatch.ts`,
    imports(AUTH("asPrincipal, inTenant, type SignedIn"), 'import type { Work } from "../platform/work";'),
    ...aggs.map((a) => [`import { ${upper(a)}Repository }`, `import { open${upper(a)}s }`]),
    [/import \{ deferredDispatcher \}[^\n]*\n/, ""],
    [/import type \{ DomainEventDispatcher \}[^\n]*\n/, ""],
    [/import \{\n  runAsPrincipal,\n  runInOrg,\n\}[^\n]*\n/, "", true],
    [/import type \{ (?:NodePgDatabase|EntityManager) \}[^\n]*\n|import type \* as schema[^\n]*\n/g, ""],
  );
  edit(
    `${ctx}/bus.ts`,
    imports(AUTH("type SignedIn"), 'import type { Work } from "../platform/work";'),
    ["(db: Db, events: DomainEventDispatcher, request: R, currentUser?: import(\"../platform/auth/user-types\").User)", "(work: Work<SignedIn>, request: R)"],
    [/\(db, events, bus\.record(?:, currentUser)?\)/g, "(work, bus.record)"],
    [/type Db = [^\n]*\n|import type \{ DomainEventDispatcher \}[^\n]*\n|import type \{ (?:NodePgDatabase|EntityManager) \}[^\n]*\n|import type \* as schema[^\n]*\n/g, ""],
  );
}

rewrite("core-api/routes.ts", (text) =>
  bodies(
    text
      // The hand-written handler: its repositories are opened on the transaction,
      // and its events are raised in it.
      .replace(/repositories: \{ ([^\n]*) \},/, (_, r) => `work,\n            repositories: { ${r.replace(/new (\w+)Repository\(tx, __deferred\)/g, "open$1s(work)")} },`)
      .replace(/workflowEvents\.push\(event\);/, "raised.push(...raisedBy(work.caller, [event]));")
      .replace(/(          __span\.setStatus\(\{ code: SpanStatusCode\.OK \}\);)/, "          await work.raise(raised);\n$1"),
  )
    .replace(/\(work, (\w+), \(httpCtx as[^\n]*?\)\.get\("currentUser"\)/g, "(work, $1")
    .replace(/\(work, (\w+), currentUser\)/g, "(work, $1)")
    .replace(/ *const currentUser = \(httpCtx as[^\n]*\n/g, "      const currentUser = work.caller.user;\n")
    .replace(/(async \(httpCtx\) => \{\n)/g, "$1      const work = requestWork(httpCtx);\n"),
);
edit(
  "core-api/routes.ts",
  imports(AUTH("raisedBy, requestWork"), 'import type { Raised } from "../platform/work";'),
  [/coreApiRoutes\([^)]*\)/, "coreApiRoutes()"],
  ...opened.map((a) => [`import { ${upper(a)}Repository }`, `import { open${upper(a)}s }`]),
  [/import \{[^}]*?deferredDispatcher[^}]*\} from[^\n]*\n|import type \{ (?:NodePgDatabase|EntityManager) \}[^\n]*\n|import (?:type )?\* as schema[^\n]*\n/g, ""],
);
for (const f of ["org", "order", "note", "deadLetter"])
  edit(`core-api/${f}.routes.ts`, [/Routes\(_repo: \w+\)/, "Routes()"], [/import type \{ \w+Repository \}[^\n]*\n/, ""]);

edit(
  "sales/import-order-handler-contract.ts",
  imports('import type { SignedIn } from "../platform/auth/callers";', 'import type { HandedWork } from "../platform/work";'),
  ["  currentUser?: User;", "  /** Whose rows, and which transaction: pass it to the generated functions. */\n  work: HandedWork<SignedIn>;\n  currentUser?: User;"],
);

// ── host/workflows.ts: bodies, the dispatcher, the outbox ───────────────────
rewrite("host/workflows.ts", (text) => {
  // The relay's own transactions are the platform's, not a body's.
  const relay = text.indexOf("export function startOutboxRelay");
  text = (bodies(text.slice(0, relay)) + text.slice(relay))
    .replace(/(async \(httpCtx\) => \{\n)/g, "$1      const work = requestWork(httpCtx);\n")
    .replace(/ *const currentUser = \(httpCtx as[^\n]*\n/g, "      const currentUser = work.caller.user;\n")
    .replace(/workflowsRoutes\([\s\S]*?\): OpenAPIHono/, "workflowsRoutes(): OpenAPIHono")
    // A reactor claims its delivery and runs in one transaction of its work.
    .replace(/  await db\.transaction(?:al)?\(async \(__tx\) => \{\n(?:    const __db = [^\n]*\n)?/g, "  await work.transaction(async (work) => {\n")
    .replace(/const __claimed = await __(?:db|tx)\.execute\(sql`insert into "d"\.__inbox[^`]*\$\{("[^"]*")\}, \$\{__eventId\}[^`]*`\);\n( *)if \(__claimed\.rows\.length === 0\) return;/g, "if (!(await claimed(work, $1, __eventId))) return;")
    .replace(/const __claimed = await __tx\.execute\("insert into[^\n]*\[("[^"]*"), __eventId\]\);\n( *)if \(__claimed\.length === 0\) return;/g, "if (!(await claimed(work, $1, __eventId))) return;")
    .replace(/Apply\(__(?:db|tx), __deferred, e\)/g, "Apply(work, e)")
    .replace(/ *if \(!\(await crossOrgAllowed\([^\n]*\n/g, "");
  // The dispatcher: each listener is an entry, so it opens its own work.
  text = text.replace(/export interface InProcessDispatchOptions \{[\s\S]*?(?=function reviveRelayed)/, (block) => {
    const cases = [...block.matchAll(/case "(\w+)": \{[\s\S]*?runReactor\(opts, "(\w+)"[^\n]*\n/g)].map(([lines, event, fn]) => ({
      event, fn, destination: lines.match(/__destination === ("[^"]*")/)?.[1], shared: lines.includes("orglessOrigin"),
    }));
    return `/** Run \`handler\`; on the request path a failure is logged, not thrown. */
async function runReactor(isolate: boolean, handler: string, event: { type: string }, run: () => Promise<void>): Promise<void> {
  if (!isolate) return run();
  try {
    await run();
  } catch (err) {
    const event_id = (event as { __eventId?: string }).__eventId ?? randomUUID();
    requestLog().error({ event: "reactor_failed", handler, event_type: event.type, event_id, error: err instanceof Error ? err.message : String(err) });
  }
}

/** Every listener of an event, each opened as the system of the event's tenant. */
async function react(db: Db, raised: Raised, delivery: Delivery, isolate: boolean): Promise<void> {
  const origin = raised.origin as EventOrigin | null;
  const event = raised.event as Events.DomainEvent & { __destination?: string };
  const opened = (from: EventOrigin | null, why: string, body: (work: Work<SignedIn>) => Promise<void>) =>
    logFrame(from?.causedBy ?? null, () => withWork(db, reactionTo(from, why), delivery, body));
  switch (event.type) {
${cases.map((c) => `    case "${c.event}":\n      ${c.destination ? `if (event.__destination === undefined || event.__destination === ${c.destination}) ` : ""}await runReactor(isolate, "${c.fn}", event, () => opened(${c.shared ? "orglessOrigin(origin)" : "origin"}, "${c.event} starts ${c.fn}", (work) => ${c.fn}(work, event)));\n      break;`).join("\n")}
    default:
      break;
  }
}

/** Claim a delivery for its consumer, in the transaction that handles it. */
function claimed(work: Work<SignedIn>, consumer: string, eventId: string): Promise<boolean> {
  return work.run(async (db) => {
${mikro
  ? `    const rows = await sqlOf<EntityManager>(db).execute("insert into \\"d\\".__inbox (consumer, event_id, received_at) values (?, ?, now()) on conflict do nothing returning event_id", [consumer, eventId]);\n    return rows.length > 0;`
  : `    const claim = await sqlOf<${HANDLE}>(db).execute(sql\`insert into "d".__inbox (consumer, event_id, received_at) values (\${consumer}, \${eventId}, now()) on conflict do nothing returning event_id\`);\n    return claim.rows.length > 0;`}
  });
}

`;
  });
  // The outbox takes each event's own origin.
  text = text
    .replace(/export function createOutboxDispatcher\([\s\S]*?\n\}\n/, () => `/** The app's delivery over \`db\`: durable events go to the outbox with their cause,
 *  the rest to their listeners and to the browsers after the commit. */
export function appDelivery(db: Db, isolate: boolean): Delivery {
  const delivery: Delivery = {
    async record(raised, tx) {
      const durable = raised.filter((r) => DURABLE_EVENT_TYPES.has(r.event.type));
${mikro
  ? `      const em = sqlOf<EntityManager>(tx).fork({ keepTransactionContext: true });
      for (const { event, origin } of durable)
        await em.insert(LoomOutboxRow, { id: randomUUID(), occurredAt: new Date(), type: event.type, payload: { ...event, __origin: origin }, dispatchedAt: null, attempts: 0, deadAt: null });`
  : `      const rows = durable.flatMap(deliveryRowsOf);
      if (rows.length > 0) await sqlOf<${HANDLE}>(tx).insert(schema.outbox).values(rows);`}
      return raised.filter((r) => !DURABLE_EVENT_TYPES.has(r.event.type));
    },
    deliver: (raised) => realtimeTee(raised, () => react(db, raised, delivery, isolate)),
    failed({ event }, error) {
      // The relay runs the whole delivery again; a request's listeners log.
      if (!isolate) throw error;
      requestLog().error({ event: "event_delivery_failed", event_type: event.type, error: error instanceof Error ? error.message : String(error) });
    },
  };
  return delivery;
}
`)
    .replace(/function deliveryRowsOf\(event: Events\.DomainEvent\) \{/, "function deliveryRowsOf(raised: Raised) {\n  const event = raised.event as Events.DomainEvent;")
    .replace(/const origin = \((\[[^\]]*\])\.includes\(event\.type\) \? orglessOrigin\(raisedOrigin\(event\)\) : raisedOrigin\(event\)\);/, "const from = raised.origin as EventOrigin | null;\n  const origin = $1.includes(event.type) ? orglessOrigin(from) : from;")
    .replace(/  (?:chain|inner): [^\n]*\n(?=  opts:)/, "")
    .replace(/  const chainOver = [^\n]*\n/, "")
    .replace(/await runAsEventOrigin\(origin, \(\) =>\n *(?:chainOver\(sp as unknown as Handle\)|inner)\.dispatch\((\{ \.\.\.reviveRelayed[^\n]*?\}) as unknown as Events\.DomainEvent\),\n *\);/,
      (_, e) => `await appDelivery(${mikro ? "db" : "sp"}, false).deliver({ event: ${e} as unknown as Events.DomainEvent, origin: origin ?? null });`);
  return text;
});
edit(
  "host/workflows.ts",
  imports(
    AUTH("inTenant, logFrame, raisedBy, reactionTo, requestWork, type SignedIn"),
    'import { type Db, sqlOf } from "../platform/store";',
    'import { type Delivery, type Raised, withWork, type Work } from "../platform/work";',
    'import { type EventOrigin, orglessOrigin } from "../platform/auth/middleware";',
    'import { realtimeTee } from "./realtime";',
    ...(mikro ? [] : ['import { NodePgDatabase as _ } from "drizzle-orm/node-postgres";'].slice(1)),
  ),
  [/import \{[^}]*\} from "\.\.\/platform\/auth\/middleware";\n(?=import|const|export)/g, (m) => (m.includes("orglessOrigin }") ? m : "")],
  [/import \{\n  deferredDispatcher,\n  type DomainEventDispatcher,\n\}[^\n]*\n/, ""],
  [/import \{ OrgRepository \}/, "import { openOrgs }"],
);

// ── host: realtime, boot, app, keys, seeds, timers ──────────────────────────
edit(
  "host/realtime.ts",
  imports('import type { EventOrigin } from "../platform/auth/middleware";', 'import type { Raised } from "../platform/work";'),
  [/import type \{ DomainEventDispatcher \}[^\n]*\n|import \{ requestContext \}[^\n]*\n/g, ""],
  [/\/\*\* The writing request's tenant[\s\S]*?\n\}\n/, ""],
  ["publishRealtime(event: Events.DomainEvent): void", "publishRealtime(event: Events.DomainEvent, origin: EventOrigin | null): void"],
  ["const tenant = ambientTenant();", "const tenant = origin?.tenant ?? undefined;"],
  [/\/\*\* Dispatcher decorator[\s\S]*?\n\}\n(?=\n\/\*\* The SSE)/, `/** Hand a raised event to its listeners (\`next\`) and to the SSE wire.  A relayed
 *  delivery streams once per message, after its listener succeeded. */
export async function realtimeTee(raised: Raised, next: () => Promise<void>): Promise<void> {
  const origin = raised.origin as EventOrigin | null;
  const { __destination: destination, __frame: frame, ...plain } = raised.event as Events.DomainEvent & {
    __destination?: string;
    __frame?: boolean;
  };
  if (destination === undefined) publishRealtime(raised.event as Events.DomainEvent, origin);
  await next();
  if (destination !== undefined && frame === true) publishRealtime(plain as Events.DomainEvent, origin);
}
`],
);
edit(
  "host/app.ts",
  imports('import { requestCaller } from "../platform/auth/callers";', 'import { withWork } from "../platform/work";', 'import type { Delivery } from "../platform/work";'),
  [/  events: DomainEventDispatcher = [^\n]*\n/, "  delivery: Delivery = appDelivery(db, true),\n"],
  [/import \{\n  createInProcessDispatcher,\n  createOutboxDispatcher,\n/, "import {\n  appDelivery,\n"],
  [/import \{ \w+Repository \}[^\n]*\n/g, ""],
  [/import \{ type DomainEventDispatcher \}[^\n]*\n/, ""],
  ["  realtimeTee,\n", ""],
  [/\w+Routes\((?:db, events|new \w+\(db, events\))\)/g, (m) => m.replace(/\(.*/, "()")],
  ['  app.use("*", idempotencyKeys(db));\n', `  // One request is one entry: its work ends with it.  The key store may replace
  // it by one over the transaction the stored answer commits in.
  app.use("*", (c, next) =>
    withWork(db, requestCaller(c), delivery, async (work) => {
      c.set("work" as never, work as never);
      await next();
    }),
  );
  app.use("*", idempotencyKeys(db));
`],
);
// MikroORM's `getConnection()` leaves the transaction of the handle; its own
// `execute` stays in it.
if (mikro) edit("platform/idempotency.store.ts", ["conn.getConnection().execute(", "conn.execute("]);
edit(
  "host/idempotency.ts",
  imports('import type { Anyone } from "../platform/auth/callers";', 'import type { Work } from "../platform/work";'),
  [/    try \{\n      await next\(\);[\s\S]*?await keys\.answer\([^\n]*\n/, `    // The answer commits with the effect it answers for: the route runs on the
    // work of this transaction, and a 5xx rolls both back.
    const work = (c as unknown as { get(k: "work"): Work<Anyone> }).get("work");
    try {
      await work.transaction(async (tx) => {
        c.set("work" as never, tx as never);
        await next();
        const res = c.res;
        if (res.status >= 500) throw new Unanswered();
        const body = res.body === null ? null : await res.clone().text();
        await tx.run((handle) =>
          openRequestKeys(handle, systemScope("request keys")).answer(scope, key, res.status, res.headers.get("content-type"), body),
        );
      });
    } catch (err) {
      await keys.release(scope, key);
      if (!(err instanceof Unanswered)) throw err;
    }
`],
  [/export function idempotencyKeys/, "/** A 5xx: nothing is kept, and the key is free for a retry. */\nclass Unanswered extends Error {}\n\nexport function idempotencyKeys"],
);
edit(
  "host/seed.ts",
  imports('import { reactionTo } from "../platform/auth/callers";', 'import { withWork } from "../platform/work";'),
  [/import \{ NoopDomainEventDispatcher \}[^\n]*\n/, ""],
  ["import { OrgRepository }", "import { openOrgs }"],
  [/  const orgRepo = [^\n]*\n((?:  await orgRepo[^\n]*\n)+)/, (_, rows) =>
    `  // The system, in no tenant.  What a seed creates raises nothing.\n  const quiet = { record: async () => [], deliver: async () => {}, failed: () => {} };\n  await withWork(db, reactionTo(null, "seed Directory/default"), quiet, async (work) => {\n${rows.replaceAll("orgRepo", "openOrgs(work)").replace(/^/gm, "  ").trimEnd()}\n  });\n`],
);
edit(
  "host/scheduler.ts",
  imports('import type { Delivery } from "../platform/work";'),
  [/import type \{ DomainEventDispatcher \}[^\n]*\n/, ""],
  ["  events: DomainEventDispatcher,\n", "  delivery: Delivery,\n"],
  // A tick is raised by the clock: durable ones are recorded, the rest delivered.
  ["(event) => events.dispatch(event),", "async (event) => {\n        for (const raised of await delivery.record([{ event, origin: null }], db)) await delivery.deliver(raised);\n      },"],
);
rewrite("host/boot.ts", (text) =>
  text
    .replace(/  \/\/ What a reactor raises goes out[\s\S]*?(?=  const stop(?:Outbox|Relay|Inbox|Timer))/, (block) => {
      if (!block.includes("createApp(")) throw new Error("boot: no createApp");
      return "  const app = createApp(db, appDelivery(db, true));\n";
    })
    .replace(/startOutboxRelay\(db, [^\n]*\);/, "startOutboxRelay(db);")
    .replace(/startTimerScheduler\(db, [\w.]+/, "startTimerScheduler(db, appDelivery(db, false)")
    .replace(/  createInProcessDispatcher,\n  createOutboxDispatcher,\n/, "  appDelivery,\n")
    .replace(/import \{ realtimeTee \}[^\n]*\n|import type \{ DomainEventDispatcher \}[^\n]*\n/g, "")
    .replace(/canRead\(org(?:, handle)?\) \{/, "canRead(home, org) {")
    .replace(/\(\(handle \?\? db\) as typeof db\)/, "db")
    .replace(/orgScope\(\)/, 'orgScope(principalScope(home, home.operatingTenant))')
    .replace(/db\.fork\(\)\.findOne\(OrgRow/, "scopedRows(db, principalScope(home, home.operatingTenant)).findOne(OrgRow")
    .replace(/import \{ OrgRow \} from/, "import { OrgRow, scopedRows } from")
    .replace(/^((?:\/\/[^\n]*\n)*)/, '$1import { principalScope } from "../platform/store";\n'),
);
