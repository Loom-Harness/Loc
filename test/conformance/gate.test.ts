// The probe executor and the gate's tiers (`src/conformance/run.ts`,
// `gate.ts`, `wire.ts`), driven against an in-memory server.  These pin the
// gate's own decisions — how a verdict is reached, which tier a failure
// counts against, when an expected failure is stale — which no booted tier
// can observe in isolation.  What the probes find on a real server is the
// exit proof's (`exit-proof.test.ts`).

import { describe, expect, it } from "vitest";
import { renderGateReport, runGate } from "../../src/conformance/gate.js";
import type { OpenApiDoc, Probe, ProbeSet } from "../../src/conformance/probes.js";
import type { RunEnv } from "../../src/conformance/run.js";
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
