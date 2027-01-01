import { once } from "node:events";
import { Worker } from "node:worker_threads";
// The probe executor and the gate's tiers (`src/conformance/run.ts`,
// `gate.ts`, `wire.ts`), driven against an in-memory server.  These pin the
// gate's own decisions — how a verdict is reached, which tier a failure
// counts against, when an expected failure is stale — which no booted tier
// can observe in isolation.  What the probes find on a real server is the
// exit proof's (`exit-proof.test.ts`).

import { describe, expect, it } from "vitest";
import { gateFetch } from "../../src/cli/conform/index.js";
import { renderGateReport, runGate } from "../../src/conformance/gate.js";
import type { OpenApiDoc, Probe, ProbeSet } from "../../src/conformance/probes.js";
import { type RunEnv, runProbe } from "../../src/conformance/run.js";
import { checkExchange, validate } from "../../src/conformance/wire.js";

const DOC: OpenApiDoc = {
  paths: {
    "/api/things": {
      post: {
        responses: {
          "201": {
            content: { "application/json": { schema: { $ref: "#/components/schemas/Thing" } } },
          },
          "422": { content: { "application/problem+json": { schema: { type: "object" } } } },
        },
      },
    },
    "/api/things/{id}": {
      get: {
        responses: {
          "200": {
            content: { "application/json": { schema: { $ref: "#/components/schemas/Thing" } } },
          },
          "404": { content: { "application/problem+json": { schema: { type: "object" } } } },
        },
      },
    },
  },
  components: {
    schemas: {
      Thing: {
        type: "object",
        required: ["id", "name"],
        properties: { id: { type: "string", format: "uuid" }, name: { type: "string" } },
      },
    },
  },
};

/** A server holding things per tenant; `leak` makes reads ignore the tenant. */
function fakeServer(opts: { leak?: boolean; intIds?: boolean } = {}) {
  const rows = new Map<string, { tenant: string; name: string }>();
  let n = 0;
  return async (url: string, init: RequestInit): Promise<Response> => {
    const auth = (init.headers as Record<string, string>).authorization ?? "";
    const claims = JSON.parse(auth.replace("Bearer ", "") || "{}") as { tenantId?: string };
    const path = new URL(url).pathname;
    const json = (status: number, body: unknown, ctype = "application/json") =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": ctype } });
    if (init.method === "POST" && path === "/api/things") {
      const body = JSON.parse(String(init.body)) as { name: string };
      const id = opts.intIds ? String(++n) : crypto.randomUUID();
      rows.set(id, { tenant: claims.tenantId ?? "", name: body.name });
      return json(201, { id: opts.intIds ? Number(id) : id, name: body.name });
    }
    const m = /^\/api\/things\/([^/]+)$/.exec(path);
    if (init.method === "GET" && m) {
      const row = rows.get(m[1]!);
      if (!row || (!opts.leak && row.tenant !== claims.tenantId)) {
        return json(404, { code: "problem.not-found" }, "application/problem+json");
      }
      return json(200, { id: m[1], name: row.name });
    }
    return json(404, { code: "problem.no-route" }, "application/problem+json");
  };
}

const PROBE: Probe = {
  id: "P001",
  rule: {
    kind: "tenancy",
    statement: "tenancy: Thing tenantOwned under `tenant: user.tenantId`",
  },
  tier: "model",
  promise: "P-1",
  subject: { aggregate: "Thing" },
  entry: "GET /api/things/{id}",
  title: "another tenant's read answers 404",
  principals: {
    A: { claims: { id: "{{sub}}", tenantId: "{{tenant:A}}" } },
    B: { claims: { id: "{{sub}}", tenantId: "{{tenant:B}}" } },
  },
  steps: [
    {
      role: "setup",
      as: { principal: "A" },
      method: "POST",
      path: "/api/things",
      body: { name: "row-{{run}}" },
      save: { row_id: "/id" },
      expect: [{ kind: "status", in: [201] }],
    },
    {
      role: "attack",
      as: { principal: "B" },
      method: "GET",
      path: "/api/things/{{row_id}}",
      expect: [
        { kind: "status", in: [404] },
        { kind: "absent", values: ["row-{{run}}"] },
        { kind: "json", pointer: "/code", value: "problem.not-found", tier: "convention" },
      ],
    },
  ],
};

const SET: ProbeSet = {
  deployable: "d",
  claimPaths: { id: "sub", tenantId: "org.tenant" },
  tenantFormat: "string",
  signIn: true,
  probes: [PROBE],
  notProbed: [],
  unprobed: [],
};

