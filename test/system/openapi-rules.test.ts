// The model's rules in the reference OpenAPI document: each operation's
// `x-rules` (owner rulings 661, 663, 667), `403` only where a gate exists, and
// the `x-tenant-context` switch only where the model reads `currentTenant`
// (ruling 664).  These are claims about the compiler's own artefact, so they
// are asserted on the document.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { entrySurface, httpEntries } from "../../src/ir/plan/entry-surface.js";
import { queryProjectionRouteStatuses } from "../../src/ir/plan/read-route-status.js";
import type { BoundedContextIR, ProjectionIR } from "../../src/ir/types/loom-ir.js";
import { renderSystemOpenApi } from "../../src/system/openapi.js";
import { serviceSlug } from "../../src/util/service-slug.js";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { systemsOf } from "../_helpers/system-view.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/corpus");

type Op = {
  responses: Record<string, unknown>;
  parameters?: { $ref?: string; name?: string }[];
  "x-rules"?: Record<string, unknown> & { requires?: { rule: string; rung: string }[] };
};
type Doc = { paths: Record<string, Record<string, Op>>; components: Record<string, unknown> };

const fixture = (name: string): string =>
  fs
    .readFileSync(path.join(CORPUS, `${name}.ddd`), "utf8")
    .replaceAll("__PLATFORM__", platformSource("node"));

async function documents(name: string): Promise<Doc[]> {
  const files = await generateSystemFiles(fixture(name));
  return [...files].filter(([p]) => p.endsWith(".openapi.json")).map(([, t]) => JSON.parse(t));
}

const op = (doc: Doc, method: string, p: string): Op => {
  const o = doc.paths[p]?.[method];
  if (!o) throw new Error(`no ${method} ${p}`);
  return o;
};

const switchDeclared = (o: Op): boolean =>
  (o.parameters ?? []).some((p) => p.$ref === "#/components/parameters/TenantContext");

describe("x-rules on the exit fixture", () => {
  it("states the gate, the tenancy stance and the invariant of the gated operation", async () => {
    const [doc] = await documents("tenancy-gated");
    const writeOff = op(doc!, "post", "/api/invoices/{id}/write_off");
    expect(writeOff["x-rules"]).toEqual({
      tenancy: "tenantOwned",
      requires: [{ rule: 'currentUser.role == "agent"', rung: "beforeLoad" }],
      invariants: [
        {
          aggregate: "Invoice",
          rule: "amountDue >= 0",
          code: "Billing.Invoice.rule.amountNotNegative",
          brokenByBody: 500,
        },
      ],
      concurrency: { ifMatch: "optional" },
    });
    expect(Object.keys(writeOff.responses)).toContain("403");
  });

  it("states merge-patch and If-Match on update, and lists no 403 there", async () => {
    const [doc] = await documents("tenancy-gated");
    const update = op(doc!, "post", "/api/invoices/{id}/update");
    expect(update["x-rules"]).toMatchObject({
      update: "merge-patch",
      concurrency: { ifMatch: "optional" },
    });
    expect(Object.keys(update.responses)).not.toContain("403");
    expect(op(doc!, "get", "/api/invoices/{id}")["x-rules"]).toMatchObject({
      concurrency: { etag: true },
    });
  });

  it("states where a payment's references resolve, and the registry's self-scope", async () => {
    const [doc] = await documents("tenancy-gated");
    expect(op(doc!, "post", "/api/payments")["x-rules"]?.references).toEqual([
      { aggregate: "Payment", field: "invoice", target: "Invoice", scope: "row-tenant" },
      { aggregate: "Payment", field: "plan", target: "Plan", scope: "global" },
    ]);
    expect(op(doc!, "post", "/api/workflows/pay_invoice")["x-rules"]).toMatchObject({
      tenancy: "callerTenant",
      references: [{ field: "invoice", scope: "row-tenant" }, { field: "plan" }],
    });
    expect(op(doc!, "get", "/api/organizations/{id}")["x-rules"]).toMatchObject({
      tenancy: "registry",
    });
    // A delete checks no invariant and admits no reference.
    const del = op(doc!, "delete", "/api/invoices/{id}")["x-rules"];
    expect(del?.invariants).toBeUndefined();
  });

  it("states a `can` route's read gate apart from the gates its answer folds", async () => {
    const [doc] = await documents("policy-read-before-write");
    const can = op(doc!, "get", "/api/tasks/{id}/can_bump");
    expect(can["x-rules"]).toMatchObject({
      requires: [{ rule: 'read Task requires currentUser.role == "agent"', rung: "beforeLoad" }],
      allowedWhen: [
        'currentUser.role == "agent" or currentUser.role == "clerk" or currentUser.isSystem',
      ],
    });
    expect(Object.keys(can.responses)).toContain("403");
  });

  it("does not declare the operating-scope switch: only the tenancy floor reads it", async () => {
    const [doc] = await documents("tenancy-gated");
    for (const item of Object.values(doc!.paths)) {
      for (const o of Object.values(item)) expect(switchDeclared(o)).toBe(false);
    }
    expect(doc!.components.parameters).toBeUndefined();
  });

  it("declares the switch, with its 403, where the model reads currentTenant", async () => {
    const [doc] = await documents("org-context");
    const ops = Object.values(doc!.paths).flatMap((item) => Object.values(item));
    expect(ops.length).toBeGreaterThan(0);
    for (const o of ops) {
      expect(switchDeclared(o)).toBe(true);
      expect(Object.keys(o.responses)).toContain("403");
    }
  });
});

