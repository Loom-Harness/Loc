// Skeleton form C (`ddd generate skeleton --form c`): the form A bundle plus a
// typed node shell (ruling 909).  What the shell DOES — boots, creates the
// tables, signs the caller in, refuses a malformed request, answers 501 from
// every stub and lets a correct body pass the gate — is proved by booting it
// under `ddd conform --suite` (`test/conformance/skeleton-form-c.test.ts`).
// This file holds what no boot can observe cheaply on every PR: the shell is
// form A plus its own files and nothing else, every operation of the contract
// is mounted exactly once with its brief above it, the agent's file is written
// once, and a platform with no shell is refused.

import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Context, Hono } from "hono";
import ts from "typescript";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { skeleton } from "../../src/api/index.js";
import { deployableView } from "../../src/ir/util/tenancy-view.js";
import { SHELL_FILES } from "../../src/platform/hono/shared/skeleton-shell/index.js";
import {
  answerShapes,
  ShellSchemaError,
  zodOf,
} from "../../src/platform/hono/shared/skeleton-shell/zod-schema.js";
import { generateSystemsFromLoom } from "../../src/system/index.js";
import { renderSkeleton, SkeletonTargetError } from "../../src/system/skeleton.js";
import { buildLoomModel } from "../_helpers/index.js";
import { asRoot } from "../_helpers/versioned.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const corpus = (name: string, platform: "node" | "dotnet" = "node") =>
  fs
    .readFileSync(path.join(ROOT, `test/fixtures/corpus/${name}.ddd`), "utf8")
    .replaceAll("__PLATFORM__", platformSource(platform));
const SOURCE = corpus("tenancy-gated");

/** The bundle files form C writes differently from form A: they describe the shell. */
const DESCRIBES_THE_SHELL = new Set(["README.md", "skeleton.json", "harness/harness.example.json"]);

const filesOf = async (src: string, form: "a" | "c") => {
  const r = await skeleton(src, { form });
  expect(r.error).toBeUndefined();
  return new Map(r.files.map((f) => [f.path, f.content]));
};

type Op = { operationId: string };
const operationsOf = (openapi: string): { method: string; path: string; id: string }[] =>
  Object.entries(JSON.parse(openapi).paths as Record<string, Record<string, Op>>).flatMap(
    ([p, item]) =>
      Object.entries(item).map(([m, op]) => ({ method: m, path: p, id: op.operationId })),
  );

