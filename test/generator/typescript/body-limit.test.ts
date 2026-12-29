// The emitted `limitBody` and the limits the emitted app gives it, run: which
// request bodies are read, and how much of a refused one.  No booted case can
// see how much was read, and none sends a megabyte.

import { createRequire } from "node:module";
import { Hono } from "hono";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { DEFAULT_BODY_LIMIT, DEFAULT_UPLOAD_LIMIT } from "../../../src/ir/plan/body-limit.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const model = (members: string, extra = "") => `system Shop {
  subdomain Core {
    context Work has handlers { ${members} }
  }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  resource state { for: Work, kind: state, use: pg }
  ${extra}
  deployable d { platform: node contexts: [Work] dataSources: [state${extra ? ", files" : ""}] serves: WorkApi port: 4000 }
}
language Domain { term Entry { plural: Entries } }`;

const PLAIN = model("aggregate Entry has crud { note: string }");

const emitted = async (source: string, file: string): Promise<string> =>
  [...(await generateSystemFiles(source))].find(([p]) => p.endsWith(`d/${file}`))![1];

type LimitBody = (maxFor: (path: string) => number) => Parameters<Hono["use"]>[1];

async function moduleOf(file: string, local: Record<string, unknown> = {}): Promise<unknown> {
  const js = ts.transpileModule(await emitted(PLAIN, file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const external = createRequire(import.meta.url);
  const require = (id: string) => local[id] ?? external(id);
  const mod = { exports: {} };
  new Function("require", "module", "exports", js)(require, mod, mod.exports);
  return mod.exports;
}

async function limitBody(): Promise<LimitBody> {
  const wire = await moduleOf("platform/wire.ts");
  const params = await moduleOf("kernel/problem-params.ts");
  const problems = await moduleOf("platform/problem-details.ts", {
    "./wire": wire,
    "../kernel/problem-params": params,
  });
  return (problems as { limitBody: LimitBody }).limitBody;
}

/** An app that echoes how many bytes its handler read. */
async function app(max: number) {
  const a = new Hono();
  a.use(
    "*",
    (await limitBody())(() => max),
  );
  a.post("/echo", async (c) => c.text(String((await c.req.arrayBuffer()).byteLength)));
  return a;
}

/** A body sent in `n` chunks of ten bytes, counting the chunks taken. */
function chunked(n: number) {
  const taken = { chunks: 0 };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(ctl) {
        if (taken.chunks === n) return ctl.close();
        taken.chunks++;
        ctl.enqueue(new Uint8Array(10));
      },
    },
    { highWaterMark: 0 },
  );
  return { body, taken };
}

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request("http://d/echo", {
    method: "POST",
    body,
    headers,
    duplex: "half",
  } as RequestInit);

describe("the emitted request-body limit", async () => {
  const a = await app(100);

  it("reads a body of the maximum, stated or counted, and passes it on whole", async () => {
    const stated = await a.request(post("x".repeat(100), { "content-length": "100" }));
    expect([stated.status, await stated.text()]).toEqual([200, "100"]);
    const counted = await a.request(post(chunked(10).body));
    expect([counted.status, await counted.text()]).toEqual([200, "100"]);
  });

  it("refuses a stated length over it without reading", async () => {
    const { body, taken } = chunked(50);
    expect((await a.request(post(body, { "content-length": "500" }))).status).toBe(413);
    expect(taken.chunks).toBe(0);
  });

  it("stops counting a chunked body one chunk past it", async () => {
    const { body, taken } = chunked(1000);
    expect((await a.request(post(body))).status).toBe(413);
    expect(taken.chunks).toBe(11);
  });
});

describe("the refusal of the emitted limitBody", () => {
  it.each([
    [100, "100 bytes"],
    [1.5 * 1024 * 1024, "1.5 MB"],
    [DEFAULT_UPLOAD_LIMIT, "25 MB"],
  ])("names a limit of %d as a person reads it", async (max, said) => {
    const a = new Hono();
    a.use(
      "*",
      (await limitBody())(() => max),
    );
    a.onError((err, c) => c.text(err.message, 413));
    const res = await a.request(post("x", { "content-length": String(max + 1) }));
    expect(await res.text()).toBe(`The request body is larger than ${said}.`);
  });
});

describe("the limits of the emitted app", () => {
  it("stand before everything else that reads a body", async () => {
    const source = await emitted(PLAIN, "host/app.ts");
    const at = (s: string) => {
      expect(source, s).toContain(s);
      return source.indexOf(s);
    };
    expect(at("limitBody(() => maxBody)")).toBeLessThan(at('app.use("*", emptyBodyAsEmptyObject)'));
    expect(at("limitBody(() => maxBody)")).toBeLessThan(
      at("idempotencyKeys(db, inOneTransaction)"),
    );
    expect(source).toContain(`process.env.MAX_BODY_BYTES ?? ${DEFAULT_BODY_LIMIT})`);
  });

  it("leave room for the bytes a request declares", async () => {
    const source = await emitted(
      model(`aggregate Entry has crud { note: string }
        command Attach { blob: bytes(max: 3000000), note: string }
        commandHandler Attach(cmd: Attach): string { return cmd.note }`),
      "host/app.ts",
    );
    expect(source).toContain(`${DEFAULT_BODY_LIMIT}) + 4000000;`);
  });

  it("give uploads a limit of their own", async () => {
    const source = await emitted(
      model(
        "aggregate Entry has crud { note: string  scan: File }",
        "storage up { type: localDisk } resource files { for: Work, kind: objectStore, use: up }",
      ),
      "host/app.ts",
    );
    expect(source).toContain(`process.env.MAX_UPLOAD_BYTES ?? ${DEFAULT_UPLOAD_LIMIT})`);
    expect(source).toContain('path === "/files" || path === "/api/files" ? maxUpload : maxBody');
  });

  it("stop the start on an upload limit a file's `int` size cannot hold", async () => {
    const source = await emitted(
      model(
        "aggregate Entry has crud { note: string  scan: File }",
        "storage up { type: localDisk } resource files { for: Work, kind: objectStore, use: up }",
      ),
      "host/app.ts",
    );
    const read = source.slice(
      source.indexOf("const maxUpload ="),
      source.indexOf('app.use("*", limitBody('),
    );
    const start = (value?: string): number =>
      new Function("process", `${read}\nreturn maxUpload;`)({ env: { MAX_UPLOAD_BYTES: value } });
    expect(start()).toBe(DEFAULT_UPLOAD_LIMIT);
    expect(start("2147483647")).toBe(2147483647);
    // Text that is no number would otherwise lift the limit.
    for (const refused of ["2147483648", "2GB"])
      expect(() => start(refused), refused).toThrow(
        `MAX_UPLOAD_BYTES must be a number of bytes up to 2147483647: a file's size is a 32-bit integer. Got "${refused}".`,
      );
  });
});
