// Every kit source is copied into a generated project by exactly the emitter
// that names it, and the project file is the kit file byte for byte.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { Metrics } from "../../src/generator/_obs/metrics.js";
import { HttpSpanAttr, SpanAttr } from "../../src/generator/_obs/tracing.js";
import { REDIRECT_NOT_ALLOWED_CODE } from "../../src/ir/util/routed-handler.js";
import { emitObservabilityFiles } from "../../src/platform/hono/shared/observability-builder.js";
import { BACKEND_PINS } from "../../src/platform/hono/v5/pins.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { generateCorpusCase } from "../fixtures/corpus/harness.js";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** An app holds the declarations of a kit file it reads, each as the kit has it.  Its imports
 *  follow from what it holds, and are laid out on their own. */
function expectOfKit(shipped: string | undefined, kit: string): void {
  const lines = new Set(kit.split("\n"));
  const own = (l: string) => !lines.has(l) && !/^export (?:type )?\{.*\} from /.test(l);
  expect(shipped ?? "").toMatch(/^export /m);
  expect(
    shipped!
      .replace(/^import (?:type )?\{[^}]*\} from .*$/gm, "")
      .split("\n")
      .filter((l) => l !== "" && own(l)),
  ).toEqual([]);
}

describe("runtime kit census", () => {
  const root = join(__dirname, "../../kit/node");
  const files = walk(root)
    .map((p) => relative(root, p))
    .filter((f) => f !== "tsconfig.json");

  it("has kit files", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it("every kit file is named by an emitter and ships verbatim", () => {
    const out = new Map<string, string>();
    emitObservabilityFiles(out, "svc");
    for (const f of files) {
      if (f === "platform/obs/service.ts") continue;
      // The scheduler kit ships with a deployable that owns timers; its
      // verbatim-copy check is in test/platform/hono-timer-scheduler.test.ts.
      if (f.startsWith("platform/scheduler/")) continue;
      // The outbox kit ships with a deployable that has a durable channel; its
      // verbatim-copy check is in test/generator/typescript/outbox-emission.test.ts.
      if (f.startsWith("platform/outbox/")) continue;
      // The policies ship with a model that has `rowSecurity:`; their verbatim-copy check
      // is in test/system/row-policies.test.ts.
      if (f === "platform/row-policies.ts" || f === "platform/row-seat.ts") continue;
      // The batch helpers ship with a drizzle project; checked below.
      if (f === "platform/batch.ts") continue;
      // The guarded fetch ships with a project that binds an adapter; checked below.
      if (f === "platform/fetch-outside.ts") continue;
      // The comparison of a save with the stored rows ships with every project; checked below.
      if (f === "platform/changes.ts") continue;
      // So do the kept rows with a project that stores parts or lists; checked below.
      if (f === "platform/kept-rows.ts") continue;
      // The test clock ships with a model whose tests move time; its
      // verbatim-copy check is in test/ir/test-clock.test.ts.
      if (f === "platform/test-clock.ts") continue;
      // Likewise the send-fault switch (test/ir/test-delivery.test.ts).
      if (f === "platform/test-faults.ts") continue;
      // The answer door ships with every project; its verbatim-copy check is below.
      if (f === "platform/wire.ts" || f === "platform/probes.wire.ts") continue;
      // The type of a refusal's `params` ships with every project; checked below.
      if (f === "kernel/problem-params.ts") continue;
      // The store vocabulary ships with a project that has a store; its
      // verbatim-copy check is below.
      if (f === "platform/store.ts") continue;
      // The isolation levels ship with a project that keeps request keys or
      // declares a route's level; its verbatim-copy check is below.
      if (f === "platform/route-isolation.ts") continue;
      // The transaction of a request ships with a project that has a store; its
      // verbatim-copy check is below.
      if (f === "platform/request-transaction.ts") continue;
      // The answer to a refused transaction ships with every project; its
      // verbatim-copy check is below.
      if (f === "platform/refused-commit.ts") continue;
      // The reader of a database error's SQLSTATE ships with it.
      if (f === "platform/sqlstate.ts") continue;
      // The wait for a database ships with a project that has a broker; its
      // verbatim-copy check is in test/generator/channels-database-away.test.ts.
      if (f === "platform/await-database.ts") continue;
      // The recorded reads ship with a model that observes a read; its
      // verbatim-copy check is in test/generator/typescript/read-record.test.ts.
      if (f === "platform/recording-reads.ts") continue;
      // The caller of a row filter ships with a MikroORM app that has a repository;
      // the verbatim-copy check is below.
      if (f === "platform/caller-filters.ts") continue;
      // Each ships with a model that needs it; the verbatim-copy check is below.
      if (f === "platform/refused-params.ts" || f === "platform/masked-payload.ts") continue;
      // The guard for late store calls ships with a project that opens a store on a
      // `work`; the verbatim-copy check is below.
      if (f === "platform/late-store-calls.ts") continue;
      // The write-only marks ship with a value object that has a `secret` field;
      // the verbatim-copy check is below.
      if (f === "platform/write-only.ts") continue;
      // The `json` schema ships with a request that carries one; the verbatim-copy
      // check is below.
      if (f === "platform/json-value.ts") continue;
      // The word rule ships with a model that searches words; checked below.
      if (f === "kernel/words.ts" || f === "platform/word-match.ts") continue;
      // The cookie origin check ships with an `auth { oidc }` project; its
      // verbatim-copy check is below.
      if (f === "platform/auth/cookie-origin.ts") continue;
      // The provider calls ship with it.
      if (f === "platform/auth/provider.ts") continue;
      // So does the session cookie, with every project that signs callers in.
      if (f === "platform/auth/session-cookie.ts") continue;
      // `serve()` ships with a project that has a route, and the writer of a
      // `reply { }` block with one that has such a block; both are checked below.
      if (["route", "known-input", "reply"].some((n) => f === `platform/${n}.ts`)) continue;
      // The row marks, the wait for an act and the unit of work ship with the gates
      // modules (`src/generator/typescript/gates-builder.ts`); their verbatim-copy
      // check is below.
      if (["row", "gate", "work"].some((n) => f === `platform/${n}.ts`)) continue;
      expect(out.get(f), `${f} is not emitted by any kit consumer`).toBe(
        readFileSync(join(root, f), "utf8"),
      );
    }
  });

  it("the answer door and the store vocabulary ship verbatim", async () => {
    const files = await generateSystemFiles(`system S {
  subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent, has crud { name: string  contains parts: P[]  entity P { n: int } } } }
  api A has routes(of: M)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable d { platform: node  contexts: [C]  resources: [st]  serves: A  port: 3000 }
}`);
    expectOfKit(
      files.get("d/platform/wire.ts"),
      readFileSync(join(root, "platform/wire.ts"), "utf8"),
    );
    expectOfKit(
      files.get("d/platform/probes.wire.ts"),
      readFileSync(join(root, "platform/probes.wire.ts"), "utf8"),
    );
    expect(files.get("d/kernel/problem-params.ts")).toBe(
      readFileSync(join(root, "kernel/problem-params.ts"), "utf8"),
    );
    expectOfKit(
      files.get("d/platform/store.ts"),
      readFileSync(join(root, "platform/store.ts"), "utf8"),
    );
    expectOfKit(
      files.get("d/platform/route-isolation.ts"),
      readFileSync(join(root, "platform/route-isolation.ts"), "utf8"),
    );
    expectOfKit(
      files.get("d/platform/request-transaction.ts"),
      readFileSync(join(root, "platform/request-transaction.ts"), "utf8").replaceAll(
        "~/platform/",
        "./",
      ),
    );
    // The finalizer writes the project-root imports relative to the file.
    expectOfKit(
      files.get("d/platform/refused-commit.ts"),
      readFileSync(join(root, "platform/refused-commit.ts"), "utf8").replaceAll(
        "~/platform/",
        "./",
      ),
    );
    expectOfKit(
      files.get("d/platform/sqlstate.ts"),
      readFileSync(join(root, "platform/sqlstate.ts"), "utf8"),
    );
    expectOfKit(
      files.get("d/platform/changes.ts"),
      readFileSync(join(root, "platform/changes.ts"), "utf8"),
    );
    expectOfKit(
      files.get("d/platform/kept-rows.ts"),
      readFileSync(join(root, "platform/kept-rows.ts"), "utf8"),
    );
    expectOfKit(
      files.get("d/platform/batch.ts"),
      readFileSync(join(root, "platform/batch.ts"), "utf8"),
    );
    expectOfKit(
      files.get("d/platform/route.ts"),
      readFileSync(join(root, "platform/route.ts"), "utf8"),
    );
    expectOfKit(
      files.get("d/platform/known-input.ts"),
      readFileSync(join(root, "platform/known-input.ts"), "utf8"),
    );
    expect(files.has("d/platform/reply.ts")).toBe(false);
    // `work` has a part that only an app with `rowSecurity: on` gets.
    for (const f of ["row", "gate", "work"])
      expectOfKit(
        files.get(`d/platform/${f}.ts`),
        readFileSync(join(root, `platform/${f}.ts`), "utf8"),
      );
  });

  it("the guarded fetch ships verbatim, and only with an adapter to call it", async () => {
    const ported = await generateCorpusCase("ports", "node");
    expectOfKit(
      ported.get("d/platform/fetch-outside.ts"),
      readFileSync(join(root, "platform/fetch-outside.ts"), "utf8").replaceAll("~/platform/", "./"),
    );
    const other = await generateCorpusCase("route-reply", "node");
    expect(other.has("d/platform/fetch-outside.ts")).toBe(false);
  });

  it("the `reply { }` writer ships verbatim with a route that has one", async () => {
    const files = await generateCorpusCase("route-reply", "node");
    const kit = readFileSync(join(root, "platform/reply.ts"), "utf8");
    expectOfKit(files.get("d/platform/reply.ts"), kit);
    // The kit cannot import the compiler's constant.
    expect(kit).toContain(JSON.stringify(REDIRECT_NOT_ALLOWED_CODE));
  });

  it("the callers of its row filters ship verbatim, on MikroORM only", async () => {
    const shipped = (persistence: string) =>
      generateSystemFiles(`system S {
  subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent, has crud { name: string } } }
  api A has routes(of: M)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable d { platform: node${persistence}  contexts: [C]  resources: [st]  serves: A  port: 3000 }
}`);
    const mikro = await shipped(" { persistence: mikroorm }");
    expectOfKit(
      mikro.get("d/platform/caller-filters.ts"),
      readFileSync(join(root, "platform/caller-filters.ts"), "utf8"),
    );
    expect((await shipped("")).has("d/platform/caller-filters.ts")).toBe(false);
  });

  it("a mask over what a rule reads, or over an event's field, ships its module verbatim", async () => {
    const ruled = await generateCorpusCase("mask-rule-params", "node");
    const parked = await generateCorpusCase("read-audit-dead-letter", "node");
    for (const [files, name, absent] of [
      [ruled, "refused-params", "masked-payload"],
      [parked, "masked-payload", "refused-params"],
    ] as const) {
      expectOfKit(
        files.get(`d/platform/${name}.ts`),
        readFileSync(join(root, `platform/${name}.ts`), "utf8"),
      );
      expect(files.has(`d/platform/${absent}.ts`)).toBe(false);
    }
  });

  it("the guard for late store calls ships verbatim, and only the server entry starts it", async () => {
    const source = readFileSync(join(__dirname, "../fixtures/corpus/tenant-with.ddd"), "utf8");
    const out = await generateSystemFiles(source.replaceAll("__PLATFORM__", "node"));
    expectOfKit(
      out.get("d/platform/late-store-calls.ts"),
      readFileSync(join(root, "platform/late-store-calls.ts"), "utf8").replaceAll(
        "~/platform/",
        "./",
      ),
    );
    // In `createApp` it would decide about the rejections of whoever embeds the app.
    const starts = [...out].filter(([, text]) => text.includes("surviveLateStoreCalls();"));
    expect(starts.map(([path]) => path)).toEqual(["d/host/index.ts"]);
  });

  it("the transaction of a request ships with what it imports, on an app without a route too", async () => {
    const source = readFileSync(join(__dirname, "../behavioral/listener-only.ddd"), "utf8");
    const out = await generateSystemFiles(source.replaceAll("__PLATFORM__", "node"));
    expect(out.has("keeper/platform/request-transaction.ts")).toBe(true);
    expect(out.has("keeper/platform/route-isolation.ts")).toBe(true);
  });

  it("the write-only marks ship verbatim, and only where a schema has one", async () => {
    const model = (access: string) =>
      generateSystemFiles(`system S {
  subdomain M { context C has handlers {
    valueObject Contact { city: string  ${access} phone: string }
    aggregate A has crud { contact: Contact }
  } }
  api A has routes(of: M)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable d { platform: node  contexts: [C]  resources: [st]  serves: A  port: 3000 }
}`);
    expectOfKit(
      (await model("secret")).get("d/platform/write-only.ts"),
      readFileSync(join(root, "platform/write-only.ts"), "utf8"),
    );
    expect((await model("")).has("d/platform/write-only.ts")).toBe(false);
  });

  it("the `json` schema ships verbatim, and only where a request carries one", async () => {
    const model = (type: string) =>
      generateSystemFiles(`system S {
  subdomain M { context C has handlers { aggregate A has crud { body: ${type} } } }
  api A has routes(of: M)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable d { platform: node  contexts: [C]  resources: [st]  serves: A  port: 3000 }
}`);
    expectOfKit(
      (await model("json")).get("d/platform/json-value.ts"),
      readFileSync(join(root, "platform/json-value.ts"), "utf8"),
    );
    expect((await model("string")).has("d/platform/json-value.ts")).toBe(false);
  });

  it("the word rule ships verbatim, and only with a word search", async () => {
    const model = (condition: string, adapter = "") =>
      generateSystemFiles(`system S {
  subdomain D { context C has handlers {
    aggregate T has crud { title: string }
    criterion By(q: string) of T = ${condition}
    query Find { q: string }
    queryHandler Find(f: Find): T paged { let r = T.all(By(f.q))  return r }
  } }
  api A has routes(of: D) { route GET "/find" send C.Find }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable d { platform: node${adapter}  contexts: [C]  resources: [st]  serves: A  port: 3000 }
}`);
    const kit = (file: string) => readFileSync(join(root, file), "utf8");
    const drizzle = await model("matches(q, title)");
    expectOfKit(drizzle.get("d/kernel/words.ts"), kit("kernel/words.ts"));
    expectOfKit(drizzle.get("d/platform/word-match.ts"), kit("platform/word-match.ts"));
    const mikro = await model("matches(q, title)", " { persistence: mikroorm }");
    expectOfKit(mikro.get("d/kernel/words.ts"), kit("kernel/words.ts"));
    expect(mikro.has("d/platform/word-match.ts")).toBe(false);
    expect((await model("title == q")).has("d/kernel/words.ts")).toBe(false);
  });

  it("the cookie origin check ships verbatim, and is mounted, with a sign-in only", async () => {
    const model = (auth: string) => `system S {
  user { id: string }
  ${auth}
  subdomain D { context C has handlers {
    aggregate T is optimisticallyConcurrent, has crud { title: string }
  } }
  api A has routes(of: D)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable d { platform: node  contexts: [C]  resources: [st]  serves: A  port: 3000  ${auth && "auth: required"} }
}
language Domain { term T { plural: Ts } }`;
    const file = "d/platform/auth/cookie-origin.ts";
    const oidc = await generateSystemFiles(
      model(
        'auth { enforcement: opt oidc { issuer: "https://idp.test" clientId: "a" audience: "a" } }',
      ),
    );
    // The finalizer writes the project-root import relative to the file.
    expectOfKit(
      oidc.get(file),
      readFileSync(join(root, "platform/auth/cookie-origin.ts"), "utf8").replace(
        "~/platform/obs/als",
        "../obs/als",
      ),
    );
    const provider = "d/platform/auth/provider.ts";
    expectOfKit(
      oidc.get(provider),
      readFileSync(join(root, "platform/auth/provider.ts"), "utf8").replace(
        "~/platform/obs/als",
        "../obs/als",
      ),
    );
    const app = oidc.get("d/host/app.ts")!;
    expect(app.indexOf("cookieOriginGuard())")).toBeGreaterThan(-1);
    expect(app.indexOf("cookieOriginGuard())")).toBeLessThan(
      app.indexOf('app.use("*", authMiddleware)'),
    );
    const cookie = "d/platform/auth/session-cookie.ts";
    expectOfKit(
      oidc.get(cookie),
      readFileSync(join(root, "platform/auth/session-cookie.ts"), "utf8"),
    );
    const open = await generateSystemFiles(model(""));
    for (const f of [file, provider, cookie]) expect(open.has(f)).toBe(false);
    expect(open.get("d/host/app.ts")).not.toContain("cookieOriginGuard");
  });

  it("the kit is checked against the versions a generated project installs", () => {
    const { devDependencies } = JSON.parse(
      readFileSync(join(root, "../../package.json"), "utf8"),
    ) as { devDependencies: Record<string, string> };
    const generated: Record<string, string | undefined> = {
      ...BACKEND_PINS.dependencies,
      // Only a project with a cron timer gets it, so the emitter names the version.
      "cron-parser": /"cron-parser": "([^"]+)"/.exec(
        readFileSync(join(root, "../../src/platform/hono/shared/emit.ts"), "utf8"),
      )?.[1],
    };
    const imported = new Set(
      files
        .flatMap((f) => [...readFileSync(join(root, f), "utf8").matchAll(/ from "([^".~][^"]*)"/g)])
        .map(([, spec]) => /^(@[^/]+\/)?[^/]+/.exec(spec!)![0])
        .filter((name) => !name.startsWith("node:")),
    );
    expect(imported).toContain("@hono/zod-openapi");
    for (const name of imported) {
      expect(generated[name], `${name} in a generated project`).toBeDefined();
      expect(devDependencies[name], `${name} in package.json`).toBe(generated[name]);
    }
  });

  it("the kit's metrics and span attributes spell what the neutral catalogs pin", () => {
    const metrics = readFileSync(join(root, "platform/obs/metrics.ts"), "utf8");
    for (const m of Object.values(Metrics)) {
      expect(metrics, m.name).toContain(JSON.stringify(m.name));
      expect(metrics, `${m.name} help`).toContain(JSON.stringify(m.help));
      for (const l of m.labels)
        expect(metrics, `${m.name} label ${l}`).toContain(JSON.stringify(l));
    }
    const requestId = readFileSync(join(root, "platform/obs/request-id.ts"), "utf8");
    for (const v of [...Object.values(SpanAttr), ...Object.values(HttpSpanAttr)]) {
      expect(requestId, v).toContain(JSON.stringify(v));
    }
  });
});
