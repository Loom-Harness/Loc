// `platform/auth/callers.ts` (`auth-callers.ts`): who a body runs for, as a value.
// It is compiled here for each shape of model and run against the kit, with lookups that
// write down which caller they were asked as; the corpus runs it over real rows.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { renderTestWork } from "../../src/generator/typescript/emit/test-work.js";
import { TsOutputMap } from "../../src/generator/typescript/ts-output.js";
import { deployableView } from "../../src/ir/util/tenancy-view.js";
import { emitAuthFiles } from "../../src/platform/hono/shared/auth-emit.js";
import { emitWorkFiles } from "../../src/platform/hono/shared/work-files.js";
import { systemForEmission } from "../../src/system/deployable-view.js";
import { errorsIn } from "../_helpers/generated-tsc.js";
import { generateSystemFilesAndLoom } from "../_helpers/index.js";

const CALLERS = "platform/auth/callers.ts";
const TEST_WORK = "test/work.ts";
const ERRORS = "kernel/errors.ts";
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** The node project of a corpus fixture, with the caller module beside it, as a
 *  deployable of the contexts `hosted` gets it.  `edit` changes the model first. */
async function project(
  fixture: string,
  hosted?: string[],
  edit = (model: string): string => model,
): Promise<Map<string, string>> {
  const source = edit(readFileSync(join("test/fixtures/corpus", `${fixture}.ddd`), "utf8"));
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
    rowsSecured: false,
    reacts: true,
  });
  auth.set(TEST_WORK, renderTestWork({ signIn: true, several: false }));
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
  write(TEST_WORK);
  const at = (path: string) => import(/* @vite-ignore */ pathToFileURL(join(dir, path)).href);
  return {
    ...(await at("test/work.mjs")),
    ...(await at("platform/delivery.mjs")),
    ...(await at("platform/auth/callers.mjs")),
    ...(await at("platform/store.mjs")),
    ...(await at("platform/obs/als.mjs")),
    principalCopy: (await at("platform/auth/principal-copy.mjs")).principalCopy,
    systemPrincipalFor: (await at("platform/auth/middleware.mjs")).systemPrincipalFor,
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
    expect(errorsIn(app, [CALLERS, TEST_WORK]).filter((e) => !e.includes("'node:crypto'"))).toEqual(
      [],
    );
  });
});