describe("skeleton form C", () => {
  it("is form A plus the shell's own files", async () => {
    const a = await filesOf(SOURCE, "a");
    const c = await filesOf(SOURCE, "c");
    for (const [p, content] of a) {
      expect(c.has(p), `${p} is missing from form C`).toBe(true);
      if (!DESCRIBES_THE_SHELL.has(p)) expect(c.get(p), `${p} differs`).toBe(content);
    }
    const extra = [...c.keys()].filter((p) => !a.has(p)).sort();
    expect(extra).toEqual(Object.values(SHELL_FILES).sort());
    const manifest = JSON.parse(c.get("skeleton.json")!);
    expect(manifest.form).toBe("c");
    expect(manifest.agentFiles).toEqual([SHELL_FILES.routes]);
  });

  it("mounts every operation of the contract once, each body answering 501", async () => {
    const c = await filesOf(SOURCE, "c");
    const ops = operationsOf(c.get("contract/openapi.json")!);
    expect(ops.length).toBeGreaterThan(5);
    const routes = c.get(SHELL_FILES.routes)!;
    const mounts = [...routes.matchAll(/mount\(app, operations\.(\w+),/g)].map((m) => m[1]);
    expect(mounts.sort()).toEqual(ops.map((o) => o.id).sort());
    expect(routes.match(/return notImplemented\(c\);/g)?.length).toBe(ops.length);
    const contract = c.get(SHELL_FILES.contract)!;
    for (const o of ops) {
      const decl = new RegExp(
        `\\n  ${o.id}: \\{\\n    method: "${o.method}",\\n    path: "${o.path.replace(/\{([^}]+)\}/g, ":$1")}",`,
      );
      expect(contract, o.id).toMatch(decl);
    }
  });

  it("puts each brief above the route it describes", async () => {
    const c = await filesOf(SOURCE, "c");
    const ops = operationsOf(c.get("contract/openapi.json")!);
    const routes = c.get(SHELL_FILES.routes)!.split("\n");
    const briefs = [...c.keys()].filter((p) => /^briefs\/(?!README).*\.md$/.test(p));
    expect(briefs.length).toBeGreaterThan(3);
    for (const b of briefs) {
      const [, method, route] = /— (\w+) (\S+)$/m.exec(c.get(b)!.split("\n")[0]!)!;
      const at = routes.findIndex((l) => l.trim() === `// brief: ${b}`);
      expect(at, `${b} has no stub`).toBeGreaterThanOrEqual(0);
      const mount = routes.slice(at).find((l) => l.includes("mount(app"))!;
      const op = ops.find((o) => o.method === method!.toLowerCase() && o.path === route)!;
      expect(mount, b).toContain(`operations.${op.id},`);
    }
  });

  it("writes the agent's file once, keeping an existing one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "form-c-"));
    try {
      const model = path.join(dir, "model.ddd");
      fs.writeFileSync(model, asRoot(SOURCE));
      const out = path.join(dir, "out");
      const run = () =>
        execFileSync(
          "node",
          [path.join(ROOT, "bin/cli.js"), "generate", "skeleton", model, "-o", out, "--form", "c"],
          {
            encoding: "utf8",
          },
        );
      run();
      const routes = path.join(out, SHELL_FILES.routes);
      fs.writeFileSync(routes, "// mine\n");
      expect(run()).toMatch(/kept \(yours\): 1/);
      expect(fs.readFileSync(routes, "utf8")).toBe("// mine\n");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a deployable whose platform builds no shell", async () => {
    const r = await skeleton(corpus("tenancy-gated", "dotnet"), { form: "c" });
    expect(r.files).toEqual([]);
    expect(r.error).toMatch(/form C builds a node shell; deployable d is platform dotnet/);
  });

  it("refuses a contract it has no type for with a message naming the place", async () => {
    const model = await buildLoomModel(SOURCE);
    const sys = model.systems[0]!;
    const d = sys.deployables.find((x) => x.name === "d")!;
    const { files } = generateSystemsFromLoom(model);
    const at = "contracts/d.openapi.json";
    const xml = files.get(at)!.replaceAll("application/json", "application/xml");
    const build = () =>
      renderSkeleton({
        files: new Map([...files, [at, xml]]),
        sys: deployableView(sys, d),
        deployable: "d",
        sources: [],
        migrations: [],
        entry: "model.ddd",
        form: "c",
      });
    expect(build).toThrow(SkeletonTargetError);
    expect(build).toThrow(/a request body of application\/xml; form A/);
  });
});

// What leaves a hand-written body.  The booted proof cannot show it: its fill is
// right, and a wrong exit is refused before a server starts.
describe("skeleton form C: a body answers through the contract's types", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });

  /** The shell of `source` on disk, with `bodies` mounted in `src/routes.ts`. */
  const shell = async (source: string, bodies: string): Promise<string> => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "form-c-exits-"));
    dirs.push(dir);
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"), "dir");
    for (const [p, content] of await filesOf(source, "c")) {
      if (!/^(src\/|tsconfig\.json$|package\.json$)/.test(p)) continue;
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), content);
    }
    fs.writeFileSync(
      path.join(dir, SHELL_FILES.routes),
      `import type { Hono } from "hono";
import { operations } from "./contract.js";
import { declaredError, mount, notImplemented, problem, reply } from "./http.js";
export function routes(app: Hono): void {
${bodies}
}
`,
    );
    return dir;
  };

  /** The lines of `src/routes.ts` the shell's own `tsc` refuses. */
  const refused = (dir: string): string[] => {
    const tsc = spawnSync(path.join(ROOT, "node_modules/.bin/tsc"), ["-p", dir], {
      encoding: "utf8",
    });
    const lines = fs.readFileSync(path.join(dir, SHELL_FILES.routes), "utf8").split("\n");
    // `src/db.ts` needs the `pg` types, which are not installed here.
    const at = [...tsc.stdout.matchAll(/src\/routes\.ts\((\d+),/g)].map((m) => Number(m[1]));
    return [...new Set(at)].map((n) => lines[n - 1]!.trim());
  };

  /** The shell's `module`, as the JavaScript it runs as. */
  const load = async (dir: string, module: string) => {
    const js = path.join(dir, "js");
    for (const f of fs.readdirSync(path.join(dir, "src"))) {
      const text = fs.readFileSync(path.join(dir, "src", f), "utf8");
      const { outputText } = ts.transpileModule(text, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      fs.mkdirSync(js, { recursive: true });
      fs.writeFileSync(path.join(js, f.replace(/\.ts$/, ".js")), outputText);
    }
    return import(pathToFileURL(path.join(js, module)).href);
  };

  const row = '{ id: params.id, number: "N-1", passwordHash: "hash-1" }';

  it("takes no `Response` of the body's own, at typecheck and at run time", async () => {
    const own = `mount(app, operations.getInvoiceById, async ({ c, params }) => c.json(${row}));`;
    const dir = await shell(
      SOURCE,
      `${own}
mount(app, operations.destroyInvoice, async ({ c, params }) => problem(c, "not-found", params.id));
mount(app, operations.listInvoices, async ({ c }) => notImplemented(c));`,
    );
    expect(refused(dir)).toEqual([own]);

    const http = await load(dir, "http.js");
    const op = {
      method: "get",
      path: "/row",
      signIn: false,
      params: z.object({}),
      query: z.object({}),
      headers: z.object({}),
      body: null,
      bodyKind: "none",
      responses: { 200: z.object({ id: z.string() }) },
      raw: false,
    };
    const answer = async (body: (r: { c: Context }) => unknown, over = {}) => {
      const app = new Hono();
      http.mount(app, { ...op, ...over }, async (r: { c: Context }) => body(r));
      const res = await app.request("/row");
      return { status: res.status, text: await res.text() };
    };
    const leaky = { id: "1", passwordHash: "hash-1" };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const raw = await answer(({ c }) => c.json(leaky));
    quiet.mockRestore();
    expect(raw.status).toBe(500);
    expect(raw.text).not.toContain("hash-1");
    // `reply` keeps what the contract declares, and drops the rest.
    expect(await answer(() => http.reply(200, leaky))).toEqual({ status: 200, text: '{"id":"1"}' });
    expect((await answer(({ c }) => http.problem(c, "not-found", "gone"))).status).toBe(404);
    // An answer the contract has no type for is the body's own.
    const csv = await answer(({ c }) => c.text("id\n1"), { responses: {}, raw: true });
    expect(csv).toEqual({ status: 200, text: "id\n1" });
  }, 60_000);

  it("takes one where the operation answers a redirect or a body that is not JSON", async () => {
    for (const [fixture, contentType] of [
      ["route-redirect", "redirect"],
      ["route-reply", "text/csv"],
    ] as const) {
      const files = await filesOf(corpus(fixture), "c");
      const stubs = files.get(SHELL_FILES.routes)!;
      expect(stubs).toContain(`${contentType} (a \`Response\` of your own)`);
      const ids = [...stubs.matchAll(/operations\.(\w+), .*\n\s*\/\/ answers (.*)/g)];
      const own = ids.filter((m) => m[2]!.includes("of your own")).map((m) => m[1]!);
      const typed = ids.find((m) => !m[2]!.includes("of your own"))![1]!;
      const mounts = [...own, typed].map(
        (id) => `mount(app, operations.${id}, async ({ c }) => c.body("x"));`,
      );
      expect(own.length).toBeGreaterThan(0);
      expect(refused(await shell(corpus(fixture), mounts.join("\n")))).toEqual([mounts.at(-1)]);
    }
  }, 60_000);

  it("receives a list parameter, a form, a file part, bytes and a header as typed values", async () => {
    const dir = await shell(
      corpus("route-sources"),
      `mount(app, operations.tallied, async ({ query }) => {
  const sizes: number[] = query.sizes;
  const tones: ("Dry" | "Warm")[] | null | undefined = query.tones;
  return reply(200, { ids: query.ids.length, total: sizes.reduce((a, b) => a + b, 0), tones: tones?.length ?? -1, firstDay: query.days[0] ?? null, amount: query.amounts[0] ?? "0" });
});
mount(app, operations.signup, async ({ body }) => reply(200, \`\${body.e_mail} \${body.age + 1}\`));
mount(app, operations.upload, async ({ c, body }) => {
  const cv: File = body.cv;
  if (cv.size > 16) return problem(c, "content-too-large", "the file is too large");
  return reply(200, cv.size + body.caption.length);
});`,
    );
    expect(refused(dir)).toEqual([]);
    const app = new Hono();
    (await load(dir, "routes.js")).routes(app);
    const ask = async (path_: string, init?: RequestInit) => {
      const res = await app.request(path_, init);
      const body = (await res.json()) as { code?: string; errors?: { pointer: string }[] };
      return { status: res.status, body };
    };
    const id = "0f000000-0000-4000-8000-000000000001";
    // One item arrives bare, several repeat the name.
    const tally = await ask(
      `/api/tallied?ids=${id}&sizes=2&sizes=3&tones=Dry&days=2026-01-02&amounts=1.50`,
    );
    expect(tally).toEqual({
      status: 200,
      body: { ids: 1, total: 5, tones: 1, firstDay: "2026-01-02", amount: "1.50" },
    });
    const wrong = await ask(`/api/tallied?ids=${id}&sizes=2&sizes=x&days=2026-01-02&amounts=1`);
    expect(wrong.status).toBe(422);
    expect(wrong.body.errors?.map((e) => e.pointer)).toEqual(["/sizes/1"]);

    const form = (fields: string) =>
      ask("/api/signup", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: fields,
      });
    expect(await form("e_mail=a%40b&age=41")).toEqual({ status: 200, body: "a@b 42" });
    // An empty number is no 0.
    expect((await form("e_mail=a%40b&age=")).status).toBe(422);
    expect((await form("age=41")).body.errors?.map((e) => e.pointer)).toEqual(["/e_mail"]);

    const upload = (size: number) => {
      const parts = new FormData();
      parts.set("cv", new File([new Uint8Array(size)], "cv.pdf"));
      parts.set("caption", "abc");
      return ask("/api/upload", { method: "POST", body: parts });
    };
    expect(await upload(4)).toEqual({ status: 200, body: 7 });
    const large = await upload(17);
    expect([large.status, large.body.code]).toEqual([413, "problem.content-too-large"]);
  }, 60_000);

  it("reads a webhook's bytes and header, and answers an error the model declares", async () => {
    const dir = await shell(
      corpus("webhook-binding"),
      `mount(app, operations.receiveHook, async ({ c, headers, body }) => {
  const payload: Uint8Array = body;
  if (headers["stripe-signature"] !== "ok") {
    return declaredError(c, 401, { type: "/errors/invalid-signature", title: "Invalid Signature", code: "Billing.InvalidSignature.message", detail: String(payload.length) });
  }
  return notImplemented(c);
});`,
    );
    expect(refused(dir)).toEqual([]);
    const app = new Hono();
    (await load(dir, "routes.js")).routes(app);
    const hook = (signature?: string) =>
      app.request("/api/hooks/stripe", {
        method: "POST",
        headers: signature === undefined ? {} : { "Stripe-Signature": signature },
        body: new Uint8Array([0xff, 0x00, 0x7b]),
      });
    const forged = await hook("no");
    expect(forged.headers.get("content-type")).toBe("application/problem+json");
    expect(await forged.json()).toEqual({
      type: "/errors/invalid-signature",
      title: "Invalid Signature",
      status: 401,
      code: "Billing.InvalidSignature.message",
      detail: "3",
      instance: "/api/hooks/stripe",
    });
    expect((await hook("ok")).status).toBe(501);
    const missing = await hook();
    expect(missing.status).toBe(422);
    expect(await missing.text()).toContain("/stripe-signature");
  }, 60_000);

  // `Contact.phone` and `Contact.pin.code` are secret: the caller sends them,
  // no answer carries them.
  it("takes a value object's secret in a request and leaves it out of every answer", async () => {
    const missing = "const { phone }: { phone: string } = held;";
    const dir = await shell(
      corpus("value-object-secret"),
      `mount(app, operations.moveAccount, async ({ body }) => {
  const sent: string = body.to.phone + body.to.pin.code;
  return sent ? reply(204) : reply(204);
});
mount(app, operations.cardAccount, async () =>
  reply(200, { city: "Bern", pin: { slot: 4 }, fee: "4.5" }));
mount(app, operations.boxedAccount, async () => {
  type Held = Extract<Reply<typeof operations.cardAccount>, { answerStatus: 200 }>["answerBody"];
  const held: Held = { city: "Bern", pin: { slot: 4 }, fee: "4.5" };
  ${missing}
  return problem({} as never, "not-found", phone);
});`,
    );
    const routes = path.join(dir, SHELL_FILES.routes);
    fs.writeFileSync(
      routes,
      `import type { Reply } from "./http.js";\n${fs.readFileSync(routes, "utf8")}`,
    );
    expect(refused(dir)).toEqual([missing]);

    const { operations } = await load(dir, "contract.js");
    const contact = { city: "Bern", phone: "88", pin: { slot: 4, code: "c-4" }, fee: "4.5" };
    const body = operations.moveAccount.body;
    expect(body.parse({ to: contact })).toEqual({ to: contact });
    expect(body.safeParse({ to: { ...contact, phone: undefined } }).success).toBe(false);
    const bare = { city: "Bern", pin: { slot: 4 }, fee: "4.5" };
    expect(operations.cardAccount.responses[200].parse(contact)).toEqual(bare);
    // Through the records that hold it: a payload, a row, a list of rows.
    const answers = Object.entries(
      operations as Record<string, { responses: Record<string, z.ZodType | null> }>,
    ).flatMap(([id, o]) => Object.values(o.responses).map((r) => [id, r] as const));
    for (const [id, answer] of answers) {
      if (answer === null) continue;
      const shape = JSON.stringify(z.toJSONSchema(answer, { unrepresentable: "any" }));
      expect(shape, id).not.toMatch(/"(phone|code)"/);
    }
  }, 60_000);
});