/** Operations whose 403 the entry surface does not see yet.  They ratchet: an
 *  entry that stops disagreeing fails until its line is removed. */
const GATE_WAIVERS: Record<string, string> = {
  "audit-on-base: GET /api/assets": "#6864",
  "audit-on-base: GET /api/assets/{id}": "#6864",
  "audit-on-base: GET /api/machines": "#6864",
  "audit-on-base: GET /api/machines/{id}": "#6864",
  "base-reference: GET /api/companies": "#6864",
  "base-reference: GET /api/companies/{id}": "#6864",
  "base-reference: GET /api/parties": "#6864",
  "base-reference: GET /api/parties/{id}": "#6864",
  "inheritance-read-gates: GET /api/crews": "#6864",
  "inheritance-read-gates: GET /api/vehicles": "#6864",
  "inheritance-read-gates: GET /api/vehicles/{id}": "#6864",
  "policy-on-base: GET /api/crews": "#6864",
  "policy-on-base: GET /api/lorries": "#6864",
  "policy-on-base: GET /api/lorries/{id}": "#6864",
  "policy-on-base: GET /api/vehicles": "#6864",
  "policy-on-base: GET /api/vehicles/{id}": "#6864",
  // The gate is judged for the service principal the handler's block runs as, so it is
  // no rule of the caller's; a refusal in the block would still answer 403.
  "service-principal: POST /api/orders/sweep-as-janitor": "with currentUser = Janitor",
};