it("the entry of a generated test compiles in an app without a sign-in", () => {
  const app = new TsOutputMap("test work");
  emitWorkFiles(app, {
    signIn: false,
    several: false,
    rowsSecured: false,
    reacts: true,
  });
  app.set(TEST_WORK, renderTestWork({ signIn: false, several: false }));
  app.set(
    "platform/obs/als.ts",
    "export declare const requestLog: () => { info(line: object): void };\n",
  );
  app.set(
    "platform/wire.ts",
    "export interface AnswerContext { readonly req: { readonly path: string } }\n",
  );
  // What a generated test writes, and a repository: the events it raises for nobody.
  app.set(
    "sales/order.test.ts",
    `import { testing } from "../test/work";
import { raisedBy } from "../platform/auth/callers";
export const save = (events: { type: "Paid" }[]) =>
  testing({ transaction: null }, { dispatch: async (_: { type: "Paid" }) => {} }, (work) =>
    work.raise(raisedBy(work.caller, events, undefined, { aggregate: "Order", id: "7" })),
  );
`,
  );
  expect(errorsIn(app, [TEST_WORK, CALLERS, "sales/order.test.ts"])).toEqual([]);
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
      beganIn: "acme",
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
    expect(caller).toMatchObject({ kind: "principal", tenant: "acme", beganIn: "globex" });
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
  m.bindCallerLookups({ stateOf: async () => "open" });
  const params = (run: Promise<unknown>): Promise<unknown> =>
    run.then(
      () => "ran",
      (err: Loaded) => [err instanceof DomainError, err.message, err.params],
    );

  it("leaves it without the values its rule read", async () => {
    expect(await params(m.inTenant(work, "globex", at, refuse))).toEqual([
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
    expect(await params(m.inTenant(work, "globex", at, now))).toEqual([
      true,
      "too dear",
      undefined,
    ]);
  });

  it("leaves a block of a service principal without them, and one of the cause with them", async () => {
    const as = (principal: unknown) => params(m.asPrincipal(work, principal, at, refuse));
    expect(await as({ service: "Booker" })).toEqual([true, "too dear", undefined]);
    expect(await as("cause")).toEqual([true, "too dear", { price: "5000.00" }]);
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
      // An operation's own block too goes from where the entry began.
      ["initech", "acme"],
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

// `createApp` and a generated test bind the lookups to the stores.
describe("what the app binds the lookups to", () => {
  /** The bound lookups of a fixture's app, over stores that write down what they are asked. */
  const bound = async (fixture: string) => {
    const app = (await project(fixture)).get("platform/caller-lookups.ts")!;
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

type Block = { in: string } | { as: "cause" | { service: string } };
const janitor = { as: { service: "Janitor" } } as const;
const cause = { as: "cause" } as const;

/** Run `body` in `blocks`, one inside the other. */
async function within<T>(
  m: Loaded,
  work: Loaded,
  [next, ...rest]: readonly Block[],
  body: (work: Loaded) => Promise<T>,
): Promise<T> {
  if (next === undefined) return body(work);
  const inner = (w: Loaded) => within(m, w, rest, body);
  return "in" in next
    ? m.inTenant(work, next.in, at, inner)
    : m.asPrincipal(work, next.as, at, inner);
}

/** `id/role[permissions]`, `*` for the system. */
const named = (user: Loaded): string =>
  `${user.isSystem ? "*" : (user.id ?? "nobody")}/${user.role || "-"}[${user.permissions}]`;

// Who a body is, and what its events carry, in every nesting of blocks.
describe("a body in blocks", async () => {
  const m = await load(await project("service-principal"));
  m.bindCallerLookups?.({ stateOf: async () => "open" });

  /** Who it is, where it works and has its home, who the log names, what an event it raises
   *  carries, and what the reaction to one it raises on a row of `initech` carries on. */
  const seen = async (work: Loaded, actor: string | null, blocks: readonly Block[]) =>
    m.runInOwnContext(actor, () =>
      within(m, work, blocks, async ({ caller }) => {
        const carried = (o: Loaded) =>
          `${o.tenant} cause ${o.causedBy ?? "-"}/${o.cause?.id ?? "-"} from ${o.sentFrom ?? "-"}`;
        const there = m.reactionTo(m.raisedBy(caller, [Paid], "initech")[0].origin, "x");
        return [
          `${named(caller.user)} in ${caller.tenant}, of ${m.principalCopy(caller.user).homeTenant}`,
          `log ${m.requestContext().actorId ?? "-"}`,
          `event ${carried(m.originOf(caller))}`,
          `then ${carried(m.originOf(there))}`,
        ].join("; ");
      }),
    );

  const claims = {
    id: "ann",
    tenantId: "acme",
    operatingTenant: "acme",
    role: "admin",
    permissions: ["sales.archive"],
  };
  const event = {
    tenant: "acme",
    causedBy: "sam",
    actor: null,
    cause: { id: "sam", homeTenant: "support" },
  };
  const walks: Readonly<Record<string, readonly Block[]>> = {
    "its own tenant": [],
    "another tenant": [{ in: "globex" }],
    "the tenant it is in": [{ in: "acme" }],
    "a third tenant from the second": [{ in: "globex" }, { in: "hooli" }],
    "home again": [{ in: "globex" }, { in: "acme" }],
    "a service principal": [janitor],
    "the cause": [cause],
    "a service principal in another tenant": [{ in: "globex" }, janitor],
    "the cause in another tenant": [{ in: "globex" }, cause],
    "another tenant as a service principal": [janitor, { in: "globex" }],
    "another tenant as the cause": [cause, { in: "globex" }],
  };
  const walked = async (work: Loaded, actor: string | null) => {
    const lines: Record<string, string> = {};
    for (const [name, blocks] of Object.entries(walks))
      lines[name] = await seen(work, actor, blocks);
    return lines;
  };

  it("of a request", async () => {
    expect(await walked(workOf(m.callerOf(claims)), "ann")).toMatchInlineSnapshot(`
      {
        "a service principal": "8b168ff8-4aaf-8dfe-847e-83bcb57a0426/janitor[shop.ordersArchive] in acme, of acme; log 8b168ff8-4aaf-8dfe-847e-83bcb57a0426; event acme cause ann/ann from -; then initech cause -/- from acme",
        "a service principal in another tenant": "8b168ff8-4aaf-8dfe-847e-83bcb57a0426/janitor[shop.ordersArchive] in globex, of globex; log 8b168ff8-4aaf-8dfe-847e-83bcb57a0426; event globex cause -/- from acme; then initech cause -/- from globex",
        "a third tenant from the second": "ann/admin[sales.archive] in hooli, of acme; log ann; event hooli cause -/- from acme; then initech cause -/- from hooli",
        "another tenant": "ann/admin[sales.archive] in globex, of acme; log ann; event globex cause -/- from acme; then initech cause -/- from globex",
        "another tenant as a service principal": "8b168ff8-4aaf-8dfe-847e-83bcb57a0426/janitor[shop.ordersArchive] in globex, of acme; log 8b168ff8-4aaf-8dfe-847e-83bcb57a0426; event globex cause -/- from acme; then initech cause -/- from globex",
        "another tenant as the cause": "ann/-[] in globex, of acme; log ann; event globex cause -/- from acme; then initech cause -/- from globex",
        "home again": "ann/admin[sales.archive] in acme, of acme; log ann; event acme cause ann/ann from -; then initech cause -/- from acme",
        "its own tenant": "ann/admin[sales.archive] in acme, of acme; log ann; event acme cause ann/ann from -; then initech cause -/- from acme",
        "the cause": "ann/-[] in acme, of acme; log ann; event acme cause ann/ann from -; then initech cause -/- from acme",
        "the cause in another tenant": "ann/-[] in globex, of acme; log ann; event globex cause -/- from acme; then initech cause -/- from globex",
        "the tenant it is in": "ann/admin[sales.archive] in acme, of acme; log ann; event acme cause ann/ann from -; then initech cause -/- from acme",
      }
    `);
  });

  it("of a reaction, whose cause worked in the event's tenant", async () => {
    const from = { ...event, cause: { ...event.cause, operatingTenant: "acme" } };
    expect(await walked(workOf(m.reactionTo(from, "x")), "sam")).toMatchInlineSnapshot(`
      {
        "a service principal": "8b168ff8-4aaf-8dfe-847e-83bcb57a0426/janitor[shop.ordersArchive] in acme, of acme; log 8b168ff8-4aaf-8dfe-847e-83bcb57a0426; event acme cause sam/sam from -; then initech cause -/- from acme",
        "a service principal in another tenant": "8b168ff8-4aaf-8dfe-847e-83bcb57a0426/janitor[shop.ordersArchive] in globex, of globex; log 8b168ff8-4aaf-8dfe-847e-83bcb57a0426; event globex cause -/- from acme; then initech cause -/- from globex",
        "a third tenant from the second": "*/-[] in hooli, of null; log -; event hooli cause -/- from acme; then initech cause -/- from hooli",
        "another tenant": "*/-[] in globex, of null; log -; event globex cause -/- from acme; then initech cause -/- from globex",
        "another tenant as a service principal": "8b168ff8-4aaf-8dfe-847e-83bcb57a0426/janitor[shop.ordersArchive] in globex, of acme; log 8b168ff8-4aaf-8dfe-847e-83bcb57a0426; event globex cause -/- from acme; then initech cause -/- from globex",
        "another tenant as the cause": "sam/-[] in globex, of support; log sam; event globex cause -/- from acme; then initech cause -/- from globex",
        "home again": "*/-[] in acme, of null; log -; event acme cause -/- from -; then initech cause -/- from acme",
        "its own tenant": "*/-[] in acme, of null; log sam; event acme cause sam/sam from -; then initech cause -/- from acme",
        "the cause": "sam/-[] in acme, of support; log sam; event acme cause sam/sam from -; then initech cause -/- from acme",
        "the cause in another tenant": "nobody/-[] in globex, of globex; log -; event globex cause -/- from acme; then initech cause -/- from globex",
        "the tenant it is in": "*/-[] in acme, of null; log sam; event acme cause sam/sam from -; then initech cause -/- from acme",
      }
    `);
  });

  it("of a reaction, whose cause worked in another tenant", async () => {
    const from = { ...event, cause: { ...event.cause, operatingTenant: "globex" } };
    expect(await walked(workOf(m.reactionTo(from, "x")), "sam")).toMatchInlineSnapshot(`
      {
        "a service principal": "8b168ff8-4aaf-8dfe-847e-83bcb57a0426/janitor[shop.ordersArchive] in acme, of acme; log 8b168ff8-4aaf-8dfe-847e-83bcb57a0426; event acme cause sam/sam from -; then initech cause -/- from acme",
        "a service principal in another tenant": "8b168ff8-4aaf-8dfe-847e-83bcb57a0426/janitor[shop.ordersArchive] in globex, of globex; log 8b168ff8-4aaf-8dfe-847e-83bcb57a0426; event globex cause -/- from acme; then initech cause -/- from globex",
        "a third tenant from the second": "*/-[] in hooli, of null; log -; event hooli cause -/- from acme; then initech cause -/- from hooli",
        "another tenant": "*/-[] in globex, of null; log sam; event globex cause -/- from acme; then initech cause -/- from globex",
        "another tenant as a service principal": "8b168ff8-4aaf-8dfe-847e-83bcb57a0426/janitor[shop.ordersArchive] in globex, of acme; log 8b168ff8-4aaf-8dfe-847e-83bcb57a0426; event globex cause -/- from acme; then initech cause -/- from globex",
        "another tenant as the cause": "sam/-[] in globex, of support; log sam; event globex cause sam/sam from -; then initech cause -/- from globex",
        "home again": "*/-[] in acme, of null; log -; event acme cause -/- from -; then initech cause -/- from acme",
        "its own tenant": "*/-[] in acme, of null; log sam; event acme cause sam/sam from -; then initech cause -/- from acme",
        "the cause": "sam/-[] in acme, of support; log sam; event acme cause -/- from globex; then initech cause -/- from acme",
        "the cause in another tenant": "sam/-[] in globex, of support; log sam; event globex cause sam/sam from -; then initech cause -/- from globex",
        "the tenant it is in": "*/-[] in acme, of null; log sam; event acme cause sam/sam from -; then initech cause -/- from acme",
      }
    `);
  });
});

// Whatever blocks lie between, a request acts from the tenant it began in.
describe("a request of acme, through blocks", async () => {
  const m = await load(await project("service-principal"));
  m.bindCallerLookups?.({ stateOf: async () => "open" });
  const claims = { id: "ann", role: "", permissions: [] };
  const ann = m.callerOf({ ...claims, tenantId: "acme", operatingTenant: "acme" });
  const blocks: readonly Block[] = [{ in: "globex" }, { in: "initech" }, janitor, cause];
  /** Every order of up to four blocks, one kind repeated included. */
  const orders = (n: number): Block[][] =>
    n === 0 ? [[]] : orders(n - 1).flatMap((o) => [o, ...blocks.map((b) => [...o, b])]);
  const seen = [...new Map(orders(4).map((o) => [JSON.stringify(o), o])).values()];

  it("in every order of them", async () => {
    expect(seen).toHaveLength(341);
    for (const order of seen) {
      const told = JSON.stringify(order);
      const caller = await within(m, workOf(ann), order, async (w) => w.caller);
      expect(caller.beganIn ?? caller.tenant, told).toBe("acme");
      const { origin } = m.raisedBy(caller, [Paid])[0];
      expect(JSON.stringify(origin).includes("ann"), told).toBe(caller.tenant === "acme");
    }
  });
});

// An entry without a tenant may raise into any.  Who caused it is told only where they worked.
describe("an event out of an entry that began in no tenant", async () => {
  const m = await load(await project("service-principal"));
  m.bindCallerLookups?.({ stateOf: async () => "open" });
  const gus = {
    id: "gus",
    tenantId: "globex",
    operatingTenant: "globex",
    role: "",
    permissions: [],
  };
  const shared = m.sharedBy(m.callerOf(gus), [Paid])[0].origin;
  const names = async (caller: Loaded, blocks: readonly Block[]) => {
    const [{ origin }] = await within(m, workOf(caller), blocks, async (w) =>
      m.raisedBy(w.caller, [Paid]),
    );
    return [origin.tenant, JSON.stringify(origin).includes("gus")];
  };

  it.each<[string, readonly Block[]]>([
    ["the cause in between", [{ in: "globex" }, cause, { in: "initech" }]],
    ["a service principal in between", [{ in: "globex" }, janitor, { in: "initech" }]],
    ["the cause first", [cause, { in: "initech" }]],
    ["the cause first, over two tenants", [cause, { in: "globex" }, { in: "initech" }]],
    ["no other principal", [{ in: "globex" }, { in: "initech" }]],
  ])("does not name who raised a shared event in a tenant they never worked in: %s", async (_, blocks) => {
    expect(await names(m.reactionTo(shared, "x"), blocks)).toEqual(["initech", false]);
  });

  it.each<[string, readonly Block[], string | null]>([
    ["the cause, from where they worked", [cause, { in: "initech" }], "globex"],
    ["the cause, inside a block", [{ in: "globex" }, cause, { in: "initech" }], "globex"],
    ["a service principal, from none", [janitor, { in: "initech" }], null],
    ["the system, from none", [{ in: "globex" }, { in: "initech" }], null],
  ])("goes from the tenant of who acts: %s", async (_, blocks, from) => {
    const caller = await within(
      m,
      workOf(m.reactionTo(shared, "x")),
      blocks,
      async (w) => w.caller,
    );
    expect(caller.beganIn).toBe(from);
  });

  it("names the service principal, not the user behind it", async () => {
    const [{ origin }] = await within(
      m,
      workOf(m.reactionTo(shared, "x")),
      [janitor, { in: "initech" }],
      async (w) => m.raisedBy(w.caller, [Paid]),
    );
    expect(origin).toMatchObject({ tenant: "initech", causedBy: null, cause: null });
    expect(origin.actor.id).toBe("8b168ff8-4aaf-8dfe-847e-83bcb57a0426");
  });

  it("stays with where the entry began when nobody knows the cause", async () => {
    const reaction = m.reactionTo({ tenant: "acme", causedBy: null }, "x");
    const caller = await within(
      m,
      workOf(reaction),
      [cause, { in: "initech" }],
      async (w) => w.caller,
    );
    expect(caller.beganIn).toBe("acme");
  });

  it("names them in the one they did", async () => {
    expect(await names(m.reactionTo(shared, "x"), [cause, { in: "globex" }])).toEqual([
      "globex",
      true,
    ]);
  });

  it("names a user who acts themselves", async () => {
    const homeless = m.callerOf({ ...gus, tenantId: null, operatingTenant: null });
    expect(await names(homeless, [{ in: "initech" }])).toEqual(["initech", true]);
    expect(m.raisedBy(homeless, [Paid], "initech")[0].origin.causedBy).toBe("gus");
  });
});

// What a block asks before it opens, as whom, and what it makes of the answer.
describe("what blocks look up", () => {
  /** Who holds which role where, which tenant is closed or missing, whom the registry's rules admit,
   *  and which tenant has which partner. */
  interface World {
    readonly roles?: Readonly<Record<string, string>>;
    readonly closed?: string;
    readonly missing?: string;
    readonly admitted?: string;
    readonly partners?: Readonly<Record<string, string>>;
  }
  const claims = {
    id: "ann",
    tenantId: "acme",
    operatingTenant: "acme",
    role: "admin",
    permissions: ["shop.ordersRead"],
  };
  const copy = { id: "sam", homeTenant: "support", permissions: ["shop.ordersArchive"] };
  const event = { tenant: "acme", causedBy: "sam", actor: null, cause: copy };

  /** The questions along `blocks`, then the answer. */
  const asks = async (
    m: Loaded,
    world: World,
    caller: Loaded,
    blocks: readonly Block[],
    body: (work: Loaded) => Promise<unknown> = async (w) => `is ${named(w.caller.user)}`,
  ): Promise<unknown[]> => {
    const asked: unknown[] = [];
    const as = (work: Loaded) => `as ${named(work.caller.user)} in ${work.caller.tenant}`;
    m.bindCallerLookups({
      stateOf: async (_work: Loaded, org: string) => {
        asked.push(`state of ${org}`);
        return world.closed === org ? "closed" : world.missing === org ? "unknown" : "open";
      },
      roleIn: async (work: Loaded, user: string) => {
        asked.push(`role of ${user} ${as(work)}`);
        return world.roles?.[`${user}@${work.caller.tenant}`] ?? null;
      },
      admits: async (work: Loaded, org: string) => {
        asked.push(`admitted to ${org} ${as(work)}`);
        return world.admitted === org;
      },
      isPartner: async (work: Loaded, from: string) => {
        asked.push(`partner ${from} ${as(work)}`);
        return world.partners?.[work.caller.tenant] === from;
      },
    });
    const answer = await within(m, workOf(caller), blocks, body).catch((e: Error) => e.message);
    return [...asked, answer];
  };

  it("is the role in the tenant entered, asked as a caller without one", async () => {
    const m = await load(await project("support-cause"));
    const world = { roles: { "ann@globex": "clerk" } };
    expect([
      await asks(m, world, m.callerOf(claims), [{ in: "globex" }]),
      await asks(m, world, m.callerOf(claims), [{ in: "globex" }, { in: "initech" }]),
      await asks(m, { closed: "globex" }, m.callerOf(claims), [{ in: "globex" }]),
      await asks(m, world, m.reactionTo(event, "x"), [{ in: "globex" }]),
    ]).toMatchInlineSnapshot(`
      [
        [
          "state of globex",
          "role of ann as ann/-[shop.ordersRead] in globex",
          "is ann/clerk[shop.ordersRead]",
        ],
        [
          "state of globex",
          "role of ann as ann/-[shop.ordersRead] in globex",
          "state of initech",
          "role of ann as ann/-[shop.ordersRead] in initech",
          "is ann/-[shop.ordersRead]",
        ],
        [
          "state of globex",
          "Forbidden: the tenant cannot be entered",
        ],
        [
          "state of globex",
          "is */-[]",
        ],
      ]
    `);
  });

  it("is a cause's role, asked as the system, then the registry's rules", async () => {
    const m = await load(await project("support-cause"));
    const from = (origin: unknown) => m.reactionTo(origin, "x");
    expect([
      await asks(m, { roles: { "sam@acme": "clerk" } }, from(event), [cause]),
      await asks(m, { admitted: "acme" }, from(event), [cause]),
      await asks(m, {}, from(event), [cause]),
      // No copy to ask the rules for, nobody, and no tenant.
      await asks(m, { admitted: "acme" }, from({ ...event, cause: null }), [cause]),
      await asks(m, {}, from({ ...event, causedBy: null, cause: null }), [cause]),
      await asks(m, {}, from({ ...event, tenant: null }), [cause]),
      await asks(m, {}, from(null), [cause]),
    ]).toMatchInlineSnapshot(`
      [
        [
          "role of sam as */-[] in acme",
          "is sam/clerk[shop.ordersRead]",
        ],
        [
          "role of sam as */-[] in acme",
          "admitted to acme as sam/-[shop.ordersArchive] in support",
          "is sam/-[shop.ordersArchive]",
        ],
        [
          "role of sam as */-[] in acme",
          "admitted to acme as sam/-[shop.ordersArchive] in support",
          "the cause sam is no longer admitted to org acme",
        ],
        [
          "role of sam as */-[] in acme",
          "the cause sam is no longer admitted to org acme",
        ],
        [
          "is nobody/-[]",
        ],
        [
          "is sam/-[]",
        ],
        [
          "is nobody/-[]",
        ],
      ]
    `);
  });

  it("is whether the tenant an operation names is closed, wherever it is sent from", async () => {
    // No corpus model has both partners and tenants that can be closed.
    const m = await load(
      await project("tenant-links", undefined, (model) =>
        model
          .replace("aggregate Org is ", "aggregate Org is softDeletable, ")
          .replace(/(Org \{ id: .*?) \}/g, "$1, isDeleted: false }"),
      ),
    );
    const told = (caller: Loaded, blocks: readonly Block[], closed?: string) =>
      asks(
        m,
        { partners: { globex: "acme" }, ...(closed ? { closed } : {}) },
        caller,
        blocks,
        (w) => m.mayRaise(w, "Paid", "globex"),
      );
    const tick = m.reactionTo(null, "tick");
    for (const [caller, blocks] of [
      [m.callerOf(claims), []],
      [m.callerOf(claims), [{ in: "initech" }]],
      [tick, []],
      [tick, [{ in: "acme" }]],
    ] as const) {
      expect((await told(caller, blocks)).at(-1)).toBe(true);
      expect(await told(caller, blocks, "globex")).toEqual([
        ...blocks.map((b) => `state of ${b.in}`),
        "state of globex",
        false,
      ]);
    }
  });

  it("is whether the registry holds the tenant an operation names, whoever sends", async () => {
    const m = await load(await project("tenant-links"));
    const told = (caller: Loaded, missing?: string) =>
      asks(m, { partners: { globex: "acme" }, ...(missing ? { missing } : {}) }, caller, [], (w) =>
        m.mayRaise(w, "Paid", "globex"),
      );
    for (const caller of [m.callerOf(claims), m.reactionTo(null, "tick"), m.anonymousScope()]) {
      expect((await told(caller)).at(-1)).toBe(true);
      expect(await told(caller, "globex")).toEqual(["state of globex", false]);
    }
  });

  it("is the partner row for an event that crosses", async () => {
    const m = await load(await project("tenant-links"));
    const partners = { globex: "acme" };
    const may = (into?: string) => (w: Loaded) => m.mayRaise(w, "Paid", into);
    const ann = m.callerOf(claims);
    expect([
      await asks(m, { partners }, ann, [{ in: "globex" }], may()),
      await asks(m, { partners }, ann, [{ in: "initech" }], may()),
      // An operation names the tenant, from the one it runs in.
      await asks(m, { partners }, ann, [], may("globex")),
      await asks(m, { partners }, ann, [{ in: "globex" }], may("acme")),
      await asks(m, {}, ann, [{ in: "globex" }], may("globex")),
      // From no tenant nothing is sent across.
      await asks(m, {}, m.reactionTo(null, "tick"), [{ in: "globex" }], may()),
    ]).toMatchInlineSnapshot(`
      [
        [
          "state of globex",
          "partner acme as ann/admin[shop.ordersRead] in globex",
          true,
        ],
        [
          "state of initech",
          "partner acme as ann/admin[shop.ordersRead] in initech",
          false,
        ],
        [
          "state of globex",
          "partner acme as */-[] in globex",
          true,
        ],
        [
          "state of globex",
          "state of acme",
          true,
        ],
        [
          "state of globex",
          "partner acme as ann/admin[shop.ordersRead] in globex",
          false,
        ],
        [
          "state of globex",
          true,
        ],
      ]
    `);
  });

  it("keeps the block's origin on an event its body stores later", async () => {
    const m = await load(await project("tenant-links"));
    const ann = m.callerOf(claims);
    const work = workOf(ann);
    m.bindCallerLookups({ stateOf: async () => "open", isPartner: async () => false });
    const told = await m.inTenant(work, "globex", at, async (w: Loaded) =>
      m.raisedIn(w, { type: "Told" }),
    );
    const named = m.raisedInto("initech", { type: "Told" });
    const crossed = { causedBy: null, actor: null, cause: null, sentFrom: "acme" };
    expect(m.raisedBy(ann, [told, named, Paid]).map((r: Loaded) => r.origin)).toMatchObject([
      { tenant: "globex", ...crossed },
      { tenant: "initech", ...crossed },
      { tenant: "acme", causedBy: "ann" },
    ]);
    // A block has asked already; an operation's event is asked for when it is stored.
    expect([await m.maySend(work, told), await m.maySend(work, named)]).toEqual([true, false]);
  });
});

// An event for another tenant leaves the user behind, in its listeners' log lines too.
describe("the log of a delivery", async () => {
  // The first has blocks of a cause, the second events between partners.
  const m = await load(await project("service-principal"));
  const partners = await load(await project("tenant-links"));
  m.bindCallerLookups?.({ stateOf: async () => "open" });
  partners.bindCallerLookups({ stateOf: async () => "open", isPartner: async () => true });
  const ann = workOf(m.principalScope({ id: "ann", tenantId: "acme" }, "acme"));
  const tick = workOf(m.reactionTo(null, "every night"));

  /** Whose lines a listener of `raised` writes, and whether they are the request's. */
  const logged = async (raised: Loaded, by: Loaded = m): Promise<string> => {
    let said = "";
    await by.runInOwnContext("ann", async () => {
      const request = by.requestContext().correlationId;
      const listener = async () => {
        const { correlationId, actorId } = by.requestContext();
        said = `${correlationId === request ? "the request's" : "its own"}, of ${actorId ?? "nobody"}`;
      };
      await by.deliveryOf({ dispatch: listener }).deliver(raised);
    });
    return said;
  };
  const raisedIn = (work: Loaded, blocks: readonly Block[]) =>
    within(m, work, blocks, async ({ caller }) => m.raisedBy(caller, [Paid])[0]);

  it.each<[string, readonly Block[]]>([
    ["its own tenant", []],
    ["a block of its own tenant", [{ in: "acme" }]],
    ["a block of a cause", [cause]],
    ["its own tenant, entered again", [{ in: "globex" }, { in: "acme" }]],
    ["a block of a cause in its own tenant", [{ in: "acme" }, cause]],
  ])("is the request's for an event of %s", async (_, blocks) => {
    expect(await logged(await raisedIn(ann, blocks))).toBe("the request's, of ann");
  });

  it.each<[string, readonly Block[]]>([
    ["another tenant", [{ in: "globex" }]],
    ["a cause in another tenant", [{ in: "globex" }, cause]],
    ["another tenant as the cause of a third", [{ in: "globex" }, { in: "initech" }, cause]],
    ["another tenant as the cause", [cause, { in: "globex" }]],
    ["a third tenant", [{ in: "globex" }, { in: "initech" }]],
  ])("is its own for an event of %s", async (_, blocks) => {
    expect(await logged(await raisedIn(ann, blocks))).toBe("its own, of nobody");
  });

  it("is its own for a row of another tenant, a named one and a tick's", async () => {
    const own = "its own, of nobody";
    expect(await logged(m.raisedBy(ann.caller, [Paid], "globex")[0])).toBe(own);
    const named = partners.raisedInto("globex", { type: "Told" });
    expect(await logged(partners.raisedBy(ann.caller, [named])[0], partners)).toBe(own);
    expect(await logged(await raisedIn(tick, [{ in: "globex" }]))).toBe(own);
    expect(await logged(await raisedIn(tick, []))).toBe("the request's, of ann");
  });

  it("is its own for a row of the tenant in the middle", async () => {
    const back = await within(m, ann, [{ in: "globex" }, { in: "initech" }], async ({ caller }) =>
      m.raisedBy(caller, [Paid], "globex"),
    );
    expect(await logged(back[0])).toBe("its own, of nobody");
  });

  it("names the user for an event every tenant shares", async () => {
    expect(await logged(m.sharedBy(ann.caller, [Paid])[0])).toBe("its own, of ann");
  });

  it("goes by where each event of a body was raised", async () => {
    const told = await within(partners, ann, [{ in: "globex" }], async (w) =>
      partners.raisedIn(w, { type: "Told" }),
    );
    const [abroad, home] = partners.raisedBy(ann.caller, [told, Paid]);
    expect([await logged(abroad, partners), await logged(home, partners)]).toEqual([
      "its own, of nobody",
      "the request's, of ann",
    ]);
  });
});

describe("the `work` of a generated test", async () => {
  const m = await load(await project("service-principal"));
  const claims = { id: "ann", tenantId: "acme", role: "admin", permissions: [] };
  const db = { transaction: (body: (tx: unknown) => unknown) => body(db) };
  const events = { dispatch: async () => {} };

  it("logs what it delivers, with the row it was raised on", async () => {
    await m.testing(db, events, claims, async (work: Loaded) => {
      await work.raise(m.raisedBy(work.caller, [Paid], undefined, { aggregate: "Bill", id: "7" }));
      expect(m.lines.at(-1)).toMatchObject({
        event: "event_dispatched",
        event_type: "Paid",
        aggregate: "Bill",
        id: "7",
      });
      expect(m.requestContext().actorId).toBe("ann");
    });
  });

  it("is for the user the test names, until an `as` line names another", async () => {
    await m.testing(db, events, claims, async (work: Loaded) => {
      expect(work.caller).toMatchObject({ kind: "principal", tenant: "acme", user: { id: "ann" } });
      const next = m.actingAs(work, { ...claims, id: "bo", tenantId: "globex" });
      expect(next.caller).toMatchObject({ tenant: "globex", user: { id: "bo" } });
      expect(work.caller.user.id).toBe("ann");
    });
  });

  it("ends with the test", async () => {
    let kept: Loaded;
    await m.testing(db, events, claims, async (work: Loaded) => {
      kept = work;
    });
    await expect(kept.run(async () => "read")).rejects.toThrow(/after the work it was opened/);
  });
});
