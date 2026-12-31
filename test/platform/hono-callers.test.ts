// `platform/auth/callers.ts` (`auth-callers.ts`): who a body runs for, as a value.
// A request's half runs in every booted app; the rest no generated entry calls yet, so
// it is compiled here for each shape of model and run against the kit, with lookups that
// write down which caller they were asked as, and beside the ambient functions that a
// generated entry calls.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { TsOutputMap } from "../../src/generator/typescript/ts-output.js";
import { systemHasCrossOrgEmits } from "../../src/ir/plan/cross-org-emit.js";
import { servicePrincipals, usesWithUser } from "../../src/ir/plan/service-principals.js";
import { deployableView } from "../../src/ir/util/tenancy-view.js";
import { emitWorkFiles } from "../../src/platform/hono/shared/ambient-work.js";
import { emitAuthFiles } from "../../src/platform/hono/shared/auth-emit.js";
import { systemForEmission } from "../../src/system/deployable-view.js";
import { errorsIn } from "../_helpers/generated-tsc.js";
import { generateSystemFilesAndLoom } from "../_helpers/index.js";

const CALLERS = "platform/auth/callers.ts";
const BRIDGE = "platform/ambient-work.ts";
const ERRORS = "kernel/errors.ts";
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** The node project of a corpus fixture, with the caller module beside it, as a
 *  deployable of the contexts `hosted` gets it. */
async function project(fixture: string, hosted?: string[]): Promise<Map<string, string>> {
  const source = readFileSync(join("test/fixtures/corpus", `${fixture}.ddd`), "utf8");
  const { files, loom } = await generateSystemFilesAndLoom(
    source.replaceAll("__PLATFORM__", "node"),
  );
  const sys = loom.systems[0]!;
  const deployable = sys.deployables.find((d) => d.platform === "node")!;
  const app = new Map(
    [...files]
      .filter(([p]) => p.startsWith(`${deployable.name}/`))
      .map(([p, text]) => [p.slice(deployable.name.length + 1), text]),
  );
  const auth = new TsOutputMap("callers");
  // The system as this deployable's tenancy sees it, which is what its emitter gets.
  const seen = systemForEmission(deployableView(sys, deployable), deployable);
  const refusesInBlocks = app.get(ERRORS)!.includes("function withoutParams");
  emitAuthFiles(
    seen,
    auth,
    hosted ?? deployable.contextNames,
    [],
    [],
    undefined,
    [],
    [],
    [],
    true,
    refusesInBlocks,
  );
  emitWorkFiles(auth, {
    signIn: true,
    several: false,
    reacts: true,
    crossTenant: systemHasCrossOrgEmits(seen),
    principals: usesWithUser(seen) || servicePrincipals(seen).length > 0,
    sentFromMember: "sentFrom",
  });
  for (const [p, text] of auth) app.set(p, text);
  return app;
}

// biome-ignore lint/suspicious/noExplicitAny: a module compiled at run time has no type here.
type Loaded = any;

/** Run the project's caller module.  The logger is replaced: it needs a package. */
async function load(app: Map<string, string>): Promise<Loaded> {
  const dir = mkdtempSync(join(process.cwd(), "node_modules", ".loom-callers-"));
  dirs.push(dir);
  const written = new Set<string>();
  const write = (path: string): void => {
    if (written.has(path)) return;
    written.add(path);
    const text =
      path === "platform/obs/log.ts"
        ? "export const lines = [];\nconst at = (line) => lines.push(line);\nexport const baseLogger = { info: at, warn: at, error: at, debug: at, child: () => baseLogger };\n"
        : app.get(path)!;
    const js = ts
      .transpileModule(text, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      })
      .outputText.replace(/(from\s+")(\.[^"]+)(")/g, (_all, a: string, spec: string, b: string) => {
        write(`${join(dirname(path), spec).replace(/\.js$/, "")}.ts`);
        return `${a}${spec.replace(/\.js$/, "")}.mjs${b}`;
      });
    const to = join(dir, path.replace(/\.ts$/, ".mjs"));
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, js);
  };
  write(CALLERS);
  write(BRIDGE);
  const at = (path: string) => import(/* @vite-ignore */ pathToFileURL(join(dir, path)).href);
  return {
    // First, because its two `with` blocks have the names of the caller module's.
    ...(await at("platform/ambient-work.mjs")),
    ...(await at("platform/auth/callers.mjs")),
    ...(await at("platform/store.mjs")),
    requestContext: (await at("platform/obs/als.mjs")).requestContext,
    principalCopy: (await at("platform/auth/principal-copy.mjs")).principalCopy,
    systemPrincipalFor: (await at("platform/auth/middleware.mjs")).systemPrincipalFor,
    /** What generated apps still run: the caller in the ambient frame. */
    ambient: await at("platform/auth/middleware.mjs"),
    lines: (await at("platform/obs/log.mjs")).lines,
  };
}

/** A `work` as far as this module uses one: a caller, and `as`. */
const workOf = (caller: unknown): { caller: Loaded; as(c: unknown): Loaded } => ({
  caller,
  as: (next) => workOf(next),
});
const at = { site: "Bill" };
const Paid = { type: "Paid" };