describe("403 in every corpus document", () => {
  it("is listed exactly where a gate exists: a requires gate or the operating-scope switch", async () => {
    const names = fs
      .readdirSync(CORPUS)
      .filter((f) => f.endsWith(".ddd"))
      .map((f) => f.slice(0, -4));
    const wrong: string[] = [];
    let checked = 0;
    for (const name of names) {
      let docs: Doc[];
      try {
        docs = await documents(name);
      } catch {
        continue;
      }
      for (const doc of docs) {
        for (const [p, item] of Object.entries(doc.paths)) {
          for (const [m, o] of Object.entries(item)) {
            if (!o["x-rules"] && !o.responses["403"]) continue;
            checked++;
            const gated = (o["x-rules"]?.requires?.length ?? 0) > 0 || switchDeclared(o);
            const listed = "403" in o.responses;
            if (gated !== listed) wrong.push(`${name}: ${m.toUpperCase()} ${p}`);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(wrong.sort()).toEqual(Object.keys(GATE_WAIVERS).sort());
  }, 1_200_000);
});

/** Gated entries whose document disagrees with the plan.  They ratchet: an
 *  entry that stops disagreeing fails until its line is removed. */
const PLAN_GATE_WAIVERS: Record<string, string> = {};

describe("403 and x-rules.requires follow the plan's gates", () => {
  // Every api entry the plan gives a refusing gate — a derived route's
  // `requires`, or a routed handler's `domain` rung (its body's own
  // `requires`, its call-site gates, a query's by-id read deny) — is
  // rendered with 403 and one `x-rules.requires` entry per gate.  A probe's
  // operation gates fold into `{ allowed }` and are not counted.
  it("declares 403 and every gate wherever the entry surface gates an api entry", async () => {
    const names = fs
      .readdirSync(CORPUS)
      .filter((f) => f.endsWith(".ddd"))
      .map((f) => f.slice(0, -4));
    const wrong: string[] = [];
    let gated = 0;
    let domain = 0;
    for (const name of names) {
      let model: Awaited<ReturnType<typeof buildLoomModel>>;
      try {
        model = await buildLoomModel(fixture(name));
      } catch {
        continue;
      }
      for (const sys of systemsOf(model)) {
        const docs = renderSystemOpenApi(sys);
        for (const d of sys.deployables) {
          const text = docs.get(serviceSlug(d.name));
          if (!text) continue;
          const doc = JSON.parse(text) as Doc;
          const want = new Set(d.contextNames);
          const contexts = sys.subdomains
            .flatMap((m) => m.contexts)
            .filter((c) => want.has(c.name));
          for (const e of httpEntries(entrySurface({ deployable: d, contexts, sys }))) {
            if (e.role !== "api" || e.kind === "gateProbe" || e.gates.length === 0) continue;
            gated++;
            if (e.ladder.some((r) => r.step === "domain")) domain++;
            const o = doc.paths[e.trigger.path]?.[e.trigger.method];
            const rules = o?.["x-rules"]?.requires?.length ?? 0;
            if (!o || !("403" in o.responses) || rules < e.gates.length) {
              wrong.push(`${name}: ${e.trigger.method.toUpperCase()} ${e.trigger.path}`);
            }
          }
        }
      }
    }
    expectReach("gated api entries", gated, 60);
    expectReach("gated entries on the domain rung", domain, 6);
    expect([...new Set(wrong)].sort()).toEqual(Object.keys(PLAN_GATE_WAIVERS).sort());
  }, 900_000);
});

describe("a query-time projection's error statuses", () => {
  const ctx = { enums: [], valueObjects: [] } as unknown as BoundedContextIR;
  const projection = (over: object): ProjectionIR =>
    ({ params: [], query: {}, ...over }) as unknown as ProjectionIR;

  it("publishes 422 for a parameterised read and no 403 for an ungated one", async () => {
    const [doc] = await documents("projection-params");
    const read = op(doc!, "get", "/api/projections/qualifying");
    expect(Object.keys(read.responses)).toEqual(["200", "422"]);
  });

  it("declares 403 for a gate, 422 for a parameter, and neither otherwise", () => {
    const gate = { query: { requires: { kind: "literal", lit: "bool", value: "true" } } };
    const params = [{ name: "n", type: { kind: "primitive", name: "int" } }];
    expect(queryProjectionRouteStatuses(projection({}), ctx)).toEqual([]);
    expect(queryProjectionRouteStatuses(projection(gate), ctx)).toEqual([403]);
    expect(queryProjectionRouteStatuses(projection({ ...gate, params }), ctx)).toEqual([403, 422]);
  });
});
