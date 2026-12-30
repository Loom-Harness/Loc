// The reference OpenAPI document (`contracts/<deployable>.openapi.json`):
// what every backend deployable's document promises, whatever the model.  The
// cross-backend parity gate compares each backend's served document against
// it; this file holds the document's own contract.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { routeOperationsOf } from "../../src/ir/util/route-operations.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { memberGateSource } from "../conformance/member-model.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/corpus");

type Doc = {
  openapi: string;
  paths: Record<string, Record<string, Record<string, unknown>>>;
  components: {
    schemas: Record<string, unknown>;
    parameters?: Record<string, unknown>;
    securitySchemes?: Record<string, unknown>;
  };
};

const fixture = (name: string, platform: string): string =>
  fs
    .readFileSync(path.join(CORPUS, `${name}.ddd`), "utf8")
    .replaceAll("__PLATFORM__", platformSource(platform));

async function documents(source: string): Promise<Map<string, string>> {
  const files = await generateSystemFiles(source);
  return new Map([...files].filter(([p]) => p.endsWith(".openapi.json")));
}

/** Every `$ref` in `node`. */
function refs(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(refs);
  if (node === null || typeof node !== "object") return [];
  return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
    k === "$ref" && typeof v === "string" ? [v] : refs(v),
  );
}

function hasKey(node: unknown, key: string): boolean {
  if (Array.isArray(node)) return node.some((n) => hasKey(n, key));
  if (node === null || typeof node !== "object") return false;
  return Object.entries(node as Record<string, unknown>).some(
    ([k, v]) => k === key || hasKey(v, key),
  );
}

const operations = (doc: Doc) =>
  Object.entries(doc.paths).flatMap(([p, item]) =>
    Object.entries(item).map(([m, op]) => ({ id: `${m.toUpperCase()} ${p}`, op })),
  );

/** Corpus models whose operation ids collide, every backend's document
 *  included.  The list ratchets: a model that stops colliding fails until its
 *  entry is removed. */
const DUPLICATE_OPERATION_IDS: string[] = [];