describe("the caller module compiles", () => {
  // Every arm of the plan: no tenancy member beside the claim, closed tenants, partners,
  // a service principal and a cause, membership roles, token roles.
  it.each([
    "tenant-with",
    "tenant-closed",
    "tenant-links",
    "service-principal",
    "support-cause",
    "tenant-membership",
    "tenant-source",
    "tenant-source-path",
    "principal-read-filter",
  ])("in %s", async (fixture) => {
    const app = await project(fixture);
    // Node's own types are not loaded here.
    expect(errorsIn(app, [CALLERS, BRIDGE]).filter((e) => !e.includes("'node:crypto'"))).toEqual(
      [],
    );
  });
});

it("the bridge compiles in an app without a sign-in", () => {
  const app = new TsOutputMap("bridge");
  emitWorkFiles(app, {
    signIn: false,
    crossTenant: false,
    several: false,
    principals: false,
    reacts: true,
    sentFromMember: "sentFrom",
  });
  app.set(
    "platform/obs/als.ts",
    "export declare const requestLog: () => { info(line: object): void };\n",
  );
  app.set(
    "platform/wire.ts",
    "export interface AnswerContext { readonly req: { readonly path: string } }\n",
  );
  // What a module on the bridge writes, and a repository: the events it raises for nobody.
  app.set(
    "sales/dispatch.ts",
    `import { ambientWork } from "../platform/ambient-work";
import { raisedBy } from "../platform/auth/callers";
export async function save(events: { type: "Paid" }[]) {
  const work = ambientWork({ transaction: null }, { dispatch: async (_: { type: "Paid" }) => {} });
  await work.raise(raisedBy(work.caller, events, undefined, { aggregate: "Order", id: "7" }));
}
`,
  );
  expect(errorsIn(app, [BRIDGE, CALLERS, "sales/dispatch.ts"])).toEqual([]);
});

describe("a caller", async () => {
  const m = await load(await project("tenant-with"));
  const user = (id: string, tenant: string) => ({
    id,
    tenantId: tenant,
    operatingTenant: tenant,
    role: "admin",
  });
  m.bindCallerLookups({ stateOf: async () => "open" });
  const ann = () => workOf(m.principalScope(user("ann", "acme"), "acme"));
  const enter = (work: unknown, org: string) =>
    m.inTenant(work, org, at, async (inner: Loaded) => inner);
  const sent = (caller: unknown, row?: string) => m.raisedBy(caller, [Paid], row)[0].origin;

  it("of a request is its user in the tenant in use, or nobody", () => {
    const c = (u: unknown) => ({ get: () => u });
    const abroad = { ...user("ann", "acme"), operatingTenant: "globex" };
    expect(m.requestCaller(c(abroad))).toMatchObject({ kind: "principal", tenant: "globex" });
    expect(m.requestCaller(c({ ...abroad, operatingTenant: null })).tenant).toBeNull();
    expect(m.requestCaller(c(undefined))).toEqual({ kind: "anonymous" });
    // Nobody gets the request's work too: what they may not do, the stores refuse.
    const nobodys = workOf(m.anonymousScope());
    expect(m.requestWork(c(nobodys))).toBe(nobodys);
    expect(() => m.requestWork(c(undefined))).toThrow(/no work is open/);
  });

  it("who enters another tenant stays the same user, there", async () => {
    const { caller } = await enter(ann(), "globex");
    expect(caller).toMatchObject({
      kind: "principal",
      tenant: "globex",
      enteredFrom: "acme",
      user: { id: "ann", tenantId: "globex", operatingTenant: "globex" },
    });
    expect(m.lines.at(-1)).toMatchObject({ event: "tenant-override", value: "globex" });
  });

  it("keeps their home tenant on record wherever they work", async () => {
    // The history of the tenant they entered hides them by it.
    const homeOf = (caller: Loaded) => m.principalCopy(caller.user).homeTenant;
    const there = await enter(ann(), "globex");
    expect(homeOf(there.caller)).toBe("acme");
    expect(homeOf((await enter(there, "initech")).caller)).toBe("acme");
  });

  it("raises in its own tenant with the user on the event", () => {
    expect(sent(ann().caller)).toMatchObject({ tenant: "acme", causedBy: "ann" });
    // A new row names no tenant until its insert stamps it.
    expect(sent(ann().caller, "")).toMatchObject({ tenant: "acme", causedBy: "ann" });
  });

  const crossed = (from: string, to: string) => ({
    tenant: to,
    causedBy: null,
    actor: null,
    cause: null,
    sentFrom: from,
  });

  it("raises in a tenant it entered for the tenant it came from, without the user", async () => {
    const { caller } = await enter(ann(), "globex");
    expect(sent(caller)).toEqual(crossed("acme", "globex"));
    expect(sent(caller, "globex")).toEqual(crossed("acme", "globex"));
  });

  it("raises on a third tenant's row for the tenant it works in", async () => {
    const { caller } = await enter(ann(), "globex");
    expect(sent(ann().caller, "initech")).toEqual(crossed("acme", "initech"));
    expect(sent(caller, "initech")).toEqual(crossed("globex", "initech"));
    // Back on a row of the tenant it came from: still a crossing.
    expect(sent(caller, "acme")).toEqual(crossed("globex", "acme"));
  });

  it("raises an event every tenant shares in none", () => {
    expect(m.sharedBy(ann().caller, [Paid])[0].origin).toMatchObject({
      tenant: null,
      causedBy: "ann",
    });
  });

  it("of a reaction is the system in the event's tenant, and passes its cause on", async () => {
    const reaction = m.reactionTo(sent(ann().caller), "Paid starts Bill");
    expect(reaction).toMatchObject({ kind: "reaction", tenant: "acme", why: "Paid starts Bill" });
    expect(reaction.user).toMatchObject({ isSystem: true, causedBy: "ann", tenantId: "acme" });
    expect(m.actorOf(reaction)).toBe("ann");
    expect(sent(reaction)).toMatchObject({ tenant: "acme", causedBy: "ann" });
    const there = await enter(workOf(reaction), "globex");
    expect(there.caller).toMatchObject({ kind: "reaction", tenant: "globex" });
    expect(there.caller.user.isSystem).toBe(true);
    // A timer's tick has no tenant; the one it enters is no crossing.
    const tick = m.reactionTo(null, "every night");
    expect([tick.tenant, tick.user.tenantId]).toEqual([null, null]);
    expect(sent((await enter(workOf(tick), "globex")).caller)).toMatchObject({ tenant: "globex" });
  });

  it("without a tenant stamps no row", () => {
    expect(m.stampedTenant(ann().caller, "no")).toBe("acme");
    expect(() => m.stampedTenant(m.reactionTo(null, "tick"), "no organization")).toThrow(
      "no organization",
    );
  });
});

