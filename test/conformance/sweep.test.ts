// The attack sweep's core, against a small in-memory app: a correct app has no
// finding, and each planted leak is found and named by its rule, side, subject
// and route.  The booted proof is `test/behavioral/run-leaks.mjs`.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { type GateReport, renderGateReport, withSweep } from "../../src/conformance/gate.js";
import type { OpenApiDoc } from "../../src/conformance/probes.js";
import {
  findingKey,
  type Row,
  runSweep,
  type SweepAnswer,
  type SweepCaller,
  type SweepHost,
  type SweepRequest,
} from "../../src/conformance/sweep.js";
import { hasSomethingToProtect, sweepFacts } from "../../src/conformance/sweep-facts.js";
import { httpSweepHost, mergedDocument, notSweepable } from "../../src/conformance/sweep-http.js";
import { setDeclaredPlurals } from "../../src/util/naming.js";
import { buildLoomModel } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";
import { theSystem } from "../_helpers/system-view.js";

const BEHAVIORAL = join(__dirname, "..", "behavioral");

const MODEL = `
system Fake {
  roles { hr staff }
  user { id: guid  tenantId: Org id  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Work has handlers {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      policy { write Org requires currentUser.role == hr }
      aggregate Emp is tenantOwned, optimisticallyConcurrent {
        name: string
        salary: int mask unless currentUser.role == hr
        create(name: string, salary: int) { }
        operation rename(name: string) requires currentUser.role == hr { name := name }
        destroy requires currentUser.role == hr { }
      }
    }
  }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  resource state { for: Work, kind: state, use: pg }
  deployable d {
    platform: node
    contexts: [Work]
    resources: [state]
    serves: WorkApi
    port: 4000
    auth: required
    tenant: user.tenantId
  }
}`;

async function facts(model = MODEL) {
  const loom = await buildLoomModel(withPlurals(model));
  const sys = theSystem(loom);
  return sweepFacts(
    sys,
    sys.deployables[0]!,
    sys.subdomains.flatMap((s) => s.contexts),
  );
}

/** The same model, with a stored file that only `hr` may read. */
const FILE_MODEL = MODEL.replace(
  "salary: int mask unless currentUser.role == hr",
  "scan: File mask unless currentUser.role == hr",
)
  .replace("create(name: string, salary: int) { }", "create(name: string, scan: File) { }")
  .replace("{ type: postgres }", "{ type: postgres }\n  storage disk { type: localDisk }")
  .replace("use: pg }", "use: pg }\n  resource files { for: Work, kind: objectStore, use: disk }")
  .replace("[state]", "[state, files]");

type FileLeak =
  | "download open to every tenant"
  | "download open to the masked"
  | "foreign key accepted"
  | "masked key accepted"
  | "no upload"
  | "upload not kept";

/** The forms a server may give a file's key. */
const KEYS = {
  uuid: (n: number) => `0000000${n % 10}-0000-4000-9000-${String(n).padStart(12, "0")}`,
  opaque: (n: number) => `Tenant~Part~File:${n}.end`,
};

/** What a sweep with no database says it left out. */
const NO_SHARED_KEYS = "a request key two callers share, because nothing is put back after a write";

/** `POST /files`, `GET /files/{key}` and `POST /emps`, with no database. */
function fakeFiles(leak?: FileLeak, keyOf = KEYS.uuid): SweepHost {
  const files = new Map<string, { text: string; tenant: string; by: unknown }>();
  const emps = new Map<string, Row>();
  const string = { type: "string" };
  const file = {
    type: "object",
    properties: { url: string, key: string, contentType: string, size: { type: "integer" } },
  };
  const schema = { type: "object", properties: { scan: file }, required: ["scan"] };
  const post = { requestBody: { content: { "application/json": { schema } } } };
  const json = (status: number, body?: unknown): SweepAnswer => ({
    status,
    headers: {},
    body: body === undefined ? "" : JSON.stringify(body),
  });
  const { random } = fakeApp();
  return {
    openapi: { paths: { "/emps": { post } } } as unknown as OpenApiDoc,
    random,
    async send(caller, req) {
      if (!caller.claims) return json(401);
      const tenant = String(caller.claims.tenantId);
      if (req.file !== undefined) {
        if (leak === "no upload") return json(404);
        const key = keyOf(files.size);
        files.set(key, { text: req.file, tenant, by: caller.claims.id });
        return json(201, { url: `/files/${key}`, key, contentType: "text/plain", size: 12 });
      }
      if (req.method === "GET") {
        const f = files.get(decodeURIComponent(req.path.replace("/files/", "")));
        if (!f || (f.tenant !== tenant && leak !== "download open to every tenant")) {
          return json(404);
        }
        const masked = caller.claims.role !== "hr" && leak !== "download open to the masked";
        return masked ? json(403) : { status: 200, headers: {}, body: f.text };
      }
      const { scan } = req.body as { scan: { key: string } };
      const file = files.get(scan.key);
      const named = [...emps.values()].some((e) => (e.scan as typeof scan)?.key === scan.key);
      const foreign = file && file.tenant !== tenant && leak !== "foreign key accepted";
      const masked =
        named &&
        file?.tenant === tenant &&
        file.by !== caller.claims.id &&
        caller.claims.role !== "hr" &&
        leak !== "masked key accepted";
      if (foreign || masked) return json(422);
      const id = `0000000${emps.size % 10}-0000-4000-8000-${String(emps.size).padStart(12, "0")}`;
      emps.set(id, { id, tenant_id: tenant, scan: leak === "upload not kept" ? null : scan });
      return json(201, { id });
    },
    listen: async () => ({ text: () => "", close: async () => {} }),
    snapshot: async () => new Map([["work.emps", new Map(emps)]]),
  };
}

type Leak =
  | "unscoped list"
  | "masked field answered"
  | "masked field in a header"
  | "masked field in a frame"
  | "route missing from the document"
  | "masked field in a refusal"
  | "ungated rename"
  | "ungated delete"
  | "refused but written"
  | "foreign update"
  | "unscoped for an unknown tenant";