describe("the reference OpenAPI document", () => {
  it("is a valid, self-contained 3.1 document for every corpus model", async () => {
    const names = fs
      .readdirSync(CORPUS)
      .filter((f) => f.endsWith(".ddd"))
      .map((f) => f.slice(0, -4));
    let checked = 0;
    const duplicates: string[] = [];
    for (const name of names) {
      let docs: Map<string, string>;
      try {
        docs = await documents(fixture(name, "node"));
      } catch {
        continue; // a fixture that does not generate on node is another test's subject
      }
      for (const [file, text] of docs) {
        const doc = JSON.parse(text) as Doc;
        const where = `${name}: ${file}`;
        expect(doc.openapi, where).toBe("3.1.0");
        expect(hasKey(doc, "nullable"), `${where} spells nullability the 3.0 way`).toBe(false);
        for (const r of refs(doc)) {
          const m = /^#\/components\/(schemas|parameters)\/(.+)$/.exec(r);
          expect(m, `${where}: ${r}`).not.toBeNull();
          const [, kind, target] = m as RegExpExecArray;
          expect(
            doc.components[kind as "schemas"]?.[target as string],
            `${where}: ${r}`,
          ).toBeDefined();
        }
        const ids = operations(doc).map(({ op }) => op.operationId as string);
        const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
        if (dup.length > 0) duplicates.push(`${name}: ${[...new Set(dup)].join(", ")}`);
        for (const { id, op } of operations(doc)) {
          const statuses = Object.keys(op.responses as Record<string, unknown>);
          expect(
            // A redirect route answers its 3xx as its success.
            statuses.some((s) => /^[23]/.test(s)),
            `${where}: ${id} has no success status`,
          ).toBe(true);
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(150);
    expect(duplicates).toEqual(DUPLICATE_OPERATION_IDS);
  }, 900_000);

  it("does not depend on the platform that serves the api", async () => {
    // A node host serves the scaffolded handler surface, whose contract is the
    // handlers' own records (operation ids, list-query shape).  The four frozen
    // platforms serve the derived surface and agree with each other byte for
    // byte; node agrees with them on the set of operations (method + path),
    // apart from the built-in `AuditEntry` reads of a change-audited model,
    // which only a live backend serves.
    const operationsOf = (text: string): string[] => {
      const doc = JSON.parse(text) as { paths: Record<string, Record<string, unknown>> };
      return Object.entries(doc.paths)
        .flatMap(([path, item]) => Object.keys(item).map((m) => `${m} ${path}`))
        .filter((op) => !op.includes("/api/audit_entries"))
        .sort();
    };
    for (const name of ["create-contract", "workflow-expected-failure", "projection-params"]) {
      const docsOf = async (p: string) => [...(await documents(fixture(name, p))).values()];
      const frozen = await Promise.all(["dotnet", "python", "java", "elixir"].map(docsOf));
      for (const docs of frozen.slice(1)) expect(docs, name).toEqual(frozen[0]);
      const node = await docsOf("node");
      expect(node.map(operationsOf), name).toEqual(frozen[0]!.map(operationsOf));
    }
  }, 300_000);

  it("declares sign-in on every operation of a deployable that requires it", async () => {
    const [text] = (await documents(fixture("auth-oidc", "node"))).values();
    const doc = JSON.parse(text as string) as Doc;
    expect(doc.components.securitySchemes).toEqual({
      bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      sessionCookie: { type: "apiKey", in: "cookie", name: "session" },
    });
    expect(operations(doc).length).toBeGreaterThan(0);
    for (const { id, op } of operations(doc)) {
      expect(op.security, id).toEqual([{ bearerAuth: [] }, { sessionCookie: [] }]);
      expect((op.responses as Record<string, unknown>)["401"], id).toBeDefined();
    }
  });

  it("declares the operating-scope header and its 403 where the system has the switch", async () => {
    const [text] = (await documents(fixture("org-context", "node"))).values();
    const doc = JSON.parse(text as string) as Doc;
    expect(doc.components.parameters?.TenantContext).toMatchObject({
      name: "x-tenant-context",
      in: "header",
      required: false,
    });
    for (const { id, op } of operations(doc)) {
      expect(op.parameters, id).toContainEqual({ $ref: "#/components/parameters/TenantContext" });
      expect((op.responses as Record<string, unknown>)["403"], id).toBeDefined();
    }
  });

  it("declares x-access-reason and its 400 where a switch leaves the home tenant and is recorded", async () => {
    const [text] = (await documents(fixture("org-context", "node"))).values();
    const doc = JSON.parse(text as string) as Doc;
    expect(doc.components.parameters?.AccessReason).toMatchObject({
      name: "x-access-reason",
      in: "header",
    });
    const ops = operations(doc);
    expect(ops.length).toBeGreaterThan(0);
    for (const { id, op } of ops) {
      expect(op.parameters, id).toContainEqual({ $ref: "#/components/parameters/AccessReason" });
      expect((op.responses as Record<string, unknown>)["400"], id).toBeDefined();
    }
  });
});

describe("the contracts/ directory", () => {
  it("carries the OpenAPI documents as the wire contract, with no separate wire-spec artifact", async () => {
    const files = await generateSystemFiles(fixture("absent-optional", "node"));
    expect([...files.keys()].filter((p) => p.endsWith(".openapi.json")).length).toBeGreaterThan(0);
    expect([...files.keys()].filter((p) => p.includes("wire-spec"))).toEqual([]);
  });
});

describe("a scaffolded create or operation route", () => {
  // Behaviour of the document itself (no booted tier reads the contract's
  // component names): the explicit route names the derived request component, so
  // an added optional field is one change to one schema, not an inline body.
  it("publishes a named <X>Request component, never an inline request body", async () => {
    const docs = await documents(fixture("merge-patch-gate-scaffolded", "node"));
    expect(docs.size).toBeGreaterThan(0);
    for (const text of docs.values()) {
      const doc = JSON.parse(text) as Doc;
      const bodies = operations(doc).filter(({ op }) => op.requestBody !== undefined);
      expect(bodies.length).toBeGreaterThan(0);
      for (const { id, op } of bodies) {
        const content = (op.requestBody as { content: Record<string, { schema: unknown }> })
          .content;
        expect(content["application/json"]?.schema, id).toHaveProperty("$ref");
      }
    }
  });

  // A query-time projection's own route answers a page of rows, and a handler's
  // list names the row: a list of lists fails a correct server under
  // `ddd conform`.
  it("spells the rows a handler returns from a query-time projection by the row", async () => {
    const doc = JSON.parse([...(await documents(memberGateSource())).values()][0]!) as Doc;
    const answer = (path: string) =>
      (doc.paths[path]!.get!.responses as Record<string, { content: unknown }>)["200"]!.content;
    expect(answer("/api/me/memberships")).toEqual({
      "application/json": {
        schema: { type: "array", items: { $ref: "#/components/schemas/MyOrgRow" } },
      },
    });
    expect(answer("/api/projections/my_org")).toEqual({
      "application/json": { schema: { $ref: "#/components/schemas/MyOrgPaged" } },
    });
    expect(doc.components.schemas.MyOrgPaged).toMatchObject({
      properties: {
        items: { type: "array", items: { $ref: "#/components/schemas/MyOrgRow" } },
      },
    });
  });
});

describe("a route written at a workflow's own command path", () => {
  // No `routes(of:)`, so no workflow route is derived for the written one to
  // defer to: it is the api's only route there.
  const source = `
system S {
  subdomain D {
    context Flows has handlers {
      aggregate Flow has crud { name: string }
      command StartPublishFlow { flowId: Flow id }
      workflow publish_flow {
        create(c: StartPublishFlow) { let f = Flow.get(c.flowId) }
      }
    }
  }
  api EngineApi { route POST "/workflows/publish_flow" send Flows.StartPublishFlow }
  storage pg { type: postgres }
  resource st { for: Flows, kind: state, use: pg }
  deployable d { platform: node contexts: [Flows] dataSources: [st] serves: EngineApi port: 4000 }
}

language Domain { term Flow { plural: Flows } }
`;

  it("is served and in the contract", async () => {
    const files = await generateSystemFiles(source);
    const doc = [...files].find(([p]) => p.endsWith("d.openapi.json"))![1];
    expect(Object.keys((JSON.parse(doc) as Doc).paths)).toEqual(["/api/workflows/publish_flow"]);
    const routes = [...files].find(([p]) => p.endsWith("routes.ts"))![1];
    expect(routes).toContain('path: "/workflows/publish_flow"');
  });
});

describe("a workflow start's operationId", () => {
  const source = `
system S {
  subdomain D {
    context Flows has handlers {
      aggregate Flow has crud { name: string }
      command OpenTicket { flowId: Flow id }
      workflow Twice { create(flowId: Flow id) { let f = Flow.get(flowId) } }
      workflow Ticket {
        create(c: OpenTicket) { let f = Flow.get(c.flowId) }
        create raise(flowId: Flow id) { let f = Flow.get(flowId) }
      }
    }
  }
  api EngineApi has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Flows, kind: state, use: pg }
  deployable d { platform: node contexts: [Flows] dataSources: [st] serves: EngineApi port: 4000 }
}

language Domain { term Flow { plural: Flows } }
`;

  it("is the name a page and a test call it by, in the contract and the served route", async () => {
    const model = await buildLoomModel(source);
    const sys = model.systems[0]!;
    const contexts = sys.subdomains.flatMap((m) => m.contexts);
    const called = routeOperationsOf(sys.apis[0]!.routes, contexts)
      .filter((o) => o.startsWorkflow !== undefined)
      .map((o) => [`POST ${o.path}`, o.id]);
    expect(called).toEqual([
      ["POST /api/workflows/twice", "startTwice"],
      ["POST /api/workflows/ticket", "openTicket"],
      ["POST /api/workflows/ticket/raise", "raiseTicket"],
    ]);

    const files = await generateSystemFiles(source);
    const doc = JSON.parse([...files].find(([p]) => p.endsWith("d.openapi.json"))![1]) as Doc;
    const ids = new Map(operations(doc).map(({ id, op }) => [id, op.operationId]));
    const served = [...files].find(([p]) => p.endsWith("host/workflows.ts"))![1];
    for (const [route, id] of called) {
      expect(ids.get(route!), route).toBe(id);
      expect(served).toContain(`operationId: "${id}"`);
    }
  });
});

describe("an operation whose `when` looks up other rows", () => {
  const SRC = `system S {
  subdomain Core { context Shop has handlers {
    aggregate Badge has crud { name: string  uses: int = 0
      operation pair() when exists Badge as b where b.name == this.name and b.id != this.id { uses := uses + 1 }
      operation bump() when uses < 5 { uses := uses + 1 }
    }
  } }
  api ShopApi has routes(of: Core)
  storage primary { type: postgres }
  resource st { for: Shop, kind: state, use: primary }
  deployable d { platform: node, contexts: [Shop], dataSources: [st], serves: ShopApi, port: 4000 }
}`;

  it("has no permission query in the document, as the app serves none", async () => {
    const files = await generateSystemFiles(SRC);
    const doc = JSON.parse(files.get("contracts/d.openapi.json")!) as Doc;
    const probes = Object.keys(doc.paths).filter((p) => p.includes("/can_"));
    expect(probes).toEqual(["/api/badge/{id}/can_bump"]);
    const served = [...files].filter(([p]) => p.startsWith("d/")).map(([, text]) => text);
    expect(served.some((text) => text.includes("can_bump"))).toBe(true);
    expect(served.some((text) => text.includes("can_pair"))).toBe(false);
  });
});

describe("a hand-written route", () => {
  // The contract's own values; the served document is held to them by
  // `test/e2e/hono-openapi-document.test.ts`.
  it("answers a union at its declared 201 and lets a defaulted field be left out", async () => {
    const [text] = (await documents(fixture("route-declared-answers", "node"))).values();
    const doc = JSON.parse(text as string) as Doc;
    const publish = doc.paths["/api/publish"]?.post as {
      responses: Record<string, unknown>;
      requestBody: { content: Record<string, { schema: { required: string[] } }> };
    };
    expect(Object.keys(publish.responses)).toContain("201");
    expect(Object.keys(publish.responses)).not.toContain("200");
    expect(publish.requestBody.content["application/json"]?.schema.required).toEqual(["title"]);
    const required = (p: string) =>
      (doc.paths[p]?.get?.parameters as { name: string; required: boolean }[])
        .filter((x) => x.required)
        .map((x) => x.name);
    expect(required("/api/quote")).toEqual([]);
    expect(required("/api/ranked")).toEqual([]);
  });
});