describe("another principal", async () => {
  const m = await load(await project("service-principal"));
  const { systemPrincipalFor } = m;
  const run = (work: unknown, who: unknown) =>
    m.asPrincipal(work, who, at, async (inner: Loaded) => inner.caller);
  const cause = { id: "ann" };

  it("is the service principal, in the same tenant, entered from the same one", async () => {
    const system = systemPrincipalFor({ tenant: "acme", causedBy: "ann", cause });
    const caller = await run(workOf(m.reactionScope(system, "acme", "x", "globex")), {
      service: "Janitor",
    });
    expect(caller).toMatchObject({ kind: "principal", tenant: "acme", enteredFrom: "globex" });
    expect(caller.user.isSystem).toBe(false);
    expect(caller.user.id).not.toBe("");
    expect(caller.user.id).not.toBeNull();
  });

  it("raises for whoever it works for: the user who asked, or nobody", async () => {
    const janitor = async (origin: unknown) => {
      const work = workOf(m.reactionScope(systemPrincipalFor(origin), "acme", "x"));
      return m.raisedBy(await run(work, { service: "Janitor" }), [Paid])[0].origin;
    };
    expect(await janitor({ tenant: "acme", causedBy: "ann", cause })).toMatchObject({
      tenant: "acme",
      causedBy: "ann",
      cause,
    });
    // A timer's tick: the service principal is not the cause of its own work.
    expect(await janitor({ tenant: "acme", causedBy: null })).toMatchObject({
      causedBy: null,
      cause: null,
    });
    const asked = m.callerOf({ id: "cleo", tenantId: "acme", role: "clerk", permissions: [] });
    const [{ origin }] = m.raisedBy(await run(workOf(asked), { service: "Janitor" }), [Paid]);
    expect(origin).toMatchObject({ causedBy: "cleo", cause: { id: "cleo" } });
  });

  it("is the cause, or nobody with any right when there is none", async () => {
    const of = (causedBy: string | null) =>
      run(
        workOf(m.reactionScope(systemPrincipalFor({ tenant: "acme", causedBy }), "acme", "x")),
        "cause",
      );
    expect((await of("ann")).user).toMatchObject({ id: "ann", isSystem: false });
    const visiting = {
      tenant: "acme",
      causedBy: "sam",
      cause: { id: "sam", homeTenant: "support" },
    };
    const sam = await run(
      workOf(m.reactionScope(systemPrincipalFor(visiting), "acme", "x")),
      "cause",
    );
    expect(m.principalCopy(sam.user)).toMatchObject({ id: "sam", homeTenant: "support" });
    expect((await of(null)).user).toMatchObject({ id: null, isSystem: false });
  });
});