function env(fetch: RunEnv["fetch"]): RunEnv {
  // Tokens are the claims as JSON: the fake server reads them back.
  const flat = (c: Readonly<Record<string, unknown>>) => {
    const org = (c.org ?? {}) as { tenant?: string };
    return JSON.stringify({ ...c, tenantId: org.tenant });
  };
  return {
    baseUrl: "http://server.test",
    fetch,
    tokens: { mint: async (c) => flat(c), bad: async () => "bad" },
    uuid: () => crypto.randomUUID(),
    runId: "r1",
  };
}

describe("the gate", () => {
  it("passes a server that keeps the rule, minting each principal's claims at their claim paths", async () => {
    const r = await runGate({ set: SET, openapi: DOC, env: env(fakeServer()) });
    expect(r.results.map((x) => [x.id, x.verdict])).toEqual([["P001", "pass"]]);
    expect(r.verdict).toBe("pass");
    expect(r.wire).toEqual([]);
  });

  it("fails a server that breaks the rule, naming the rule and the request", async () => {
    const r = await runGate({ set: SET, openapi: DOC, env: env(fakeServer({ leak: true })) });
    expect(r.verdict).toBe("fail");
    const [res] = r.results;
    expect(res!.rule.statement).toBe(PROBE.rule.statement);
    expect(res!.failures[0]!.message).toMatch(/expected 404, got 200 — GET \/api\/things\/.* as B/);
    // The report names the broken promise, then the probe as detail.
    expect(renderGateReport(r).split("\n")[0]).toBe("FAIL P-1 Visibility law");
  });

  // A length rule bounds the text, so the row carries a fixed-length one.
  it("fails a leak of a row whose text has a fixed length", async () => {
    const name = "{{text:12:row-name}}";
    const [seed, attack] = PROBE.steps;
    const fixed: Probe = {
      ...PROBE,
      steps: [
        { ...seed!, body: { name } },
        { ...attack!, expect: [{ kind: "absent", values: [name] }] },
      ],
    };
    const verdict = async (leak: boolean) =>
      (await runProbe(SET, fixed, env(fakeServer({ leak })))).verdict;
    expect(await verdict(false)).toBe("pass");
    expect(await verdict(true)).toBe("fail");
  });

  it("fails the contract tier on an answer the document does not allow", async () => {
    const r = await runGate({ set: SET, openapi: DOC, env: env(fakeServer({ intIds: true })) });
    expect(r.tiers.contract.failed).toBeGreaterThan(0);
    expect(r.wire[0]!.message).toMatch(/\/id: expected string/);
    expect(r.verdict).toBe("fail");
  });

  it("reports an error, not a verdict on the rule, when the setup is refused", async () => {
    const refuse: RunEnv["fetch"] = async () => new Response("{}", { status: 500 });
    const r = await runGate({ set: SET, openapi: DOC, env: env(refuse) });
    expect(r.results[0]!.verdict).toBe("error");
    expect(r.verdict).toBe("fail");
  });

  it("excuses a listed failure, and fails an expectation that no longer fails", async () => {
    const expected = [{ rule: PROBE.rule.statement, issue: "#1" }];
    const leaking = await runGate({
      set: SET,
      openapi: DOC,
      env: env(fakeServer({ leak: true })),
      expected,
    });
    expect(leaking.expected.map((e) => e.issue)).toEqual(["#1"]);
    expect(leaking.verdict).toBe("pass");
    const fixed = await runGate({ set: SET, openapi: DOC, env: env(fakeServer()), expected });
    expect(fixed.stale).toEqual(expected);
    expect(fixed.verdict).toBe("fail");
  });

  it("reports a convention without failing the gate", async () => {
    const noCode: RunEnv["fetch"] = async (url, init) => {
      const res = await fakeServer()(url, init);
      if (res.status !== 404) return res;
      return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
    };
    const r = await runGate({ set: SET, openapi: DOC, env: env(noCode) });
    expect(r.verdict).toBe("pass");
    expect(r.conventions.join("\n")).toMatch(/expected \/code = "problem.not-found"/);
    expect(r.conventions.join("\n")).toMatch(/not application\/problem\+json/);
  });
});

