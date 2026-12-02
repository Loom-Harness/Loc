// The model's rules in the reference OpenAPI document: each operation's
// `x-rules` (owner rulings 661, 663, 667), `403` only where a gate exists, and
// the `x-org-context` switch only where the model reads `organizationContext`
// (ruling 664).  These are claims about the compiler's own artefact, so they
// are asserted on the document.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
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
  (o.parameters ?? []).some((p) => p.$ref === "#/components/parameters/OrgContext");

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
      selfScope: "guid-from-string",
    });
    // A delete checks no invariant and admits no reference.
    const del = op(doc!, "delete", "/api/invoices/{id}")["x-rules"];
    expect(del?.invariants).toBeUndefined();
  });

  it("does not declare the operating-scope switch: only the tenancy floor reads it", async () => {
    const [doc] = await documents("tenancy-gated");
    for (const item of Object.values(doc!.paths)) {
      for (const o of Object.values(item)) expect(switchDeclared(o)).toBe(false);
    }
    expect(doc!.components.parameters).toBeUndefined();
  });

  it("declares the switch, with its 403, where the model reads organizationContext", async () => {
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
  // An explicit route's handler answers 403 from a gate it runs (a gated
  // operation it calls, or a masked-field filter); the entry surface records
  // no gate for an explicit route.
  "audit-history-guarded: POST /api/employees/{employee}/promote-now": "#6905",
  "by-id-deny-handlers: GET /api/store/notes/{id}": "#6926",
  "by-id-deny-handlers: GET /api/store/secrets/{id}": "#6926",
  "by-id-deny-handlers: POST /api/store/secrets/{id}/reword": "#6926",
  "can-scaffold: POST /api/tickets/{id}/reassign": "#6905",
  "field-mask: GET /api/employees/by_national_id": "#6905",
  // A scaffolded handler's create / destroy / operation call owes that
  // action's gate (`callGates`): the route answers 403, and its x-rules state
  // no gate.
  "lifecycle-guard-scaffolded: DELETE /api/crates/{id}": "#6926",
  "lifecycle-guard-scaffolded: DELETE /api/shipments/{id}": "#6926",
  "lifecycle-guard-scaffolded: POST /api/shipments": "#6926",
  "lifecycle-guard-scaffolded: POST /api/shipments/{id}/hold": "#6926",
  // A scaffolded merge-patch update runs the mask's hoisted write gate: the
  // route answers 403, and its x-rules state no gate.
  "merge-patch-gate-scaffolded: POST /api/budgets/{id}/update": "#6926",
  "merge-patch-gate-scaffolded: POST /api/vaults/{id}/update": "#6926",
  "inheritance-read-gates: GET /api/crews": "#6864",
  "inheritance-read-gates: GET /api/vehicles": "#6864",
  "inheritance-read-gates: GET /api/vehicles/{id}": "#6864",
  "read-gates: GET /api/orders/{id}/can_reopen": "#6863",
  "read-gates: GET /api/projections/open_orders": "#6820",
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
  }, 600_000);
});