describe("a refusal in a block that works as somebody else", async () => {
  const app = await project("refusal-params-in-blocks");
  const m = await load(app);
  const { DomainError } = await import(
    pathToFileURL(join(dirs.at(-1)!, ERRORS.replace(/\.ts$/, ".mjs"))).href
  );
  const refuse = async (): Promise<never> => {
    throw new DomainError("too dear", "invariant", "Sales.dear", "", { price: "5000.00" });
  };
  const work = workOf(m.principalScope({ id: "ann", tenantId: "acme" }, "acme"));
  m.ambient.bindTenantStates(async () => "open");
  m.bindCallerLookups({ stateOf: async () => "open" });
  const params = (run: Promise<unknown>): Promise<unknown> =>
    run.then(
      () => "ran",
      (err: Loaded) => [err instanceof DomainError, err.message, err.params],
    );

  it("leaves it without the values its rule read, through either entry", async () => {
    expect(await params(m.inTenant(work, "globex", at, refuse))).toEqual([
      true,
      "too dear",
      undefined,
    ]);
    expect(await params(m.ambient.runInOrg("globex", at, refuse))).toEqual([
      true,
      "too dear",
      undefined,
    ]);
    expect(await params(refuse())).toEqual([true, "too dear", { price: "5000.00" }]);
  });

  it("leaves it without them when the body throws before it returns a promise", async () => {
    const now = (): never => {
      throw new DomainError("too dear", "invariant", "Sales.dear", "", { price: "5000.00" });
    };
    for (const enter of [
      () => m.inTenant(work, "globex", at, now),
      () => m.ambient.runInOrg("globex", at, now),
    ])
      expect(await params(enter())).toEqual([true, "too dear", undefined]);
  });

  it("leaves a block of a service principal without them, and one of the cause with them", async () => {
    const as = (principal: unknown): Promise<unknown>[] => [
      params(m.asPrincipal(work, principal, at, refuse)),
      params(m.ambient.runAsPrincipal(principal, at, refuse)),
    ];
    for (const got of as({ service: "Booker" }))
      expect(await got).toEqual([true, "too dear", undefined]);
    for (const got of as("cause"))
      expect(await got).toEqual([true, "too dear", { price: "5000.00" }]);
  });

  it("is of the one class whose instances carry values", () => {
    // `withoutParams` clears a `DomainError`, a subclass of it included.
    const classes = app
      .get(ERRORS)!
      .split(/^export class /m)
      .slice(1);
    const carrying = classes.filter((c) => /^\s*(readonly )?params\b/m.test(c));
    expect(carrying.map((c) => c.split(" {")[0])).toEqual(["DomainError extends Error"]);
  });
});

describe("what a frame looks up", () => {
  it("is a tenant that is closed or not there, before anything runs", async () => {
    const m = await load(await project("tenant-closed"));
    const work = workOf(m.principalScope({ id: "ann" }, "acme"));
    const enter = () => m.inTenant(work, "globex", at, async () => "ran");
    await expect(enter()).rejects.toThrow("lookups are not bound");
    for (const state of ["closed", "unknown"]) {
      const stateOf = async (_w: unknown, org: string) => (org === "globex" ? state : "open");
      m.bindCallerLookups({ stateOf });
      await expect(enter(), state).rejects.toThrow("Forbidden: the tenant cannot be entered");
    }
    m.bindCallerLookups({ stateOf: async () => "open" });
    await expect(enter()).resolves.toBe("ran");
  });

  it("gives no role in a tenant whose memberships another deployable keeps", async () => {
    const m = await load(await project("membership-second-database", ["Board"]));
    m.bindCallerLookups({});
    const work = workOf(m.callerOf({ id: "ann", tenantId: "acme", role: "admin" }));
    const role = (enter: (body: (w: Loaded) => Promise<unknown>) => Promise<unknown>) =>
      enter(async (w) => w.caller.user.role);
    expect(await role((body) => m.inTenant(work, "globex", at, body))).toBeNull();
  });

  it("is the partner row of the receiving tenant, asked in that tenant", async () => {
    const m = await load(await project("tenant-links"));
    const asked: unknown[] = [];
    let partner = true;
    m.bindCallerLookups({
      stateOf: async () => "open",
      isPartner: async ({ caller }: Loaded, from: string) => {
        asked.push([caller.tenant, from]);
        return partner;
      },
    });
    const home = workOf(m.principalScope({ id: "ann" }, "acme"));
    const there = workOf(m.principalScope({ id: "ann" }, "globex", "acme"));
    expect(await m.mayRaise(home, "Paid")).toBe(true);
    expect(await m.mayRaise(home, "Paid", "acme")).toBe(true);
    expect(asked).toEqual([]);
    expect(await m.mayRaise(there, "Paid")).toBe(true);
    expect(await m.mayRaise(home, "Paid", "globex")).toBe(true);
    expect(await m.mayRaise(there, "Paid", "initech")).toBe(true);
    expect(asked).toEqual([
      ["globex", "acme"],
      ["globex", "acme"],
      ["initech", "globex"],
    ]);
    expect(m.lines.at(-1)).toMatchObject({ event: "cross_org_emit", causedBy: "ann" });
    partner = false;
    expect(await m.mayRaise(there, "Paid")).toBe(false);
  });

  it("is the role of a cause, and the registry's rule when they hold none", async () => {
    const m = await load(await project("support-cause"));
    const asked: unknown[] = [];
    let role: string | null = "clerk";
    let admits = true;
    m.bindCallerLookups({
      roleIn: async ({ caller }: Loaded, id: string) => {
        asked.push(["role", caller.tenant, id]);
        return role;
      },
      admits: async ({ caller }: Loaded, org: string) => {
        asked.push(["admits", caller.tenant, caller.user.id, org]);
        return admits;
      },
    });
    const copy = { id: "sam", homeTenant: "support", permissions: ["shop.ordersArchive"] };
    const system = m.systemPrincipalFor({ tenant: "acme", causedBy: "sam", cause: copy });
    const asCause = () =>
      m.asPrincipal(
        workOf(m.reactionScope(system, "acme", "x")),
        "cause",
        at,
        async (w: Loaded) => w.caller.user,
      );
    expect(await asCause()).toMatchObject({ role: "clerk", permissions: ["shop.ordersRead"] });
    role = null;
    expect(await asCause()).toMatchObject({ role: null, permissions: ["shop.ordersArchive"] });
    expect(asked).toEqual([
      ["role", "acme", "sam"],
      ["role", "acme", "sam"],
      ["admits", "support", "sam", "acme"],
    ]);
    admits = false;
    await expect(asCause()).rejects.toThrow("no longer admitted");
  });
});