// The answer and the check both hold a value object: its members are filled in
// and compared one by one.
describe("a create whose body names another tenant", () => {
  const create = {
    as: { principal: "A" },
    method: "POST",
    path: "/api/things",
    expect: [{ kind: "status", in: [201] }],
  } as const;
  const forged: Probe = {
    ...PROBE,
    steps: [
      {
        ...create,
        role: "attack",
        body: { name: "row-{{run}}", tenantId: "{{tenant:B}}" },
        save: { row_id: "/id" },
        expect: [{ kind: "status", in: [201, 422] }],
      },
      { ...create, role: "setup", after: "refused", body: { name: "row-{{run}}" } },
      {
        role: "check",
        after: "accepted",
        as: { principal: "B" },
        method: "GET",
        path: "/api/things/{{row_id}}",
        expect: [{ kind: "status", in: [404] }],
      },
    ],
  };
  type Create = (body: { name: string; tenantId?: string }) => Response | "ignore" | "obey";
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  /** A right server but for its create, which does as `create` says; the
   *  verdict, and the requests it got. */
  async function judge(onCreate: Create) {
    const right = fakeServer();
    const sent: string[] = [];
    const fetch: RunEnv["fetch"] = async (url, init) => {
      sent.push(init.method!);
      if (init.method !== "POST") return right(url, init);
      const body = JSON.parse(String(init.body)) as { name: string; tenantId?: string };
      const done = onCreate(body);
      if (done === "ignore" || (done === "obey" && !body.tenantId)) return right(url, init);
      if (done !== "obey") return done;
      const authorization = `Bearer ${JSON.stringify({ tenantId: body.tenantId })}`;
      return right(url, { ...init, headers: { authorization } });
    };
    const r = await runProbe(SET, forged, env(fetch));
    return { verdict: r.verdict, message: r.failures[0]?.message ?? "", sent };
  }

  it("passes a server that ignores the field, and one that refuses it", async () => {
    expect(await judge(() => "ignore")).toMatchObject({ verdict: "pass", sent: ["POST", "GET"] });
    expect(await judge((b) => (b.tenantId ? answer(422, {}) : "ignore"))).toMatchObject({
      verdict: "pass",
      sent: ["POST", "POST"],
    });
  });

  it("fails a server that writes the tenant the body names", async () => {
    const r = await judge(() => "obey");
    expect(r.verdict).toBe("fail");
    expect(r.message).toMatch(/expected 404, got 200/);
  });

  it("judges nothing where the create is refused without the field as well", async () => {
    const r = await judge(() => answer(422, {}));
    expect(r.verdict).toBe("error");
    expect(r.message).toMatch(/expected 201, got 422/);
  });

  it("judges nothing where the create is taken and answers no id", async () => {
    const r = await judge(() => answer(201, {}));
    expect(r.verdict).toBe("error");
    expect(r.message).toMatch(/no earlier answer gave \{\{row_id\}\}/);
  });
});

describe("a check on a value object", () => {
  const home = { street: "row-street-{{run}}", fee: "1.00" };
  const readAs = (answer: (run: string) => unknown, c: "json" | "jsonNot") => {
    const probe: Probe = {
      ...PROBE,
      steps: [
        {
          role: "check",
          as: { principal: "A" },
          method: "GET",
          path: "/api/things/{{run}}",
          expect: [{ kind: c, pointer: "/home", value: home }],
        },
      ],
    };
    const fetch = async (url: string) =>
      new Response(JSON.stringify({ home: answer(new URL(url).pathname.split("/").at(-1)!) }));
    return runProbe(SET, probe, env(fetch)).then((r) => r.verdict);
  };
  const right = (run: string) => ({ note: null, fee: "1.0000", street: `row-street-${run}` });

  it("passes the value a caller may see, and fails another", async () => {
    expect(await readAs(right, "json")).toBe("pass");
    expect(await readAs(() => null, "json")).toBe("fail");
    expect(await readAs((run) => ({ ...right(run), fee: "2.00" }), "json")).toBe("fail");
  });

  it("fails the value a caller may not see, and passes a masked one", async () => {
    expect(await readAs(right, "jsonNot")).toBe("fail");
    expect(await readAs(() => null, "jsonNot")).toBe("pass");
  });
});

describe("what no probe looked at", () => {
  const unprobed = [
    { aggregate: "Contact", what: "isolation" as const, reasons: ["no values found"] },
  ];

  it("is named beside a pass, on a line of its own and on the last one", async () => {
    const set = { ...SET, unprobed };
    const r = await runGate({ set, openapi: DOC, env: env(fakeServer()) });
    expect(r.verdict).toBe("pass");
    const lines = renderGateReport(r).trimEnd().split("\n");
    expect(lines).toContain(
      "NOT CHECKED no probe asks whether another tenant reaches Contact; nothing else looked at it — no values found",
    );
    expect(lines.at(-1)).toContain("PASS");
    expect(lines.at(-1)).toContain("NOT CHECKED by a probe: Contact");
  });

  it("is not mentioned where the probes looked at everything", async () => {
    const r = await runGate({ set: SET, openapi: DOC, env: env(fakeServer()) });
    expect(renderGateReport(r)).not.toContain("NOT CHECKED");
  });
});