describe("skeleton form C: the contract's schemas as zod", () => {
  it("renders the keywords the contract uses", () => {
    expect(
      zodOf(
        {
          type: "object",
          properties: {
            a: { type: ["string", "null"] },
            b: { type: "integer", minimum: 1, default: 1 },
            c: { $ref: "#/components/schemas/C" },
          },
          required: ["a"],
        },
        "json",
        "X",
      ),
    ).toBe(
      'z.object({ "a": z.string().nullable(), "b": z.number().int().min(1).default(1), "c": z.lazy(() => C).optional() })',
    );
    expect(zodOf({ type: ["string", "null"], enum: ["A", null] }, "json", "X")).toBe(
      'z.enum(["A"]).nullable()',
    );
    expect(zodOf({ type: "boolean" }, "text", "q")).toBe(
      'z.enum(["true", "false"]).transform((v) => v === "true")',
    );
    expect(
      zodOf(
        { oneOf: [{ allOf: [{ $ref: "#/components/schemas/A" }, { type: "object" }] }] },
        "json",
        "U",
      ),
    ).toBe("z.intersection(z.lazy(() => A), z.object({}))");
  });

  it("splits a record by direction only where a request takes what an answer leaves out", () => {
    const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
    const secret = { type: "string", writeOnly: true };
    const object = (properties: Record<string, unknown>) => ({
      type: "object",
      properties,
      required: Object.keys(properties),
    });
    const shapes = answerShapes(
      {
        Both: object({ a: { type: "string" }, s: secret }),
        Holder: object({ all: { type: "array", items: { allOf: [ref("Both")] } } }),
        Create: object({ both: ref("Both") }),
        Plain: object({ a: { type: "string" } }),
      },
      [ref("Create"), ref("Plain")],
      [ref("Holder"), ref("Plain")],
    );
    const records = Object.fromEntries(shapes.records);
    expect(Object.keys(records)).toEqual(["Both", "BothAnswer", "Holder", "Create", "Plain"]);
    expect(records.Both).toEqual(object({ a: { type: "string" }, s: secret }));
    expect(records.BothAnswer).toEqual(object({ a: { type: "string" } }));
    expect(records.Holder).toEqual(
      object({ all: { type: "array", items: { allOf: [ref("BothAnswer")] } } }),
    );
    expect(records.Create).toEqual(object({ both: ref("Both") }));
    expect(shapes.answer(ref("Both"))).toEqual(ref("BothAnswer"));
  });

  it("refuses a keyword it does not know, rather than accepting more than the contract", () => {
    expect(() => zodOf({ type: "string", contentEncoding: "base64" }, "json", "X.f")).toThrow(
      ShellSchemaError,
    );
  });
});