// `createApp` binds the lookups to the stores.
describe("what the app binds the lookups to", () => {
  /** The bound lookups of a fixture's app, over stores that write down what they are asked. */
  const bound = async (fixture: string) => {
    const app = (await project(fixture)).get("host/app.ts")!;
    const [, members] = /\n {2}bindCallerLookups\((\{[\s\S]*?\n {2}\})\);/.exec(app)!;
    const asked: unknown[] = [];
    const answers =
      (name: string, answer: unknown) =>
      (db: unknown, by: Loaded, ...rest: unknown[]) => {
        asked.push([name, db, by.tenant, ...rest]);
        return answer;
      };
    const text = ts.transpile(`const bound = ${members};`, { target: ts.ScriptTarget.ES2022 });
    const lookups = new Function(
      ...["activeRole", "isPartner", "openOrgs", "systemScope", "orgReadable"],
      `${text}\nreturn bound;`,
    )(
      answers("role", "clerk"),
      answers("partner", true),
      (db: unknown) => ({
        stateOf: (org: string) => {
          asked.push(["state", db, org]);
          return "open";
        },
      }),
      () => "system",
      "the registry's read",
    );
    return { lookups, asked };
  };
  /** A `work` whose handle names the database it is on. */
  const on = (tenant: string | null, database = "the body's"): Loaded => ({
    caller: { tenant },
    on: (name: string) => on(tenant, name),
    run: async (read: (db: unknown) => unknown) => read(database),
  });

  it("is the transaction of the body, as its caller", async () => {
    const { lookups, asked } = await bound("tenant-with-role");
    expect(await lookups.roleIn(on("globex"), "ann")).toBe("clerk");
    expect(await lookups.stateOf(on("acme"), "globex")).toBe("open");
    // Who works in no tenant holds no role: nothing is asked.
    expect(await lookups.roleIn(on(null), "ann")).toBeNull();
    expect(asked).toEqual([
      ["role", "the body's", "globex", "ann", "globex"],
      ["state", "the body's", "globex"],
    ]);
  });

  it("is the database that keeps the rows, in an app with several", async () => {
    const { lookups, asked } = await bound("membership-second-database");
    await lookups.roleIn(on("globex"), "ann");
    await lookups.stateOf(on("acme"), "globex");
    expect(await lookups.isPartner(on("globex"), "acme")).toBe(true);
    expect(asked).toEqual([
      ["role", "d_reg", "globex", "ann", "globex"],
      ["state", "d_reg", "globex"],
      ["partner", "d_reg", "globex", "acme"],
    ]);
  });

  it("is the registry's own read for a cause without a role", async () => {
    expect((await bound("support-cause")).lookups.admits).toBe("the registry's read");
  });
});

// Until an entry opens a `work`, generated apps run the ambient functions of the
// middleware, and a rule that changes there has to change here.  Both walk the same
// blocks, and must agree on who runs and on what an event carries.
const DRIFT =
  "`platform/auth/middleware.ts` (auth-emit.ts) and `platform/auth/callers.ts` " +
  "(src/platform/hono/shared/auth-callers.ts) disagree: change the rule in both";

