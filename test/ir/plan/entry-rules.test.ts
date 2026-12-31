// The entry-rules plan (`src/ir/plan/entry-rules.ts`, `version-rung.ts`): the
// model's rules gathered per entry, as the contract's `x-rules`, the briefs
// and the probes read them.  Pinned on the M2 exit fixture, `tenancy-gated`,
// whose wire golden is the node behaviour each fact must agree with.

import { describe, expect, it } from "vitest";
import { entryRules, tenantContextDeclared } from "../../../src/ir/plan/entry-rules.js";
import { type Entry, entrySurface, httpEntries } from "../../../src/ir/plan/entry-surface.js";
import { referencePath } from "../../../src/ir/plan/ref-scope.js";
import { IF_MATCH_ANY, IF_MATCH_PATTERN } from "../../../src/ir/plan/version-rung.js";
import type { BoundedContextIR, SystemIR } from "../../../src/ir/types/loom-ir.js";
import { buildLoomModel } from "../../_helpers/index.js";
import { theSystem } from "../../_helpers/system-view.js";
import { corpusSourceFor } from "../../fixtures/corpus/harness.js";

async function load(feature: string) {
  const loom = await buildLoomModel(corpusSourceFor(feature, "node"));
  const sys = theSystem(loom) as SystemIR;
  const d = sys.deployables.find((x) => x.name === "d")!;
  const contexts: BoundedContextIR[] = sys.subdomains
    .flatMap((s) => s.contexts)
    .filter((c) => d.contextNames.includes(c.name));
  const surface = entrySurface({ deployable: d, contexts, sys });
  const at = (method: string, path: string): Entry => {
    const e = httpEntries(surface).find(
      (x) => x.trigger.method === method && x.trigger.path === path,
    );
    if (!e) throw new Error(`no ${method} ${path}`);
    return e;
  };
  return { sys, contexts, at, rules: (e: Entry) => entryRules(e, { sys, contexts }) };
}

describe("entryRules on the exit fixture", () => {
  it("checks the aggregate's invariant on every write, keyed by its rule code", async () => {
    const m = await load("tenancy-gated");
    for (const [method, path] of [
      ["post", "/api/invoices"],
      ["post", "/api/invoices/{id}/update"],
      ["post", "/api/invoices/{id}/write_off"],
    ] as const) {
      const [save] = m.rules(m.at(method, path)).saves;
      expect(save).toMatchObject({ context: "Billing", aggregate: "Invoice" });
      expect(save!.invariants.map((i) => i.key)).toEqual([
        "Billing.Invoice.rule.amountNotNegative",
      ]);
    }
    expect(m.rules(m.at("get", "/api/invoices/{id}")).saves).toEqual([]);
  });

  it("admits a payment's invoice in the row's tenant and its plan globally", async () => {
    const m = await load("tenancy-gated");
    const refs = m.rules(m.at("post", "/api/payments")).saves[0]!.references;
    expect(refs.map((r) => [referencePath(r), r.target, r.scope])).toEqual([
      ["invoice", "Invoice", "row-tenant"],
      ["plan", "Plan", "global"],
    ]);
    // The workflow start writes a Payment, so it admits the same references.
    const wf = m.rules(m.at("post", "/api/workflows/pay_invoice")).saves;
    expect(wf.map((s) => s.aggregate)).toContain("Payment");
  });

  it("states merge-patch on the canonical update and on no other operation", async () => {
    const m = await load("tenancy-gated");
    expect(m.rules(m.at("post", "/api/invoices/{id}/update")).update).toBe("merge-patch");
    expect(m.rules(m.at("post", "/api/invoices/{id}/write_off")).update).toBeUndefined();
  });

  it("reads If-Match on update and destroy, and sends the ETag on the by-id read", async () => {
    const m = await load("tenancy-gated");
    expect(m.rules(m.at("post", "/api/invoices/{id}/update")).concurrency).toEqual({
      ifMatch: true,
      etag: false,
    });
    expect(m.rules(m.at("delete", "/api/invoices/{id}")).concurrency.ifMatch).toBe(true);
    expect(m.rules(m.at("get", "/api/invoices/{id}")).concurrency).toEqual({
      ifMatch: false,
      etag: true,
    });
  });

  it("gives the registry its self-scope", async () => {
    const m = await load("tenancy-gated");
    const floor = m.rules(m.at("get", "/api/organizations/{id}")).floor;
    expect(floor).toMatchObject({ stance: "registry" });
    expect(floor!.predicate).toBeDefined();
    expect(m.rules(m.at("get", "/api/invoices/{id}")).floor).toMatchObject({
      stance: "tenantOwned",
    });
    expect(m.rules(m.at("get", "/api/plans/{id}")).floor).toEqual({ stance: "crossTenant" });
  });

  it("does not declare the operating-scope switch where only the tenancy floor reads it", async () => {
    const m = await load("tenancy-gated");
    expect(tenantContextDeclared(m.sys)).toBe(false);
    expect(m.rules(m.at("get", "/api/invoices")).tenantContext).toBe(false);
  });
});

describe("the gates on an entry", () => {
  it("names the requires gate with its source text, before the load", async () => {
    const m = await load("tenancy-gated");
    expect(m.rules(m.at("post", "/api/invoices/{id}/write_off")).gates).toMatchObject([
      { step: "requires", source: 'currentUser.role == "agent"' },
    ]);
    expect(m.rules(m.at("post", "/api/invoices/{id}/update")).gates).toEqual([]);
  });
});

describe("tenantContextDeclared", () => {
  it("declares the switch where the model reads currentTenant itself", async () => {
    const m = await load("org-context");
    expect(tenantContextDeclared(m.sys)).toBe(true);
  });
});

describe("the If-Match grammar", () => {
  const re = new RegExp(IF_MATCH_PATTERN);
  it("names a version by a strong tag, a weak tag or a bare number", () => {
    for (const v of ['"3"', 'W/"3"', "3"]) expect(re.exec(v)?.slice(1).find(Boolean)).toBe("3");
    for (const v of ['"x"', "", '"3', "v3"]) expect(re.test(v), v).toBe(false);
    expect(IF_MATCH_ANY).toBe("*");
  });
});