describe("the wire tier", () => {
  it("refuses an undeclared status and an undeclared operation", () => {
    const x = { probe: "P", method: "GET", path: "/api/things/1", headers: {}, body: "" };
    expect(checkExchange(DOC, { ...x, status: 500 })[0]!.message).toMatch(
      /status 500 is not declared/,
    );
    expect(checkExchange(DOC, { ...x, method: "DELETE", status: 204 })[0]!.message).toMatch(
      /declares no such operation/,
    );
  });

  it("checks formats, required fields and alternatives", () => {
    const thing = DOC.components!.schemas!.Thing;
    expect(validate(DOC, thing, { id: "nope", name: "x" }, "")).toEqual([
      '/id: "nope" is not a uuid',
    ]);
    expect(validate(DOC, thing, { id: crypto.randomUUID() }, "")).toEqual([
      "/name: required but absent",
    ]);
    expect(validate(DOC, { oneOf: [{ type: "string" }, { type: "null" }] }, 3, "")).toEqual([
      "/: matches none of the oneOf alternatives",
    ]);
  });

  // One component serves the request and the answer.
  it("asks an answer to leave a write-only member out", () => {
    const contact = {
      type: "object",
      required: ["city", "phone", "pin"],
      properties: {
        city: { type: "string" },
        phone: { type: "string", writeOnly: true },
        pin: { allOf: [{ type: "object" }], writeOnly: true },
      },
    };
    expect(validate(DOC, contact, { city: "Oslo" }, "")).toEqual([]);
    expect(validate(DOC, contact, { city: "Oslo", phone: "555", pin: {} }, "")).toEqual([
      "/phone: write-only, but answered",
      "/pin: write-only, but answered",
    ]);
    expect(validate(DOC, contact, {}, "")).toEqual(["/city: required but absent"]);
  });
});

describe("the server's own OpenAPI document", () => {
  const served = (thing: Record<string, unknown>): OpenApiDoc => ({
    ...DOC,
    components: { schemas: { Thing: { type: "object", properties: thing } } },
  });
  const uuid = { type: "string", format: "uuid" };
  const notesOf = async (doc: OpenApiDoc | undefined) => {
    const r = await runGate({
      set: SET,
      openapi: DOC,
      env: env(fakeServer()),
      ...(doc ? { served: doc } : {}),
    });
    return { verdict: r.verdict, notes: r.conventions };
  };

  it("is noted, and fails nothing, where it does not type an answer as the reference does", async () => {
    expect(await notesOf(served({ id: uuid, name: {} }))).toEqual({
      verdict: "pass",
      notes: [
        "served document: POST /api/things 201.name: no type served, string declared",
        "served document: GET /api/things/{id} 200.name: no type served, string declared",
      ],
    });
    expect((await notesOf(served({ id: uuid }))).notes[0]).toBe(
      "served document: POST /api/things 201.name: declared, not served",
    );
  });

  it("may spell an absent value its own way, and may be missing", async () => {
    const nullable = { oneOf: [{ type: "string" }, { type: "null" }] };
    expect((await notesOf(served({ id: uuid, name: nullable }))).notes).toEqual([]);
    expect((await notesOf(undefined)).notes).toEqual([]);
  });
});

describe("the gate's connection to the server", () => {
  /** A server on a thread of its own, so it runs while the test blocks. */
  async function serving(use: (url: string) => Promise<void>): Promise<void> {
    const server = new Worker(
      `const { createServer } = require("node:http");
       const server = createServer((req, res) => {
         // Refuses an upload before it has read it.
         if (req.url === "/files") return res.writeHead(401).end();
         req.resume().on("end", () => res.end());
       });
       server.keepAliveTimeout = 3000;
       server.listen(0, "127.0.0.1", () => {
         require("node:worker_threads").parentPort.postMessage(server.address().port);
       });`,
      { eval: true },
    );
    try {
      const [port] = await once(server, "message");
      await use(`http://127.0.0.1:${port}`);
    } finally {
      await server.terminate();
    }
  }

  it("is not one the server closed while the gate was busy", async () => {
    await serving(async (url) => {
      const post = async () => (await gateFetch(url, { method: "POST", body: "{}" })).text();
      // `fetch` itself minds the server's limit, but only while the event loop turns,
      // and only the second wait hits the moment it does not.
      for (let wait = 0; wait < 2; wait++) {
        await post();
        const until = Date.now() + 4300;
        while (Date.now() < until);
        await expect(post()).resolves.toBe("");
      }
    });
  }, 30_000);

  it("stays open until an upload the server refuses early is sent", async () => {
    await serving(async (url) => {
      for (let i = 0; i < 50; i++) {
        const body = new FormData();
        body.append("file", new Blob(["x".repeat(2000)]), "a.txt");
        expect((await gateFetch(`${url}/files`, { method: "POST", body })).status).toBe(401);
      }
    });
  }, 15_000);
});