describe("the ambient functions and this module agree", async () => {
  const m = await load(await project("service-principal"));
  const { ambient } = m;
  type Block = { in: string } | { as: "cause" | { service: string } };
  type Seen = {
    user: unknown;
    copy: unknown;
    origin: unknown;
    elsewhere: unknown;
    logged: unknown;
  };

  /** The user as a body reads it, without the copy a system user carries along. */
  const seen = (user: Loaded, origin: unknown, elsewhere: unknown): Seen => ({
    user: { ...user },
    copy: m.principalCopy(user),
    origin,
    elsewhere,
    logged: m.requestContext()?.actorId,
  });

  const now = async (blocks: readonly Block[]): Promise<Seen> => {
    const [next, ...rest] = blocks;
    if (next === undefined) {
      let elsewhere: unknown;
      await ambient.runInRowTenant("initech", async () => {
        const { isSystem, causedBy, sentFrom, causeCopy } = ambient.requireCurrentUser();
        elsewhere = { isSystem, causedBy, sentFrom, causeCopy };
      });
      return seen(ambient.requireCurrentUser(), ambient.currentEventOrigin(), elsewhere);
    }
    return "in" in next
      ? ambient.runInOrg(next.in, at, () => now(rest))
      : ambient.runAsPrincipal(next.as, at, () => now(rest));
  };
  const here = async (work: Loaded, blocks: readonly Block[]): Promise<Seen> => {
    const [next, ...rest] = blocks;
    if (next === undefined) {
      const [{ origin }] = m.raisedBy(work.caller, [Paid], "initech");
      const { isSystem, causedBy, sentFrom, causeCopy } = m.reactionTo(origin, "x").user;
      const elsewhere = { isSystem, causedBy, sentFrom, causeCopy };
      return seen(work.caller.user, m.originOf(work.caller), elsewhere);
    }
    return "in" in next
      ? m.inTenant(work, next.in, at, (w: Loaded) => here(w, rest))
      : m.asPrincipal(work, next.as, at, (w: Loaded) => here(w, rest));
  };

  const claims = { id: "ann", tenantId: "acme", role: "admin", permissions: ["sales.archive"] };
  const event = {
    tenant: "acme",
    causedBy: "sam",
    actor: null,
    cause: { id: "sam", homeTenant: "support" },
  };
  const janitor = { as: { service: "Janitor" } } as const;
  const cause = { as: "cause" } as const;
  const walks: [string, readonly Block[]][] = [
    ["its own tenant", []],
    ["another tenant", [{ in: "globex" }]],
    ["the tenant it is in", [{ in: "acme" }]],
    ["a third tenant from the second", [{ in: "globex" }, { in: "hooli" }]],
    ["home again", [{ in: "globex" }, { in: "acme" }]],
    ["a service principal", [janitor]],
    ["the cause", [cause]],
    ["a service principal in another tenant", [{ in: "globex" }, janitor]],
    ["the cause in another tenant", [{ in: "globex" }, cause]],
    ["another tenant as a service principal", [janitor, { in: "globex" }]],
    ["another tenant as the cause", [cause, { in: "globex" }]],
  ];

  it.each(walks)("a request in %s", async (_name, blocks) => {
    const user = await ambient.runAsUser(claims, async () => ambient.requireCurrentUser());
    const work = workOf(m.requestCaller({ get: () => user }));
    expect(await m.logFrame(user.id, () => here(work, blocks)), DRIFT).toEqual(
      await ambient.runAsUser(claims, () => now(blocks)),
    );
  });

  // The cause's record says where they worked: in the event's tenant, or in another.
  it.each(walks)("a reaction in %s", async (_name, blocks) => {
    for (const operatingTenant of [undefined, "acme", "globex"]) {
      const from = { ...event, cause: { ...event.cause, operatingTenant } };
      const work = workOf(m.reactionTo(from, "Paid starts Bill"));
      // The entry opens the log frame, as `runAsEventOrigin` does.
      expect(await m.logFrame(from.causedBy, () => here(work, blocks)), DRIFT).toEqual(
        await ambient.runAsEventOrigin(from, () => now(blocks)),
      );
    }
  });

  // Code with no `work` yet opens a converted repository through the bridge.  What the
  // repository raises has to reach the listeners as today's save sends it.
  const bridged = async (rowTenant: string | undefined, blocks: readonly Block[]) => {
    const heard = { today: [] as unknown[], bridge: [] as unknown[] };
    const carried: unknown[] = [];
    const listener = (into: unknown[]) => {
      const note = () => {
        const { currentUser, actorId, correlationId } = m.requestContext();
        const { causeCopy, ...user } = currentUser;
        into.push({
          user,
          causeCopy,
          actorId,
          correlationId,
          origin: ambient.currentEventOrigin(),
        });
      };
      return {
        dispatch: async () => note(),
        // Stored with the origin it is handed, whatever frame it is written in.
        recordDurable: async (
          events: readonly { type: string }[],
          _tx: unknown,
          { tenant, causedBy, cause, sentFrom }: Loaded,
        ) => {
          into.push({ origin: { tenant, causedBy, cause, sentFrom } });
          return events.filter((e) => e.type !== "Kept");
        },
      };
    };
    const events = [Paid, { type: "Kept" }];
    const leaf = async (): Promise<void> => {
      const today = listener(heard.today);
      const row = rowTenant ?? "";
      const rest = await ambient.runInRowTenant(row, () =>
        today.recordDurable(events, undefined, ambient.currentEventOrigin()),
      );
      for (const _ of rest) await ambient.runInRowTenant(row, () => today.dispatch());
      const db = { transaction: (body: (tx: unknown) => unknown) => body(db) };
      await m.ambientWork(db, listener(heard.bridge)).transaction(async (work: Loaded) => {
        const raised = m.raisedBy(work.caller, events, rowTenant);
        // Today's dispatcher reads the frame, not this value, so it is compared itself.
        const { tenant, causedBy, cause, sentFrom } = raised[0].origin;
        carried.push({ tenant, causedBy, cause, sentFrom });
        const { currentUser, actorId } = m.requestContext();
        expect(m.stampedBy(work.caller)).toEqual({ currentUser, actorId });
        await work.raise(raised);
      });
    };
    const walk = ([next, ...rest]: readonly Block[]): Promise<void> => {
      if (next === undefined) return leaf();
      return "in" in next
        ? ambient.runInOrg(next.in, at, () => walk(rest))
        : ambient.runAsPrincipal(next.as, at, () => walk(rest));
    };
    return { heard, carried, walk: () => walk(blocks) };
  };

  it.each(walks)("the bridge delivers in %s as today", async (_name, blocks) => {
    for (const rowTenant of [undefined, "acme", "globex", "initech"])
      for (const enter of [
        (body: () => Promise<void>) => ambient.runAsUser(claims, body),
        (body: () => Promise<void>) => ambient.runAsEventOrigin(event, body),
      ]) {
        const { heard, carried, walk } = await bridged(rowTenant, blocks);
        await enter(walk);
        expect(heard.today).toHaveLength(2);
        const { tenant, causedBy, cause, sentFrom } = (heard.today[0] as Loaded).origin;
        expect(carried, `row of ${rowTenant ?? "no tenant"}`).toEqual([
          { tenant, causedBy, cause, sentFrom },
        ]);
        // A frame opened for another tenant has a correlation id of its own.
        const own = heard.today.slice(1).map((h) => (h as { correlationId: string }).correlationId);
        const got = heard.bridge
          .slice(1)
          .map((h) => (h as { correlationId: string }).correlationId);
        if (new Set([...own, ...got]).size > 1) {
          for (const h of [...heard.today.slice(1), ...heard.bridge.slice(1)])
            (h as { correlationId?: string }).correlationId = undefined;
        }
        expect(heard.bridge, `row of ${rowTenant ?? "no tenant"}`).toEqual(heard.today);
      }
  });

  it("the bridge logs what it delivers, with the row it was raised on", async () => {
    const db = { transaction: (body: (tx: unknown) => unknown) => body(db) };
    await ambient.runAsUser(claims, async () => {
      const work = m.ambientWork(db, { dispatch: async () => {} });
      await work.raise(m.raisedBy(work.caller, [Paid], undefined, { aggregate: "Bill", id: "7" }));
      expect(m.lines.at(-1)).toMatchObject({
        event: "event_dispatched",
        event_type: "Paid",
        aggregate: "Bill",
        id: "7",
      });
    });
  });

  it("the bridge has a caller where there is none", async () => {
    const db = { transaction: null };
    const work = m.ambientWork(db, { dispatch: async () => {} });
    expect(work.caller).toEqual({ kind: "anonymous" });
    expect(m.stampedBy(work.caller)).toEqual({ currentUser: null, actorId: null });
    const nobody = await m.logFrame(null, async () => work.caller);
    expect(nobody).toEqual({ kind: "anonymous" });
    expect(() => m.stampedTenant(nobody, "no organization")).toThrow("no organization");
  });
});