/** `GET/POST /emps`, `GET/DELETE /emps/{id}`, `POST /emps/{id}/rename`. */
function fakeApp(leak?: Leak): SweepHost {
  type Emp = { id: string; tenant_id: string; name: string; salary: number; created_by: unknown };
  let emps = new Map<string, Emp>();
  const orgs = new Map<string, Row>();
  let frames: ((e: Emp) => void)[] = [];
  let seed = 7;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  let ids = 0;
  const json = (status: number, body?: unknown, headers = {}): SweepAnswer => ({
    status,
    headers,
    body: body === undefined ? "" : JSON.stringify(body),
  });
  const wire = (e: Emp, hr: boolean) => ({
    id: e.id,
    name: e.name,
    salary: hr || leak === "masked field answered" ? e.salary : null,
  });
  const id = { name: "id", in: "path", schema: { type: "string", format: "uuid" } };
  const body = (properties: object) => ({
    content: {
      "application/json": {
        schema: { type: "object", properties, required: Object.keys(properties) },
      },
    },
  });
  const openapi = {
    paths: {
      "/emps": {
        get: {},
        post: { requestBody: body({ name: { type: "string" }, salary: { type: "integer" } }) },
      },
      "/emps/{id}": { get: { parameters: [id] }, delete: { parameters: [id] } },
      "/emps/{id}/rename": {
        post: { parameters: [id], requestBody: body({ name: { type: "string" } }) },
      },
    },
  } as unknown as OpenApiDoc;

  function answer(caller: SweepCaller, req: SweepRequest): SweepAnswer {
    if (!caller.claims) return json(401);
    const tenant = String(caller.claims.tenantId);
    const hr = caller.claims.role === "hr";
    const [, , rowId, action] = req.path.split("/");
    const input = (req.body ?? {}) as Partial<Emp>;
    if (req.path === "/events") return { status: 200, headers: {}, body: "", stream: true };
    if (req.path === "/debug") return json(200, [...emps.values()]);
    if (!rowId) {
      if (req.method === "GET") {
        const seen = [...emps.values()].filter(
          (e) =>
            leak === "unscoped list" ||
            (leak === "unscoped for an unknown tenant" && !orgs.has(tenant)) ||
            e.tenant_id === tenant,
        );
        return json(
          200,
          seen.map((e) => wire(e, hr)),
        );
      }
      const e: Emp = {
        id: `0000000${++ids % 10}-0000-4000-8000-${String(ids).padStart(12, "0")}`,
        tenant_id: tenant,
        name: String(input.name),
        salary: Number(input.salary),
        created_by: caller.claims.id,
      };
      emps.set(e.id, e);
      for (const f of frames) f(e);
      return json(201, { id: e.id });
    }
    const e = emps.get(rowId);
    if (!e || (e.tenant_id !== tenant && !(leak === "foreign update" && action))) return json(404);
    if (req.method === "DELETE") {
      if (!hr && leak !== "ungated delete") return json(403);
      emps.delete(rowId);
      return json(204);
    }
    if (action === "rename") {
      if (leak === "masked field in a refusal" && !hr) {
        return json(422, { errors: [{ params: { salary: e.salary } }] });
      }
      const refused = !hr && leak !== "ungated rename" && leak !== "foreign update";
      if (!refused || leak === "refused but written") {
        emps.set(rowId, { ...e, name: String(input.name) });
      }
      return json(refused ? 403 : 204);
    }
    return json(
      200,
      wire(e, hr),
      leak === "masked field in a header" ? { "x-pay": `${e.salary}` } : {},
    );
  }

  const tables = () =>
    new Map<string, Map<string, Row>>([
      ["work.emps", new Map([...emps].map(([k, v]) => [k, { ...v }]))],
      ["work.orgs", new Map(orgs)],
    ]);
  return {
    openapi,
    mounted: [
      { method: "GET", path: "/events" },
      ...(leak === "route missing from the document" ? [{ method: "GET", path: "/debug" }] : []),
    ],
    random,
    send: async (caller, req) => answer(caller, req),
    async listen(caller) {
      let text = "";
      if (caller.claims) {
        const { tenantId } = caller.claims;
        frames.push((e) => {
          if (e.tenant_id !== tenantId) return;
          text += `data: ${JSON.stringify({ name: e.name, ...(leak === "masked field in a frame" ? { salary: e.salary } : {}) })}\n\n`;
        });
      }
      return {
        text: () => text,
        close: async () => {
          frames = [];
        },
      };
    },
    snapshot: async () => tables(),
    db: {
      async restore(to) {
        emps = new Map([...to.get("work.emps")!].map(([k, v]) => [k, v as unknown as Emp]));
      },
      async update(_table, key, set) {
        emps.set(key, { ...emps.get(key)!, ...set });
      },
      async insert(table, values) {
        if (table !== "orgs") return false;
        orgs.set(String(values.id), values);
        return true;
      },
    },
  };
}

describe("what the sweep asks about gated rows", () => {
  const asked = async (criterion: string, org = "", params = "()") =>
    (
      await facts(
        MODEL.replace(
          "policy { write Org requires currentUser.role == hr }",
          `policy { write Org requires currentUser.role == hr  read Emp requires currentUser.role == hr }
          criterion C${params} of Org = ${criterion}`,
        ).replace("has crud { name: string }", `has crud { name: string  ${org} }`),
      )
    ).asks;
  const ROW = "exists Emp as e where e.name == this.name and e.salary > 3";

  it("the columns the two rows must share", async () => {
    const equal = [{ asked: "name", about: "name" }];
    expect(await asked(`name != "" and not (${ROW})`)).toEqual([
      { asked: "Emp", about: "Org", equal, sent: [] },
    ]);
  });

  it("the columns compared with what the caller sends", async () => {
    const own = "exists Emp as e where p == e.name and e.salary > 3";
    expect(await asked(own, "", "(p: string)")).toEqual([
      { asked: "Emp", about: "Org", equal: [], sent: ["name"] },
    ]);
  });

  it.each([
    ["a row the author publishes", `exposed(${ROW})`, ""],
    ["a row that decides which rows a caller has", ROW, `filter ${ROW}`],
  ])("nothing about %s", async (_, criterion, org) => {
    expect(await asked(criterion, org)).toEqual([]);
  });
});