// Both read before a block opens.  They must ask the same question as the same caller,
// and go on from the answer in the same way.
describe("the ambient functions and this module look up the same", () => {
  type Block = { in: string } | { as: "cause" | { service: string } };
  /** Who holds which role where, which tenants may be entered, whom the registry's rules
   *  admit, and which tenant has which partner. */
  interface World {
    readonly roles?: Readonly<Record<string, string>>;
    readonly closed?: readonly string[];
    readonly admitted?: readonly string[];
    readonly partners?: Readonly<Record<string, string>>;
  }
  const outcome = (run: Promise<unknown>): Promise<unknown> =>
    run.then(
      (answer) => ({ answer }),
      (err: Loaded) => ({ refused: err.name, says: err.message, params: err.params }),
    );

  /** What each of the two asked, and what came of it, along `blocks`. */
  const both = async (m: Loaded, world: World, origin: unknown, blocks: readonly Block[]) => {
    const { ambient } = m;
    const role = (user: string, org: string) => world.roles?.[`${user}@${org}`] ?? null;
    const state = (org: string) => (world.closed?.includes(org) ? "closed" : "open");
    const admits = (org: string) => world.admitted?.includes(org) ?? false;
    const partner = (org: string, from: string) => world.partners?.[org] === from;
    const who = (user: Loaded) => ({ ...user, causeCopy: undefined });
    const today: unknown[] = [];
    const here: unknown[] = [];
    const works = (user: Loaded) => m.callerOf(user).tenant;
    ambient.bindTenantStates(async (org: string) => {
      today.push(["state", org]);
      return state(org);
    });
    // Bound by the middleware an app with memberships has.
    if (ambient.membershipRoleMiddleware !== undefined)
      ambient.bindOrgRoleLookup(async (asking: Loaded, user: string, org: string) => {
        today.push(["role", who(asking), works(asking), user]);
        return role(user, org);
      });
    ambient.registerOrgRegistry?.({
      canRead: async (asking: Loaded, org: string) => {
        today.push(["admits", who(asking), works(asking), org]);
        return admits(org);
      },
    });
    ambient.bindPartnerRows?.({
      names: async (asking: Loaded, from: string) => {
        today.push(["partner", who(asking), works(asking), from]);
        return partner(works(asking), from);
      },
      reading: (_work: unknown, read: (handle: unknown) => unknown) => read(undefined),
    });
    m.bindCallerLookups({
      stateOf: async (_work: Loaded, org: string) => {
        here.push(["state", org]);
        return state(org);
      },
      roleIn: async ({ caller }: Loaded, user: string) => {
        here.push(["role", who(caller.user), caller.tenant, user]);
        return role(user, caller.tenant);
      },
      admits: async ({ caller }: Loaded, org: string) => {
        here.push(["admits", who(caller.user), caller.tenant, org]);
        return admits(org);
      },
      isPartner: async ({ caller }: Loaded, from: string) => {
        here.push(["partner", who(caller.user), caller.tenant, from]);
        return partner(caller.tenant, from);
      },
    });
    /** At the innermost block: who it is, and whether an event may go out from here, or
     *  be raised by an operation in each of these tenants. */
    const INTO = ["acme", "globex", "initech"];
    const now = async ([next, ...rest]: readonly Block[]): Promise<unknown> => {
      if (next !== undefined)
        return "in" in next
          ? ambient.runInOrg(next.in, at, () => now(rest))
          : ambient.runAsPrincipal(next.as, at, () => now(rest));
      const user = { ...ambient.requireCurrentUser() };
      if (ambient.crossOrgAllowed === undefined) return { user };
      const may = [await ambient.crossOrgAllowed({}, "Paid")];
      for (const org of INTO)
        may.push(await ambient.crossOrgRaiseAllowed(ambient.raiseInOrg(org, { ...Paid }), {}));
      return { user, may };
    };
    const then = async (work: Loaded, [next, ...rest]: readonly Block[]): Promise<unknown> => {
      if (next !== undefined)
        return "in" in next
          ? m.inTenant(work, next.in, at, (w: Loaded) => then(w, rest))
          : m.asPrincipal(work, next.as, at, (w: Loaded) => then(w, rest));
      const user = { ...work.caller.user };
      if (ambient.crossOrgAllowed === undefined) return { user };
      const may = [await m.mayRaise(work, "Paid")];
      for (const org of INTO) may.push(await m.mayRaise(work, "Paid", org));
      return { user, may };
    };
    const reaction = m.reactionTo(origin, "Paid starts Bill");
    return {
      today: [
        await outcome(ambient.runAsEventOrigin(origin, () => now(blocks))),
        await outcome(ambient.runAsUser(claims, () => now(blocks))),
        today,
      ],
      here: [
        await outcome(then(workOf(reaction), blocks)),
        await outcome(
          then(
            workOf(
              m.callerOf(await ambient.runAsUser(claims, async () => ambient.requireCurrentUser())),
            ),
            blocks,
          ),
        ),
        here,
      ],
    };
  };

  const claims = { id: "ann", tenantId: "acme", role: "admin", permissions: ["shop.ordersRead"] };
  const copy = { id: "sam", homeTenant: "support", permissions: ["shop.ordersArchive"] };
  const event = { tenant: "acme", causedBy: "sam", actor: null, cause: copy };
  const cause = { as: "cause" } as const;
  const paths: readonly (readonly Block[])[] = [
    [],
    [{ in: "globex" }],
    [{ in: "globex" }, { in: "initech" }],
    [{ in: "globex" }, { in: "acme" }],
    [cause],
    [{ in: "globex" }, cause],
    [cause, { in: "globex" }],
  ];
  const worlds: readonly World[] = [
    {},
    { roles: { "ann@globex": "clerk", "sam@acme": "clerk", "sam@globex": "admin" } },
    { admitted: ["acme"] },
    { closed: ["globex"] },
    { partners: { globex: "acme" } },
    { partners: { globex: "acme", initech: "globex", acme: "globex" }, closed: ["initech"] },
  ];

  it.each([
    ["roles, a cause and the registry's rules", "support-cause", paths],
    [
      "roles in tenants that may be closed",
      "tenant-with-role",
      paths.filter((p) => !p.includes(cause)),
    ],
    ["partners", "tenant-links", paths.filter((p) => !p.includes(cause))],
  ])("%s", async (_name, fixture, walked) => {
    const m = await load(await project(fixture));
    let asked = 0;
    for (const world of worlds)
      for (const origin of [event, { ...event, cause: null }, { ...event, tenant: null }, null])
        for (const blocks of walked) {
          const { today, here } = await both(m, world, origin, blocks);
          expect(here, `${DRIFT}: ${JSON.stringify({ world, origin, blocks })}`).toEqual(today);
          asked += (here[2] as unknown[]).length;
        }
    // A pair that asks nothing agrees on nothing.
    expect(asked).toBeGreaterThan(50);
  });
});