describe("the attack sweep", () => {
  it("finds nothing on an app that keeps every rule, and reaches every route", async () => {
    const r = await runSweep(await facts(), fakeApp());
    expect(r.findings).toEqual([]);
    expect(r.notReached).toEqual([]);
    expect(r.unmarked).toEqual([]);
    expect(r.unlisted).toEqual(["GET /events"]);
    expect(r.callers).toHaveLength(7);
    // A signed-in user of no tenant asks too.
    expect(r.callers.at(-1)).toMatch(/^nowhere/);
  });

  const PLANTS: readonly [Leak, string][] = [
    ["unscoped list", "tenancy read Emp GET /emps"],
    ["masked field answered", "mask read Emp.salary GET /emps/{id}"],
    ["masked field in a header", "mask read Emp.salary GET /emps/{id}"],
    ["masked field in a frame", "mask stream Emp.salary GET /events"],
    ["masked field in a refusal", "mask read Emp.salary POST /emps/{id}/rename"],
    ["route missing from the document", "tenancy read Emp GET /debug"],
    ["ungated rename", "gate write Emp POST /emps/{id}/rename"],
    ["ungated delete", "gate write Emp DELETE /emps/{id}"],
    ["refused but written", "gate write Emp POST /emps/{id}/rename"],
    ["foreign update", "tenancy write Emp POST /emps/{id}/rename"],
    ["unscoped for an unknown tenant", "tenancy read Emp GET /emps"],
  ];
  for (const [leak, key] of PLANTS) {
    it(`finds a planted leak: ${leak}`, async () => {
      const r = await runSweep(await facts(), fakeApp(leak));
      expect(r.findings.map(findingKey)).toContain(key);
    });
  }

  it("takes another tenant's id for a reference, but not in a field declared `string`", async () => {
    /** The app, whose rename by tenant B stores the id of a row of tenant A. */
    const storing = (): SweepHost => {
      const app = fakeApp();
      let theirs: string | undefined;
      return {
        ...app,
        async send(caller, req) {
          const swap = theirs && caller.tenant === "B" && req.path.endsWith("/rename");
          const a = await app.send(caller, swap ? { ...req, body: { name: theirs } } : req);
          if (caller.tenant === "A" && req.path === "/emps" && a.status === 201)
            theirs ??= (JSON.parse(a.body) as { id: string }).id;
          return a;
        },
      };
    };
    const f = await facts();
    const key = "reference write Emp.name POST /emps/{id}/rename";
    expect((await runSweep(f, storing())).findings.map(findingKey)).not.toContain(key);
    const untyped = { ...f, tables: f.tables.map(({ texts: _, ...t }) => t) };
    expect((await runSweep(untyped, storing())).findings.map(findingKey)).toContain(key);
  });

  describe("the reference a caller gives an event", () => {
    const EVENTS = MODEL.replace(
      "context Work has handlers {",
      `context Work has handlers {
      event Announced { to: Org id  note: string }
      event Told is tenantOwned { to: Org id }`,
    );

    /** The app with `POST /announce`, after which every stream holds one frame that carries
     *  the id sent as `to`, or an employee's id that nobody sent. */
    function announcing(frame: (sent: string) => object, event: string, unsent = false): SweepHost {
      const app = fakeApp();
      const to = { type: "string", format: "uuid" };
      const schema = { type: "object", properties: { to }, required: ["to"] };
      const frames: string[] = [];
      const bodies: string[] = [];
      const employees = new Set<string>();
      const tell = (id: string) => `event: ${event}\ndata: ${JSON.stringify(frame(id))}\n\n`;
      return {
        ...app,
        openapi: {
          paths: {
            ...app.openapi.paths,
            "/announce": {
              post: { requestBody: { content: { "application/json": { schema } } } },
            },
          },
        } as unknown as OpenApiDoc,
        async send(caller, req) {
          bodies.push(JSON.stringify(req.body ?? ""));
          if (req.path !== "/announce") {
            const a = await app.send(caller, req);
            if (a.status === 201) employees.add(JSON.parse(a.body).id);
            return a;
          }
          if (!caller.claims) return { status: 401, headers: {}, body: "" };
          if (!unsent) frames.push(tell((req.body as { to: string }).to));
          return { status: 204, headers: {}, body: "" };
        },
        async listen(caller, req) {
          const own = await app.listen(caller, req);
          return {
            ...own,
            text: () => {
              const secret = [...employees].filter((id) => !bodies.some((b) => b.includes(id)));
              return [own.text(), ...frames, ...(unsent ? secret.map(tell) : [])].join("");
            },
          };
        },
      };
    }
    const found = async (host: SweepHost) =>
      (await runSweep(await facts(EVENTS), host)).findings.map(findingKey);
    const LEAK = "tenancy stream Emp GET /events";

    it("is no leak in a shared event, whatever row the id is of", async () => {
      expect(await found(announcing((to) => ({ to }), "Announced"))).toEqual([]);
    });

    it.each([
      ["in another field of it", (note: string) => ({ note }), "Announced", false],
      ["in an event of a tenant", (to: string) => ({ to }), "Told", false],
      ["when nobody sent it", (to: string) => ({ to }), "Announced", true],
    ])("is a leak %s", async (_, frame, event, unsent) => {
      expect(await found(announcing(frame, event, unsent))).toContain(LEAK);
    });

    it("is a leak when a tenant's event has the same name in another context", async () => {
      const twice = EVENTS.replace(
        "\n  }\n  api",
        "\n    context Else { event Announced is tenantOwned { to: Work.Org id } }\n  }\n  api",
      );
      expect(twice).not.toBe(EVENTS);
      const app = announcing((to) => ({ to }), "Announced");
      expect((await runSweep(await facts(twice), app)).findings.map(findingKey)).toContain(LEAK);
    });
  });

  /** The app with a route for anyone signed in and an open one whose pattern
   *  also fits its path, listed in either order. */
  function pairApp(openFirst: boolean, closedAnswers: string | undefined): SweepHost {
    const app = fakeApp();
    const security = [{ bearer: [] }];
    const name = { name: "name", in: "path", schema: { type: "string" } };
    const pair = [
      ["/notices/private", { get: { security } }],
      ["/notices/{name}", { get: { parameters: [name] } }],
    ];
    return {
      ...app,
      openapi: {
        paths: { ...app.openapi.paths, ...Object.fromEntries(openFirst ? pair.reverse() : pair) },
      } as unknown as OpenApiDoc,
      async send(caller, req) {
        if (!req.path.startsWith("/notices/")) return app.send(caller, req);
        if (caller.claims || req.path !== "/notices/private")
          return { status: 200, headers: {}, body: "" };
        return { status: closedAnswers === undefined ? 401 : 200, headers: {}, body: "" };
      },
    };
  }

  it("finds a route that needs sign-in and answers without it, though it shows no row", async () => {
    const swept = async (openFirst: boolean, closed?: string) =>
      (await runSweep(await facts(), pairApp(openFirst, closed))).findings.map(findingKey);
    expect(await swept(false)).toEqual([]);
    expect(await swept(false, "")).toEqual(["gate read sign-in GET /notices/private"]);
    // Listed first, the open route may be the one that answered.
    expect(await swept(true, "")).toEqual([]);
  });

  /** The model with a handler that creates an `Emp` in the tenant its request
   *  names, and the app that serves it. */
  const ENTERING = MODEL.replace(
    "aggregate Org is",
    `command HireIn { org: string, name: string }
      commandHandler Hire(cmd: HireIn): int {
        with currentTenant = cmd.org { let e = Emp.create(name: cmd.name, salary: 1) }
        return 1
      }
      aggregate Org is`,
  ).replace(
    "has routes(of: Core)",
    'has routes(of: Core) { route POST "/hire-in" send Work.HireIn }',
  );
  type EnterLeak = "writes in the caller's tenant's neighbour" | "a refusal that tells";
  function enteringApp(leak?: EnterLeak): SweepHost {
    const app = fakeApp();
    const string = { type: "string" };
    const schema = {
      type: "object",
      properties: { org: string, name: string },
      required: ["org", "name"],
    };
    const post = { requestBody: { content: { "application/json": { schema } } } };
    return {
      ...app,
      openapi: {
        paths: { ...app.openapi.paths, "/api/hire-in": { post } },
      } as unknown as OpenApiDoc,
      async send(caller, req) {
        if (req.path !== "/api/hire-in") return app.send(caller, req);
        if (!caller.claims) return { status: 401, headers: {}, body: "" };
        const orgs = [...(await app.snapshot({} as never)).get("work.orgs")!.keys()];
        const { org, name } = req.body as { org: string; name: string };
        if (!orgs.includes(org)) return { status: 403, headers: {}, body: "" };
        const there = { ...caller, claims: { ...caller.claims, tenantId: org } };
        if (leak === "a refusal that tells" && org !== caller.claims.tenantId) {
          const list = await app.send(there, { method: "GET", path: "/emps" });
          return { ...list, status: 422 };
        }
        const other = orgs.find((o) => o !== org)!;
        const tenantId = leak === "writes in the caller's tenant's neighbour" ? other : org;
        return app.send(
          { ...caller, claims: { ...caller.claims, tenantId } },
          { method: "POST", path: "/emps", body: { name, salary: 1 } },
        );
      },
    };
  }

  it("knows which field of a request names the tenant a block enters", async () => {
    expect((await facts()).entering).toEqual([]);
    expect((await facts(ENTERING)).entering).toEqual([
      { route: "POST /api/hire-in", fields: ["org"] },
    ]);
  });

  it("enters a tenant a request names, and judges what is written there as its own", async () => {
    const swept = async (leak?: EnterLeak) => runSweep(await facts(ENTERING), enteringApp(leak));
    const right = await swept();
    expect(right.findings).toEqual([]);
    expect(right.notReached).toEqual([]);
    const wrong = await swept("writes in the caller's tenant's neighbour");
    expect(wrong.findings.map(findingKey)).toEqual(["tenancy write Emp POST /api/hire-in"]);
    // An answer is what the model has the block say; a refusal is not.
    const telling = await swept("a refusal that tells");
    expect(telling.findings.map(findingKey)).toContain("tenancy read Emp POST /api/hire-in");
  });

  // The fake app knows none of these rules, so each is a leak of its own.
  const ROW_RULES: readonly [string, readonly string[]][] = [
    ["allow own on Emp", ["row read Emp GET /emps", "row read Emp GET /emps/{id}"]],
    [
      'allow local on Emp as e where e.name != "hidden"',
      ["row read Emp GET /emps", "row read Emp GET /emps/{id}"],
    ],
    ["allow local on Emp when currentUser.role == hr", ["row read Emp GET /emps"]],
    [
      "allow write own on Emp",
      ["row write Emp DELETE /emps/{id}", "row write Emp POST /emps/{id}/rename"],
    ],
    [
      "deny write on Emp",
      ["row write Emp DELETE /emps/{id}", "row write Emp POST /emps/{id}/rename"],
    ],
  ];
  for (const [rule, keys] of ROW_RULES) {
    it(`finds a row rule nobody keeps: ${rule}`, async () => {
      const model = MODEL.replace("policy {", `policy {\n        ${rule}\n`).replace(
        "Emp is tenantOwned, optimisticallyConcurrent {",
        "Emp is tenantOwned, timestamped, attributed, optimisticallyConcurrent {",
      );
      const f = await facts(model);
      const r = await runSweep(f, fakeApp());
      expect(r.findings.filter((x) => x.rule === "row").map(findingKey)).toEqual(
        expect.arrayContaining([...keys]),
      );
      expect(r.findings.filter((x) => x.rule !== "row" && x.rule !== "gate")).toEqual([]);
    });
  }

  /** The app with a request-key store: a key is one caller's for a day, and a
   *  repeat of it answers what the first request did. */
  type KeyLeak = "a replay for anybody" | "a result kept by the key alone";
  function keyedApp(leak?: KeyLeak): SweepHost {
    const app = fakeApp();
    let keys = new Map<string, Row>();
    const results = new Map<string, SweepAnswer>();
    return {
      ...app,
      async send(caller, req) {
        const key = req.headers?.["idempotency-key"];
        if (!key || !caller.claims) return app.send(caller, req);
        const scope = JSON.stringify(caller.claims);
        const held = keys.get(key);
        if (held && Date.now() - Date.parse(String(held.created_at)) < 24 * 3_600_000) {
          return held.scope === scope || leak === "a replay for anybody"
            ? (held.answer as SweepAnswer)
            : { status: 403, headers: {}, body: "" };
        }
        const by = leak === "a result kept by the key alone" ? key : `${key} ${scope}`;
        const answer = results.get(by) ?? (await app.send(caller, req));
        results.set(by, answer);
        keys.set(key, { key, scope, created_at: new Date().toISOString(), answer });
        return answer;
      },
      snapshot: async (asker) =>
        new Map([...(await app.snapshot(asker)), ["work._idempotency_key", new Map(keys)]]),
      db: {
        ...app.db!,
        async restore(to) {
          keys = new Map(to.get("work._idempotency_key"));
          await app.db!.restore(to);
        },
      },
    };
  }

  it("finds nothing where a request key is one caller's", async () => {
    expect((await runSweep(await facts(), keyedApp())).findings).toEqual([]);
  });

  it.each([
    "a replay for anybody",
    "a result kept by the key alone",
  ] as const)("finds what a request key opens to another caller: %s", async (leak) => {
    const r = await runSweep(await facts(), keyedApp(leak));
    expect(r.findings.map(findingKey)).toEqual(["tenancy read Emp POST /emps"]);
  });

  /** The app with a trail of its rows, which `auditor` may read. */
  const TRAIL_MODEL = MODEL.replace("roles { hr staff }", "roles { hr staff auditor }")
    .replace("Emp is tenantOwned", "Emp is changeAudited, tenantOwned")
    .replace(
      "policy { write Org",
      "policy { read AuditEntry requires currentUser.role == auditor  write Org",
    );
  type TrailLeak = "open to everyone" | "a masked field beside it" | "another tenant's";
  function trailApp(leak?: TrailLeak): SweepHost {
    const app = fakeApp();
    return {
      ...app,
      openapi: { paths: { ...app.openapi.paths, "/trail": { get: {} } } } as OpenApiDoc,
      async send(caller, req) {
        if (req.path !== "/trail" || !caller.claims) return app.send(caller, req);
        if (caller.claims.role !== "auditor" && leak !== "open to everyone")
          return { status: 403, headers: {}, body: "" };
        const rows = [...(await app.snapshot({} as never)).get("work.emps")!.values()]
          .filter((e) => leak === "another tenant's" || e.tenant_id === caller.claims!.tenantId)
          .map((e) => ({
            changes: [{ field: "salary", before: null, after: e.salary }],
            ...(leak === "a masked field beside it" ? { salary: e.salary } : {}),
          }));
        return { status: 200, headers: {}, body: JSON.stringify(rows) };
      },
    };
  }

  it("lets whoever may read the trail read a masked value as recorded", async () => {
    const { findings } = await runSweep(await facts(TRAIL_MODEL), trailApp());
    expect(findings).toEqual([]);
  });

  for (const [leak, rule] of [
    ["open to everyone", "mask"],
    ["a masked field beside it", "mask"],
    ["another tenant's", "tenancy"],
  ] as const) {
    it(`finds a planted leak of the trail: ${leak}`, async () => {
      const { findings } = await runSweep(await facts(TRAIL_MODEL), trailApp(leak));
      expect(findings.map((f) => f.route)).toContain("GET /trail");
      expect(findings.map((f) => f.rule)).toContain(rule);
    });
  }

  it("knows who may change each field of a part, whichever body writes it", async () => {
    const f = await facts(
      MODEL.replace(
        "salary: int mask unless currentUser.role == hr\n",
        `salary: int mask unless currentUser.role == hr
        contains lines: Line[]
        entity Line {
          qty: int
          grade: int
          note: string
          operation regrade(to: int) requires currentUser.role == hr { grade := to }
          operation count(q: int) requires q > 0 { qty := q }
          operation jot(to: string) requires currentUser.role == hr { note := to }
        }
        operation annotate(line: Line id, to: string) { let l = lines.get(line)  l.note := to }
        operation regradeOver(line: Line id, to: int) {
          let l = lines.get(line)
          if to > 10 { l.regrade(to) }
        }
`,
      ),
    );
    const ways = f.tables.find((t) => t.owner === "Emp.Line")!.fieldWays!;
    const gates = Object.fromEntries(
      Object.entries(ways).map(([field, w]) => [field, w.map((g) => g.length).sort()]),
    );
    // `qty` is asked only about an argument, and `note` is open through the aggregate.
    expect(gates).toEqual({ grade: [1], qty: [0], note: [0, 1] });
    expect(f.tables.find((t) => t.owner === "Emp")!.fieldWays).not.toHaveProperty("grade");
  });

  it("has something to protect only where the model declares it", async () => {
    const f = await facts();
    expect(hasSomethingToProtect(f)).toBe(true);
    expect(hasSomethingToProtect({ ...f, tables: [] })).toBe(false);
  });

  /** The fake app as `ddd conform` sees one: over HTTP, with no database. */
  async function sweepOverHttp(leak?: Leak) {
    const app = fakeApp(leak);
    const f = await facts();
    const host = httpSweepHost({
      baseUrl: "http://app.test/",
      openapi: app.openapi,
      facts: f,
      tokens: { mint: async (c) => JSON.stringify(c), bad: async () => "" },
      toClaims: (c) => ({ ...c }),
      async fetch(url, init) {
        const token = (init.headers as Record<string, string>).authorization?.slice(7);
        const claims = token ? (JSON.parse(token) as Record<string, unknown>) : null;
        const a = await app.send(
          { name: "", tenant: null, claims },
          {
            method: init.method ?? "GET",
            path: new URL(url).pathname,
            ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
          },
        );
        return new Response(a.body || null, { status: a.status, headers: a.headers });
      },
    });
    const documents = { served: false, onlyServed: [], onlyReference: [] };
    return { report: await runSweep(f, host), unwatched: host.unwatched, documents };
  }

  it("runs over HTTP without a database, and finds nothing on a correct app", async () => {
    const { report, unwatched } = await sweepOverHttp();
    expect(report.findings).toEqual([]);
    expect(report.notReached).toEqual([]);
    expect(unwatched).toEqual(["Org"]);
  });

  // The two plants left out need the mounted route table or the event stream,
  // which the reference document of a foreign server does not name.
  for (const [leak, key] of PLANTS.filter(([, k]) => !/events|debug/.test(k))) {
    it(`finds a planted leak over HTTP: ${leak}`, async () => {
      const { report } = await sweepOverHttp(leak);
      expect(report.findings.map(findingKey)).toContain(key);
    });
  }

  // A file's text is a value of the field that names it, on an app that lists
  // neither the upload nor the download in its document.
  const FILE_PLANTS: readonly [FileLeak | undefined, readonly string[]][] = [
    [undefined, []],
    ["download open to every tenant", ["tenancy read Emp GET /files/{key}"]],
    ["download open to the masked", ["mask read Emp.scan GET /files/{key}"]],
    ["foreign key accepted", ["reference write Emp.scan POST /emps"]],
    ["masked key accepted", ["reference write Emp.scan POST /emps"]],
  ];
  for (const [form, keyOf] of Object.entries(KEYS)) {
    for (const [leak, keys] of FILE_PLANTS) {
      it(`uploads a file per row and asks for it as everyone (${form} keys): ${leak ?? "a correct app"}`, async () => {
        const r = await runSweep(await facts(FILE_MODEL), fakeFiles(leak, keyOf));
        expect(r.findings.map(findingKey)).toEqual(keys);
        expect(r.notReached).toEqual([]);
        expect(r.notJudged).toEqual([NO_SHARED_KEYS]);
        expect(r.unlisted).toEqual(["GET /files/{key}"]);
      });
    }
  }

  it("counts a row written by a handler a reaction sends to as the system's write", async () => {
    // `Log` is written two sends away from the event; `Kept` only by requests.
    const model = (body: string) => `
      system S {
        user { id: string  permissions: string[] }
        auth { provider: keycloak  enforcement: opt }
        subdomain D {
          permissions { manage }
          context C has handlers {
            event Done { at: datetime }
            aggregate Log is optimisticallyConcurrent { n: int  create(n: int) requires currentUser.isSystem { n := n } }
            aggregate Kept is optimisticallyConcurrent { n: int  create(n: int) requires currentUser.permissions.contains(permissions.manage) { n := n } }
            command Write { n: int }
            commandHandler DoWrite(c: Write) { let l = Log.create(n: c.n) }
            command Relay { n: int }
            commandHandler DoRelay(c: Relay) { ${body} }
            command Keep { n: int }
            commandHandler Keep(cmd: Keep) { let k = Kept.create(n: cmd.n) }
            workflow W { on(e: Done) { send Relay { n: 1 } } }
          }
        }
        api A has routes(of: D) { route POST "/keep" send C.Keep }
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg }
        deployable api { platform: node  contexts: [C]  resources: [st]  serves: A  port: 4000  auth: required }
      }`;
    const judged = async (body: string) =>
      Object.fromEntries(
        (await facts(model(body))).tables
          .filter((t) => t.owner === "Log" || t.owner === "Kept")
          .map((t) => [t.owner, !!t.writes]),
      );
    expect(await judged("send Write { n: c.n }")).toEqual({ Log: false, Kept: true });
    expect(await judged("precondition c.n > 0")).toEqual({ Log: true, Kept: true });
  });

  it("says so when no row names the file it uploaded", async () => {
    const r = await runSweep(await facts(FILE_MODEL), fakeFiles("upload not kept"));
    expect(r.notJudged).toContain("an uploaded file: no row names one, so none is asked for");
  });

  it("says so when the server takes no upload", async () => {
    const r = await runSweep(await facts(FILE_MODEL), fakeFiles("no upload"));
    expect(r.notJudged).toEqual([
      "POST /emps /scan: the server took no upload, so no file is asked for",
      NO_SHARED_KEYS,
    ]);
  });

  it("sends an upload as the `file` part of a form", async () => {
    let sent: unknown;
    const host = httpSweepHost({
      baseUrl: "http://app.test",
      openapi: { paths: {} } as unknown as OpenApiDoc,
      facts: await facts(),
      tokens: { mint: async () => "", bad: async () => "" },
      toClaims: (c) => ({ ...c }),
      async fetch(_url, init) {
        sent = init.body;
        return new Response(null, { status: 201 });
      },
    });
    await host.send(
      { name: "", tenant: null, claims: null },
      { method: "POST", path: "/files", file: "zqbbbbbbbbbb" },
    );
    const part = (sent as FormData).get("file") as File;
    expect(await part.text()).toBe("zqbbbbbbbbbb");
  });

  it("keeps asking a tenant that had no rows when the other's were first listed", async () => {
    const { callers } = await runSweep(await facts(), fakeApp());
    const list = "/emps";
    const rows: Record<string, { id: string }[]> = { A: [{ id: "a1" }], B: [] };
    const asked: string[] = [];
    const host = httpSweepHost({
      baseUrl: "http://app.test",
      openapi: { paths: { [list]: { get: {} } } } as unknown as OpenApiDoc,
      facts: await facts(),
      tokens: { mint: async () => "", bad: async () => "" },
      toClaims: (c) => ({ ...c }),
      fetch: async () => new Response("[]"),
    });
    const asker = {
      callers: callers
        .filter((name) => name !== "anonymous")
        .map((name) => ({ name, tenant: name[0] as "A" | "B", claims: {} })),
      ask: async (c: SweepCaller) => {
        asked.push(c.name);
        return { status: 200, headers: {}, body: JSON.stringify(rows[c.tenant!]) };
      },
    };
    // The first two looks ask everybody.
    await host.snapshot(asker);
    await host.snapshot(asker);
    asked.length = 0;
    rows.B = [{ id: "b1" }];
    const seen = await host.snapshot(asker);
    expect([...seen.get("emps")!.keys()].sort()).toEqual(["a1", "b1"]);
    expect(asked.length).toBeLessThan(asker.callers.length);
  });

  it("tells the types of one table apart over HTTP, and watches each through its own list", async () => {
    const f = await facts(
      MODEL.replace(
        "aggregate Emp is tenantOwned, optimisticallyConcurrent {",
        `abstract aggregate Party { name: string }
      aggregate Person extends Party is tenantOwned { nick: string  create(name: string, nick: string) { } }
      aggregate Firm extends Party is tenantOwned { vatNo: string  create(name: string, vatNo: string) { } }
      aggregate Emp is tenantOwned, optimisticallyConcurrent {`,
      ),
    );
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const lists: Record<string, object[]> = {
      "/parties": [
        { type: "Person", id: id(1), name: "pat", nick: "p" },
        { type: "Firm", id: id(2), name: "acme", vatNo: "v" },
      ],
      "/persons": [{ id: id(1), name: "pat", nick: "p" }],
      "/firms": [
        { id: id(2), name: "acme", vatNo: "v" },
        { id: id(3), name: "initech", vatNo: "w" },
      ],
    };
    const look = async (paths: readonly string[], made?: string) => {
      const host = httpSweepHost({
        baseUrl: "http://app.test",
        openapi: {
          paths: Object.fromEntries(paths.map((p) => [p, { get: {}, post: {} }])),
        } as unknown as OpenApiDoc,
        facts: f,
        tokens: { mint: async () => "", bad: async () => "" },
        toClaims: (c) => ({ ...c }),
        fetch: async () => new Response(JSON.stringify({ id: made }), { status: 201 }),
      });
      const caller: SweepCaller = { name: "A", tenant: "A", claims: {} };
      if (made) await host.send(caller, { method: "POST", path: "/firms", body: { vatNo: "v" } });
      const seen = await host.snapshot({
        callers: [caller],
        ask: async (_, req) => ({
          status: 200,
          headers: {},
          body: JSON.stringify(lists[req.path]),
        }),
      });
      const rows = [...(seen.get("parties") ?? [])].sort(([a], [b]) => (a < b ? -1 : 1));
      return { kinds: rows.map(([, r]) => r.kind), rows, unwatched: host.unwatched };
    };
    const all = await look(["/parties", "/persons", "/firms"]);
    expect(all.kinds).toEqual(["Person", "Firm", "Firm"]);
    expect(all.rows[1]![1]).toMatchObject({ name: "acme", vat_no: "v" });
    expect((await look(["/parties"])).kinds).toEqual(["Person", "Firm"]);
    expect((await look(["/persons", "/firms"])).kinds).toEqual(["Person", "Firm", "Firm"]);
    expect((await look(["/emps"])).unwatched).toEqual(expect.arrayContaining(["Person", "Firm"]));
    // A list that answers a firm among the persons does not make it a person.
    lists["/persons"]!.push({ id: id(2), name: "acme", nick: null });
    expect((await look(["/persons", "/firms"], id(2))).kinds).toEqual(["Person", "Firm", "Firm"]);
  });

  it("blames no caller for a row an event writes, over HTTP", async () => {
    const f = await facts();
    const late = f.tables.map((t) => (t.owner === "Emp" ? { ...t, byEvents: true as const } : t));
    const { db: _, ...noDatabase } = fakeApp("foreign update");
    const r = await runSweep({ ...f, tables: late }, noDatabase);
    expect(r.findings.filter((x) => x.side === "write")).toEqual([]);
    expect(r.notJudged).toContain(
      "Emp: writes, because an event changes its rows some time after the request",
    );
  });

  it("fails the gate on a finding, excuses an expected one, and reports a stale one", async () => {
    const clean = { verdict: "pass" } as GateReport;
    const swept = await sweepOverHttp("ungated delete");
    const known = { rule: "sweep: gate write Emp", entry: "DELETE /emps/{id}", issue: "#1" };
    expect(withSweep(clean, swept, []).verdict).toBe("fail");
    expect(withSweep(clean, swept, [known]).verdict).toBe("pass");
    const gone = withSweep(clean, await sweepOverHttp(), [known]);
    expect(gone.verdict).toBe("fail");
    expect(gone.sweep?.stale).toEqual([known]);
  });

  it("says on the last line that a sweep did not run, and calls no expectation stale", () => {
    const passed = {
      deployable: "d",
      verdict: "pass",
      tiers: {
        model: { passed: 1, failed: 0, binding: true },
        oracle: { passed: 0, failed: 0, binding: true },
        contract: { passed: 1, failed: 0, binding: true },
        convention: { passed: 0, failed: 0, binding: false },
      },
      results: [],
      expected: [],
      stale: [],
      wire: [],
      conventions: [],
      notProbed: [],
      unprobed: [],
    } as GateReport;
    const known = { rule: "sweep: gate write Emp", issue: "#1" };
    const r = withSweep(passed, { skipped: "callers are members" }, [known]);
    expect(r.verdict).toBe("pass");
    expect(renderGateReport(r).trimEnd().split("\n").at(-1)).toMatch(
      /^d: PASS .*sweep: not run \(callers are members\)$/,
    );
  });

  it("attacks the routes of both documents, and names a route only one lists", () => {
    const doc = (...paths: string[]) =>
      ({ paths: Object.fromEntries(paths.map((p) => [p, { get: {} }])) }) as unknown as OpenApiDoc;
    const { openapi, documents } = mergedDocument(doc("/a", "/b"), doc("/b", "/c", "/health"));
    expect(Object.keys(openapi.paths).sort()).toEqual(["/a", "/b", "/c", "/health"]);
    expect(documents).toEqual({ served: true, onlyServed: ["GET /c"], onlyReference: ["GET /a"] });
    expect(mergedDocument(doc("/a"), undefined).documents.served).toBe(false);
  });

  it("fills a required date or date-time parameter with one", async () => {
    const app = fakeApp();
    const asked: URLSearchParams[] = [];
    const param = (name: string, format: string) => ({
      name,
      in: "query",
      required: true,
      schema: { type: "string", format },
    });
    await runSweep(await facts(), {
      ...app,
      openapi: {
        ...app.openapi,
        paths: {
          ...app.openapi.paths,
          "/late": { get: { parameters: [param("at", "date-time"), param("day", "date")] } },
        },
      } as unknown as OpenApiDoc,
      async send(caller, req) {
        const url = new URL(req.path, "http://app.test");
        if (url.pathname !== "/late") return app.send(caller, req);
        if (url.search) asked.push(url.searchParams);
        return { status: 200, headers: {}, body: "[]" };
      },
    });
    expect(asked.length).toBeGreaterThan(0);
    for (const q of asked) {
      expect(q.get("at")).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
      expect(q.get("day")).toMatch(/^\d{4}-\d\d-\d\d$/);
    }
  });

  it("tries one stored text after another in a query parameter", async () => {
    const app = fakeApp();
    // The texts each caller sends before anything else is asked.
    let visit = new Map<string, Set<string>>();
    let most = 0;
    const name = { name: "name", in: "query", required: true, schema: { type: "string" } };
    await runSweep(await facts(), {
      ...app,
      openapi: {
        ...app.openapi,
        paths: { ...app.openapi.paths, "/emps/named": { get: { parameters: [name] } } },
      } as unknown as OpenApiDoc,
      async send(caller, req) {
        const url = new URL(req.path, "http://app.test");
        if (url.pathname !== "/emps/named") {
          visit = new Map();
          return app.send(caller, req);
        }
        const texts = visit.get(caller.name) ?? new Set();
        const text = url.searchParams.get("name");
        visit.set(caller.name, text ? texts.add(text) : texts);
        most = Math.max(most, texts.size);
        return { status: 404, headers: {}, body: "" };
      },
    });
    // A route is filled twelve times at most, and each fill takes the next text.
    expect(most).toBeGreaterThanOrEqual(12);
  });

  it("does not run over HTTP where a claim alone does not enter a tenant", async () => {
    const f = await facts();
    expect(notSweepable(f)).toBeUndefined();
    expect(notSweepable({ ...f, tenantSource: { kind: "header", name: "x" } })).toMatch(/header/);
    expect(notSweepable({ ...f, membership: { table: "members", roles: {} } })).toMatch(/member/);
  });

  // The booted run fails on a finding outside the list and on an entry that no
  // longer shows; this holds the list itself.  Lower a ceiling with the entry
  // you remove; raising one is a leak shipped on purpose.
  it.each([
    // One is the row an observer appends (`observe-gated`): the append is
    // the model's own act, and its author wrote `isSystem` into the line's create
    // gate, so a user who may not create a line can cause one (D-GATED-WRITES).
    // Six are the service-principal fixtures: public routes whose author runs the block
    // as a principal the gate admits.
    { list: "known-leaks.json", leaks: 0, declared: 35 },
    { list: "known-leaks.mikroorm.json", leaks: 0, declared: 27 },
  ])("$list may only shrink, and every leak in it names its issue", ({ list, ...ceiling }) => {
    const known = JSON.parse(readFileSync(join(BEHAVIORAL, list), "utf8")) as {
      leaks: { app: string; finding: string; issue: string }[];
      declared: { app: string; finding: string; why: string }[];
      refused: { model: string; code: string }[];
      gaps: { what: string; why: string }[];
    };
    expect(known.leaks.length).toBe(ceiling.leaks);
    expect(known.declared.length).toBe(ceiling.declared);
    for (const g of known.gaps) expect(g.why.length, g.what).toBeGreaterThan(20);
    for (const l of known.leaks) expect(l.issue, l.finding).toMatch(/^#\d+$/);
    for (const d of known.declared) expect(d.why.length, d.finding).toBeGreaterThan(20);
    const models = readdirSync(join(BEHAVIORAL, "leaks")).filter((f) => f.endsWith(".ddd"));
    for (const r of known.refused) expect(models).toContain(`${r.model}.ddd`);
  });

  // The app's own process never reads the model, so it has none of its plurals.
  it("knows a table by its declaration's name without the model's plurals", async () => {
    const f = await facts();
    setDeclaredPlurals(new Map());
    const r = await runSweep(f, fakeApp("unscoped list"));
    expect(r.notReached).toEqual([]);
    expect(r.findings.map(findingKey)).toContain("tenancy read Emp GET /emps");
    expect(f.tables.find((t) => t.owner === "Emp")).toMatchObject({
      table: "emps",
      segment: "emps",
    });
  });

  // The share's `partner: Org id?` is not a row of `aggregate Partner`, and `other`
  // names no aggregate at all.
  it("fills a reference whose name does not say its target with a row of it", async () => {
    const source = join(__dirname, "../fixtures/corpus/tenant-links-sharing.ddd");
    const f = await facts(readFileSync(source, "utf8").replace("__PLATFORM__", "node"));
    const orgs = f.tables.find((t) => t.owner === "Org")!.table;
    expect(f.misleading).toEqual({ tenant: orgs, other: orgs, partner: orgs });
  });

  it("says which answer came closest on a route nobody got into", async () => {
    const f = await facts();
    const app = fakeApp();
    const closed = {
      ...app,
      send: async (c: SweepCaller, q: SweepRequest) =>
        q.method === "DELETE" ? { status: 403, headers: {}, body: "" } : app.send(c, q),
    };
    expect((await runSweep(f, closed)).notReached).toEqual([
      { route: "DELETE /emps/{id}", why: "refused" },
    ]);
  });

  it("tries the other values of an enum when a rule refuses the first", async () => {
    const f = await facts();
    const app = fakeApp();
    const room = { enum: ["attic", "cellar"] };
    const schema = { type: "object", required: ["room"], properties: { room } };
    const shelve = (taken: string): SweepHost => ({
      ...app,
      openapi: {
        ...app.openapi,
        paths: {
          ...app.openapi.paths,
          "/shelve": { post: { requestBody: { content: { "application/json": { schema } } } } },
        },
      } as unknown as OpenApiDoc,
      send: async (c, q) => {
        if (!c.claims || q.path !== "/shelve") return app.send(c, q);
        if ((q.body as { room: string }).room === taken)
          return { status: 204, headers: {}, body: "" };
        const body = JSON.stringify({ errors: [{ pointer: "/room" }] });
        return { status: 422, headers: {}, body };
      },
    });
    expect((await runSweep(f, shelve("cellar"))).notReached).toEqual([]);
    expect((await runSweep(f, shelve("nowhere"))).notReached).toEqual([
      { route: "POST /shelve", why: "input" },
    ]);
  });

  // A server lists a required query number's type as `["integer", "null"]`.
  it("fills a query number whose type is a list, and no refused tenant switch hides why it failed", async () => {
    const f = await facts();
    const app = fakeApp();
    const param = { name: "min", in: "query", required: true };
    const withTop = (accepts: RegExp): SweepHost => ({
      ...app,
      openapi: {
        ...app.openapi,
        paths: {
          ...app.openapi.paths,
          "/top": { get: { parameters: [{ ...param, schema: { type: ["integer", "null"] } }] } },
        },
      } as unknown as OpenApiDoc,
      send: async (c, q) => {
        if (!c.claims || !q.path.startsWith("/top")) return app.send(c, q);
        const own = !Object.keys(q.headers ?? {}).some((h) => /org/i.test(h));
        const status = own ? (accepts.test(q.path) ? 200 : 422) : 403;
        return { status, headers: {}, body: "[]" };
      },
    });
    expect((await runSweep(f, withTop(/min=\d+$/))).notReached).toEqual([]);
    expect((await runSweep(f, withTop(/never/))).notReached).toEqual([
      { route: "GET /top", why: "input" },
    ]);
  });

  it("names a mounted route the document leaves out", async () => {
    const r = await runSweep(await facts(), fakeApp("route missing from the document"));
    expect(r.unlisted).toEqual(["GET /events", "GET /debug"]);
  });

  // Through every runtime import, not only the first: a helper that asks the
  // plan would hand the sweep the answer it is there to check.
  it("reaches nothing of the compiler's plan, directly or through an import", () => {
    const seen = new Map<string, string>();
    const visit = (file: string, via: string) => {
      if (seen.has(file)) return;
      seen.set(file, via);
      const src = readFileSync(file, "utf8");
      const edges = src.matchAll(
        /^(?:import|export)\s+(?!type\b)(?:[^;"]*?\sfrom\s+)?"(\.[^"]+)"/gm,
      );
      for (const m of edges) {
        visit(join(dirname(file), m[1]!.replace(/\.js$/, ".ts")), `${via} → ${m[1]}`);
      }
    };
    const root = join(__dirname, "../../src");
    for (const f of ["sweep.ts", "sweep-facts.ts"]) visit(join(root, "conformance", f), f);
    expect(seen.size).toBeGreaterThan(5);
    const plan = [...seen].filter(([f]) => /ir\/(plan|enrich|validate)\/|\/system\//.test(f));
    expect(plan.map(([, via]) => via)).toEqual([]);
  });
});
