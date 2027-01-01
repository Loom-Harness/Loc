// The probe generator (`src/conformance/probes.ts`) on the M2 exit fixture:
// it derives, from the plan facts alone, every probe spike S24 wrote by hand
// for this model (#6842, comment 7319678584) — the tenant floor on every
// entry, a foreign row answering like a missing one, reference admission on
// every write path, the `requires` gate with its ladder order, the invariant
// on create and update, the authentication variants, the declared criterion
// read — plus the oracle tier.  On the gate's proof model it adds
// masks and a delete admitted by its own gate
//
// What the probes DO against a server is proved by the exit proof
// (`exit-proof.test.ts`): the generated node backend passes them and each
// planted leak fails them.  This suite pins which rules are probed where, so a
// plan change that silently drops a probe fails here.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Probe, ProbeSet } from "../../src/conformance/probes.js";
import {
  fillRunText,
  isMarker,
  resalted,
  runText,
  runTextLike,
} from "../../src/conformance/run-text.js";
import { withPlurals } from "../_helpers/plurals.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";
import { loadFixture, loadSource, probesOf } from "./_load.js";
import { exitGateSource } from "./exit-model.js";
import { memberGateSource } from "./member-model.js";

const has = (set: ProbeSet, statement: string, entry: string): Probe | undefined =>
  set.probes.find((p) => p.rule.statement === statement && p.entry === entry);

const TENANT_INVOICE = "tenancy: Invoice tenantOwned under `tenant: user.tenantId`";
const TENANT_PAYMENT = "tenancy: Payment tenantOwned under `tenant: user.tenantId`";

describe("probes on the exit fixture", async () => {
  const set = probesOf(await loadFixture("tenancy-gated"));

  it("leaves nothing unprobed", () => {
    expect(set.notProbed).toEqual([]);
  });

  it("probes the tenant floor on every entry that loads an Invoice or a Payment", () => {
    for (const entry of [
      "GET /api/invoices/{id}",
      "DELETE /api/invoices/{id}",
      "POST /api/invoices/{id}/update",
      "POST /api/invoices/{id}/write_off",
      "POST /api/invoices/{id}/defer",
      "POST /api/invoices/{id}/owed",
      "GET /api/invoices",
    ]) {
      expect(has(set, TENANT_INVOICE, entry), entry).toBeDefined();
    }
    for (const entry of [
      "GET /api/payments/{id}",
      "DELETE /api/payments/{id}",
      "POST /api/payments/{id}/relink",
      "POST /api/payments/{id}/update",
      "GET /api/payments",
    ]) {
      expect(has(set, TENANT_PAYMENT, entry), entry).toBeDefined();
    }
    expect(
      has(
        set,
        `${TENANT_INVOICE}: a foreign row answers like a missing one`,
        "GET /api/invoices/{id}",
      ),
    ).toBeDefined();
    expect(
      has(
        set,
        `${TENANT_INVOICE}: the tenant is stamped from the principal, never the body`,
        "POST /api/invoices",
      ),
    ).toBeDefined();
  });

  it("judges a forged tenant by the row where it is taken, by a control where it is refused", () => {
    const p = has(
      set,
      `${TENANT_INVOICE}: the tenant is stamped from the principal, never the body`,
      "POST /api/invoices",
    )!;
    const [forged, control, read] = p.steps;
    expect(p.steps).toHaveLength(3);
    const { tenant, ...plain } = forged!.body as Record<string, unknown>;
    expect(tenant).toBe("{{tenant:B}}");
    expect(forged).toMatchObject({ role: "attack", as: { principal: "A" } });
    expect(control).toMatchObject({
      role: "setup",
      after: "refused",
      as: { principal: "A" },
      path: forged!.path,
      body: plain,
      expect: [{ kind: "status", in: [200, 201] }],
    });
    expect(control!.body).not.toHaveProperty("tenant");
    expect(read).toMatchObject({
      role: "check",
      after: "accepted",
      as: { principal: "B" },
      path: "/api/invoices/{{row_id}}",
      expect: [{ kind: "status", in: [404] }],
    });
  });

  it("seeds a tenant registry row by another caller than the row itself", () => {
    const seeded = set.probes.filter((p) =>
      p.rule.statement.startsWith("concurrency: Organization"),
    );
    expect(seeded).not.toEqual([]);
    for (const p of seeded) {
      expect(p.steps[0]).toMatchObject({ role: "setup", as: { principal: "S" } });
      expect(p.principals.S!.claims).toMatchObject({ tenantId: "{{tenant:A}}" });
      expect(p.principals.A!.claims).toMatchObject({ tenantId: "{{row_id}}" });
    }
  });

  it("attacks the tenant floor as another tenant with the same role", () => {
    const p = has(set, TENANT_INVOICE, "POST /api/invoices/{id}/write_off")!;
    expect(p.principals.B!.claims).toMatchObject({ tenantId: "{{tenant:B}}", role: "agent" });
    expect(p.steps.find((s) => s.role === "attack")).toMatchObject({
      as: { principal: "B" },
      expect: [{ kind: "status", in: [404] }, { kind: "absent" }],
    });
  });

  it("probes the declared criterion read as a leak scan through its path parameter", () => {
    const p = set.probes.find(
      (x) => x.entry === "GET /api/invoices/by_number/{n}" && x.rule.kind === "tenancy",
    )!;
    expect(p.rule.statement).toContain("Invoice tenantOwned");
    const attack = p.steps.find((s) => s.role === "attack")!;
    expect(attack.path).toMatch(/^\/api\/invoices\/by_number\/scan0-number-\{\{run\}\}$/);
  });

  it("probes reference admission on every write path that takes an Invoice", () => {
    const rule = "reference: Payment.invoice admits only the caller's Invoice rows (tenantOwned)";
    for (const entry of [
      "POST /api/payments",
      "POST /api/payments/{id}/relink",
      "POST /api/payments/{id}/update",
      "POST /api/workflows/pay_invoice",
    ]) {
      const p = has(set, rule, entry);
      expect(p, entry).toBeDefined();
      expect(p!.steps.at(-1)).toMatchObject({
        as: { principal: "B" },
        expect: [{ kind: "status", in: [422] }],
      });
    }
    // The relink parameter is `to`, the workflow's `inv`: the reference
    // travels in whichever field carries the `Invoice id`.
    expect(
      JSON.stringify(has(set, rule, "POST /api/payments/{id}/relink")!.steps.at(-1)!.body),
    ).toContain('"to"');
    expect(
      JSON.stringify(has(set, rule, "POST /api/workflows/pay_invoice")!.steps.at(-1)!.body),
    ).toContain('"inv"');
  });

  it("probes the requires gate with a refused and a granted role, before the load", () => {
    const p = has(
      set,
      'requires: Invoice.writeOff requires currentUser.role == "agent"',
      "POST /api/invoices/{id}/write_off",
    )!;
    expect(p.principals.R!.claims.role).not.toBe("agent");
    expect(p.principals.G!.claims.role).toBe("agent");
    const attacks = p.steps.filter((s) => s.role === "attack");
    expect(attacks.map((s) => [s.as, s.path, s.expect[0]])).toEqual([
      [{ principal: "R" }, "/api/invoices/{{row_id}}/write_off", { kind: "status", in: [403] }],
      [{ principal: "R" }, "/api/invoices/{{absent}}/write_off", { kind: "status", in: [403] }],
      [
        { principal: "G" },
        "/api/invoices/{{row_id}}/write_off",
        { kind: "status", in: [200, 201, 204] },
      ],
    ]);
  });

  it("probes the invariant on create and on the merge-patch update with a breaking value", () => {
    const rule = "invariant: Invoice.amountNotNegative (amountDue >= 0)";
    for (const entry of ["POST /api/invoices", "POST /api/invoices/{id}/update"]) {
      const attack = has(set, rule, entry)!.steps.find((s) => s.role === "attack")!;
      expect((attack.body as { amountDue: number }).amountDue).toBeLessThan(0);
      expect(attack.expect[0]).toEqual({ kind: "status", in: [422] });
    }
  });

  it("probes authentication on every caller entry, and the bad-token variants once", () => {
    const authn = set.probes.filter((p) => p.rule.kind === "authn");
    expect(authn.length).toBeGreaterThanOrEqual(25);
    const variants = authn.flatMap((p) =>
      p.steps.map((s) => ("token" in s.as ? s.as.token : "none")),
    );
    for (const v of ["none", "forged", "expired", "wrong-issuer", "wrong-audience", "malformed"])
      expect(variants).toContain(v);
    // Only a model whose provider sets `token_use` is asked to check it.
    expect(variants).not.toContain("wrong-use");
  });

  it("asks for `token_use` where the model's provider sets it", async () => {
    const cognito = probesOf(
      await loadSource(`
system Shop {
  user { id: string }
  auth { provider: cognito  enforcement: opt }
  subdomain D { context C has handlers {
    aggregate Item is optimisticallyConcurrent, has crud { name: string }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] resources: [st] serves: A port: 3000 auth: required }
}
language Domain { term Item { plural: Items } }`),
    );
    const steps = cognito.probes.flatMap((p) => p.steps);
    expect(steps.filter((s) => "token" in s.as && s.as.token === "wrong-use")).toHaveLength(1);
  });

  it("probes concurrency and merge-patch in the oracle tier", () => {
    const oracle = set.probes.filter((p) => p.tier === "oracle");
    expect(oracle.map((p) => p.rule.kind).sort()).toEqual(
      expect.arrayContaining(["concurrency", "merge-patch"]),
    );
    const stale = has(
      set,
      "concurrency: Invoice — a write honours If-Match",
      "POST /api/invoices/{id}/update",
    )!;
    expect(stale.steps.filter((s) => s.role === "attack").map((s) => s.expect[0])).toEqual([
      { kind: "status", in: [409] },
      { kind: "status", in: [400] },
    ]);
  });

  it("controls crossTenant and the tenant registry", () => {
    expect(
      has(set, "tenancy: Plan crossTenant under `tenant: user.tenantId`", "GET /api/plans/{id}"),
    ).toBeDefined();
    const reg = set.probes.find(
      (p) => p.entry === "GET /api/organizations/{id}" && p.rule.kind === "tenancy",
    )!;
    // Another tenant gets 404; the tenant the row is (claim = its id) gets 200.
    expect(reg.principals.C!.claims.tenantId).toBe("{{row_id}}");
  });

  it("names a rule in every probe and drives every principal it declares", () => {
    for (const p of set.probes) {
      expect(p.rule.statement.startsWith(`${p.rule.kind}:`), p.id).toBe(true);
      expect(
        p.steps.some((s) => s.role === "attack"),
        p.id,
      ).toBe(true);
      for (const s of p.steps) {
        if ("principal" in s.as) expect(Object.keys(p.principals), p.id).toContain(s.as.principal);
      }
    }
  });
});

describe("probes on the gate's proof model", async () => {
  const set = probesOf(await loadSource(exitGateSource()));

  it("probes a mask on the by-id read and the list", () => {
    const rule = 'mask: Note.secret mask unless currentUser.role == "agent"';
    for (const entry of ["GET /api/notes/{id}", "GET /api/notes"]) {
      const p = has(set, rule, entry)!;
      expect(p.principals.M!.claims.role).not.toBe("agent");
      expect(p.principals.V!.claims.role).toBe("agent");
    }
  });

  it("probes a delete by the row's read gate first, then by its own gate", () => {
    // The caller the destroy gate refuses passes the read gate (a clerk) and
    // is refused on the loaded row, so an absent id is not probed 403.
    const own = has(
      set,
      'requires: Ticket destroy requires currentUser.role == "agent"',
      "DELETE /api/tickets/{id}",
    )!;
    expect(own.principals.R!.claims.role).toBe("clerk");
    // The caller the read gate refuses passes the destroy gate (an agent) and
    // is refused 403 for an existing and a missing id alike.
    const read = has(
      set,
      "requires: Ticket destroy requires find byId",
      "DELETE /api/tickets/{id}",
    )!;
    expect(read.principals.R!.claims.role).toBe("agent");
    expect(read.steps.filter((s) => s.role === "attack")).toMatchObject([
      { method: "DELETE", expect: [{ kind: "status", in: [403] }] },
      { method: "DELETE", expect: [{ kind: "status", in: [403] }] },
    ]);
    // No caller passes both gates, so neither probe carries a granted control, and
    // no probe says the read gate does not decide a delete.
    expect(read.principals.G).toBeUndefined();
    expect(
      has(
        set,
        "requires: a delete of Ticket is admitted by its write gate, not its read gate",
        "DELETE /api/tickets/{id}",
      ),
    ).toBeUndefined();
  });

  it("names the mask's hoisted write gate on the merge-patch update", () => {
    const p = set.probes.find(
      (x) => x.entry === "POST /api/notes/{id}/update" && x.rule.kind === "requires",
    )!;
    expect(
      JSON.stringify(
        p.steps.find((s) => s.as && "principal" in s.as && s.as.principal === "R")!.body,
      ),
    ).toContain('"secret"');
  });
});

describe("deny-by-default", async () => {
  const src = `system S {
  user { id: guid  role: string }
  auth {
    enforcement: denyByDefault
    oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID") }
  }
  subdomain Core {
    context Ops has handlers {
      aggregate Thing is optimisticallyConcurrent, has crud { name: string }
    }
  }
  api OpsApi has routes(of: Core)
  storage primary { type: postgres }
  resource opsState { for: Ops, kind: state, use: primary }
  deployable d { platform: node  contexts: [Ops]  resources: [opsState]  serves: OpsApi  auth: required }
}`;
  const set = probesOf(await loadSource(withPlurals(src)));

  it("refuses every caller on an aggregate read nobody gated", () => {
    for (const entry of ["GET /api/things", "GET /api/things/{id}"]) {
      const p = set.probes.find((x) => x.entry === entry && x.rule.kind === "deny-by-default")!;
      expect(p.rule.statement).toContain("Thing has no read gate");
      expect(p.steps.filter((s) => s.role === "attack").map((s) => s.expect[0])).toEqual([
        { kind: "status", in: [403] },
        ...(entry.includes("{id}") ? [{ kind: "status", in: [403] }] : []),
      ]);
    }
  });
});

describe("an entry no caller passes", async () => {
  const src = `system S {
  roles { agent }
  user { id: guid  role: string }
  auth {
    enforcement: denyByDefault
    oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID") }
  }
  subdomain Core {
    context Ops has handlers {
      aggregate Thing is optimisticallyConcurrent {
        name: string
        create(name: string) requires currentUser.role == agent { }
      }
    }
  }
  api OpsApi has routes(of: Core)
  storage primary { type: postgres }
  resource opsState { for: Ops, kind: state, use: primary }
  deployable d { platform: node  contexts: [Ops]  resources: [opsState]  serves: OpsApi  auth: required }
}`;
  const set = probesOf(await loadSource(withPlurals(src)));

  it("is probed for its authentication and its deny alone", () => {
    const entry = "GET /api/things/{id}";
    expect(set.notProbed.filter((n) => n.entry === entry)).toEqual([]);
    const kinds = set.probes.filter((p) => p.entry === entry).map((p) => p.rule.kind);
    expect([...new Set(kinds)].sort()).toEqual(["authn", "deny-by-default"]);
  });
});

describe("a deployable that names its tenant by header or path", () => {
  it.each([
    "tenant-source",
    "tenant-source-path",
  ])("%s probes sign-in only and reports every other family as not probed, with the reason", async (fixture) => {
    const set = probesOf(await loadFixture(fixture));
    expect(set.probes.length).toBeGreaterThan(0);
    expect(new Set(set.probes.map((p) => p.rule.kind))).toEqual(new Set(["authn"]));
    const unprobed = set.notProbed.filter((n) =>
      /names its tenant by (header|path)/.test(n.reason),
    );
    expect(unprobed.length).toBeGreaterThan(0);
  });
});

describe("probes on routes whose parameter is not called `id`", async () => {
  const api = "  api BillingApi has routes(of: Core) {\n";
  const context = "    context Billing has handlers, multitenancy {\n";
  const source = exitGateSource()
    .replace(
      api,
      `${api}    route GET "/notes/found/{note}" send Billing.FindNote
    route GET "/notes/card/{note}" send Billing.NoteCard\n`,
    )
    .replace(
      context,
      `${context}      payload Card { title: string }
      query FindNote { note: Note id }
      queryHandler FindNote(q: FindNote): Note { let n = Note.get(q.note) return n }
      query NoteCard { note: Note id }
      queryHandler NoteCard(q: NoteCard): Card requires currentUser.role == agent {
        let n = Note.get(q.note)
        return Card { title: n.title }
      }\n`,
    );
  const set = probesOf(await loadSource(source));

  it("sends no request with an unfilled path parameter", () => {
    const sent = set.probes.flatMap((p) => p.steps.map((s) => `${p.id} ${s.method} ${s.path}`));
    expect(sent.filter((r) => /(^|[^{])\{[^{}]+\}(?!\})/.test(r))).toEqual([]);
  });

  it("probes a second by-id read like the first", () => {
    const tenancy = "tenancy: Note tenantOwned under `tenant: user.tenantId`";
    expect(has(set, tenancy, "GET /api/notes/found/{note}")).toBeDefined();
    expect(has(set, tenancy, "GET /api/notes/{id}")).toBeDefined();
  });

  it("refuses a handler route by its gate, and leaves out a control no row answers", () => {
    const p = set.probes.find(
      (x) => x.rule.kind === "requires" && x.entry === "GET /api/notes/card/{note}",
    );
    expect(p?.steps.map((s) => s.path)).toEqual(["/api/notes/card/{{absent}}"]);
  });
});

// Under a membership tenancy `currentUser.role` is the caller's membership
// row, so a principal of a tenant is seated by setup steps, not by claims.  What
// the probes DO against a server is the exit proof's member model; this pins
// the plan of them, which no booted tier in CI reads.
describe("probes on a membership tenancy", async () => {
  const set = probesOf(await loadSource(memberGateSource()));
  const rename = set.probes.find(
    (p) => p.rule.statement === 'requires: Member.rename requires currentUser.role == "admin"',
  )!;

  it("probes a role gate with members of a granting and a refusing role", () => {
    expect(rename.principals.R!.member).toMatchObject({ org: "A", role: "clerk" });
    expect(rename.principals.G!.member).toMatchObject({ org: "A", role: "admin" });
  });

  it("founds the tenant, has the founder invite each member and binds the invite first", () => {
    const setup = rename.steps.slice(
      0,
      rename.steps.findIndex((s) => s.role === "attack"),
    );
    const who = setup.map((s) =>
      "principal" in s.as ? `${s.as.principal} ${s.method} ${s.path}` : "",
    );
    expect(who.slice(0, 9)).toEqual([
      "founder_A POST /api/orgs",
      ...["S", "R", "G", "C"].flatMap((m) => [
        "owner_A POST /api/members",
        `${m} GET /api/me/memberships`,
      ]),
    ]);
    expect(setup[0]!.body).toMatchObject({ owner: "owner-a-{{run}}@probe.example" });
    expect(setup[1]).toMatchObject({ body: { email: "{{member:S}}" }, retryOn: [403] });
    expect(setup[2]!.as).toMatchObject({
      claims: { email: "{{member:S}}", emailVerified: true },
    });
  });

  it("claims a member's tenant, not a tenant of its own", () => {
    expect(rename.principals.G!.claims.tenantId).toBe("{{org:A}}");
  });

  it("reports the check as not probed where the model exposes no invite route", async () => {
    const bare = probesOf(await loadSource(memberGateSource().replace(", founderRole: admin", "")));
    expect(bare.probes.some((p) => Object.values(p.principals).some((x) => x.member))).toBe(false);
    const reasons = bare.notProbed.filter((n) => n.entry === "POST /api/members/{id}/rename");
    expect(reasons.length).toBeGreaterThan(0);
    for (const n of reasons) {
      expect(n.reason).toContain("the model exposes no invite route");
    }
  });
});

// The `policy {}` level rules and `deny` decide which rows of his own tenant a
// caller reaches.  A control made as a caller who does not reach the row would
// fail a correct server.
describe("probes on rows a rule closes", async () => {
  const cached = probesOf(await loadFixture("cache-by-id"));
  const denied = probesOf(await loadFixture("policy-deny"));
  const byEntry = (set: ProbeSet, kind: string, entry: string) =>
    set.probes.find((p) => p.rule.kind === kind && p.entry === entry);

  it("reads the row back as a caller the level rules admit", () => {
    // `allow local on Note when manager`, `allow own on Note when clerk`.
    const p = byEntry(cached, "tenancy", "POST /api/notes/{id}/update")!;
    const check = p.steps.find((s) => s.role === "check")!;
    const as = "principal" in check.as ? check.as.principal : "";
    expect(p.principals[as]!.claims.role).toBe("manager");
  });

  it("does without the control where no caller reaches the row, and says so", () => {
    const p = byEntry(denied, "tenancy", "DELETE /api/secrets/{id}")!;
    expect(p.steps.map((s) => s.role)).toEqual(["setup", "attack"]);
    expect(p.title).toContain("without the control: no caller reaches the row");
  });

  it("reports a probe as not probed when nothing is left of it without the row", () => {
    const gone = denied.notProbed.filter((n) => n.entry === "GET /api/secrets/{id}");
    expect(gone.map((n) => n.rule.statement)).toEqual(["concurrency on GET /api/secrets/{id}"]);
    expect(gone[0]!.reason).toContain("no caller the row rules and filters admit reaches the row");
  });

  it("has the creator act where `own` is the only rule", async () => {
    const source = exitGateSource()
      .replace(
        "aggregate Note is tenantOwned",
        "aggregate Note is tenantOwned, timestamped, attributed",
      )
      .replace("policy {", "policy {\n        allow own on Note\n");
    const set = probesOf(await loadSource(source));
    const p = byEntry(set, "concurrency", "POST /api/notes/{id}/update")!;
    const seeder = p.steps.find((s) => s.path === "/api/notes")!.as;
    expect(p.steps.map((s) => s.as)).toEqual(p.steps.map(() => seeder));
  });
});

// `rowVersion`, a page number and a count are 1: an answer searched for a
// masked 1 always carries it.
it("seeds a masked number that does not turn up by chance where an answer is searched", async () => {
  const set = probesOf(await loadFixture("cache-by-id"));
  const p = set.probes.find((x) => x.rule.kind === "mask" && x.entry === "GET /api/items")!;
  const cost = (p.steps[0]!.body as { cost: number }).cost;
  expect(String(cost)).toHaveLength(9);
  expect(p.steps[1]!.expect).toContainEqual({ kind: "absent", values: [String(cost)] });
});

// Each of these failed a correct generated server (`run-conform.mjs`, the gate
// over the corpus).
describe("what a probe sends to a server that is right", async () => {
  const probesFor = async (fixture: string) => probesOf(await loadFixture(fixture));
  const seedOf = (p: Probe) => p.steps.find((s) => s.role === "setup")!.body as Json;
  type Json = Record<string, unknown>;

  it("sends money as an amount and a guid as a UUID, which the contract spells `string`", async () => {
    const money = (await probesFor("auth-id-claim-foreign")).probes.filter((p) =>
      p.steps.some((s) => s.path === "/api/payments" && s.role === "setup"),
    );
    for (const p of money) expect(seedOf(p).amount).toBe("1.00");
    const guid = (await probesFor("exists-quantifier")).probes.flatMap((p) =>
      p.steps.filter((s) => s.path === "/api/category_shares" && s.role === "setup"),
    );
    expect(guid.length).toBeGreaterThan(0);
    for (const s of guid) expect((s.body as Json).grantee).toMatch(/^[0-9a-f]{8}-/);
  });

  it("fills the query parameters a gated read requires", async () => {
    const p = (await probesFor("field-mask")).probes.find(
      (x) => x.rule.kind === "requires" && x.entry === "GET /api/ranking",
    )!;
    expect(p.steps.map((s) => s.path)).toEqual(p.steps.map(() => "/api/ranking?grade=1"));
  });

  // Without `min` the read answers 422, and the scan would pass on nothing.
  it("fills the query parameters a leak scan's read requires", async () => {
    const p = (await probesFor("projection-abstract-base")).probes.find(
      (x) => x.rule.kind === "tenancy" && x.entry === "GET /api/projections/dear_units",
    )!;
    expect(p.steps.filter((s) => s.role === "attack").map((s) => s.path)).toEqual([
      "/api/projections/dear_units?min=1",
    ]);
  });

  it("seeds a row the aggregate's own filter shows", async () => {
    const p = (await probesFor("criterion-filter")).probes.find(
      (x) => x.rule.kind === "merge-patch",
    )!;
    expect(seedOf(p).region).toBe("EU");
  });

  it("does not probe a gate the body reaches only once it has found a row", async () => {
    const set = await probesFor("tenant-links-sharing");
    const unlink = "POST /api/partners/unlink";
    expect(set.probes.filter((p) => p.entry === unlink && p.rule.kind === "requires")).toEqual([]);
    expect(set.notProbed.find((n) => n.entry === unlink)?.reason).toContain(
      "once the body has found its row",
    );
  });

  it("asks a `can` route as a caller its read gate admits, and refuses one it does not", async () => {
    const can = (await probesFor("policy-read-before-write")).probes.filter(
      (p) => p.entry === "GET /api/tasks/{id}/can_bump",
    );
    const attackOf = (kind: string) => {
      const p = can.find((x) => x.rule.kind === kind)!;
      const attack = p.steps.find((s) => s.role === "attack")!;
      const by = "principal" in attack.as ? p.principals[attack.as.principal]! : undefined;
      return { role: by?.claims.role, expect: attack.expect[0] };
    };
    expect(attackOf("tenancy")).toEqual({ role: "agent", expect: { kind: "status", in: [404] } });
    const refused = attackOf("requires");
    expect(refused.role).not.toBe("agent");
    expect(refused.expect).toEqual({ kind: "status", in: [403] });
  });

  it("reads a provenanced value where the answer carries it", async () => {
    const p = (await probesFor("mask-reads")).probes.find(
      (x) => x.rule.statement.includes("Employee.cost") && x.entry === "GET /api/employees/{id}",
    )!;
    expect(p.steps.at(-1)!.expect).toContainEqual(
      expect.objectContaining({ pointer: "/cost/value" }),
    );
  });

  it("keeps another tenant's attack his own where `own` is the only rule", async () => {
    const source = exitGateSource()
      .replace(
        "aggregate Note is tenantOwned",
        "aggregate Note is tenantOwned, timestamped, attributed",
      )
      .replace("policy {", "policy {\n        allow own on Note\n");
    const p = probesOf(await loadSource(source)).probes.find(
      (x) => x.rule.kind === "tenancy" && x.entry === "GET /api/notes",
    )!;
    const attack = p.steps.find((s) => s.role === "attack")!.as;
    const as = "principal" in attack ? attack.principal : "";
    expect(p.principals[as]!.claims.tenantId).toBe("{{tenant:B}}");
  });

  it("does not make up an uploaded file", async () => {
    const source = exitGateSource()
      .replace(
        "aggregate Note is tenantOwned, optimisticallyConcurrent has crud {",
        "$& scan: File",
      )
      .replace("  storage ", "  storage disk { type: localDisk }\n  storage ");
    const set = probesOf(await loadSource(source));
    const create = "POST /api/notes";
    expect(set.probes.filter((p) => p.entry === create && p.rule.kind !== "authn")).toEqual([]);
    expect(set.notProbed.find((n) => n.entry === create)?.reason).toContain("uploads none");
  });
});

describe("a tenancy read-back asks only for what its reader may see", () => {
  const checked = async (source: string): Promise<Set<string>> => {
    const set = probesOf(await loadSource(source));
    return new Set(
      set.probes
        .filter((p) => p.rule.statement.startsWith("tenancy: Member tenantOwned"))
        .flatMap((p) =>
          p.steps.filter(
            (s) => s.role === "check" && "principal" in s.as && s.as.principal === "C",
          ),
        )
        .flatMap((s) => s.expect.flatMap((c) => (c.kind === "json" ? [c.pointer] : []))),
    );
  };

  it("reads a member's email back where a claim can see it", async () => {
    expect(await checked(memberGateSource())).toContain("/email");
  });

  // With no `profileReaders:`, the profile is masked for every caller.
  it("does not expect an email nobody may read", async () => {
    const source = memberGateSource().replace("profileReaders: MemberProfileReader, ", "");
    expect(source).not.toBe(memberGateSource());
    const pointers = await checked(source);
    expect(pointers).not.toContain("/email");
    expect(pointers).toContain("/role");
  });
});

describe("what a probe expects of a server that is right", () => {
  const checksOf = (set: ProbeSet) =>
    set.probes.flatMap((p) => p.steps.flatMap((s) => s.expect.map((c) => ({ p, s, c }))));

  // A foreign row's refusal is compared by its problem code, `/code` too.
  it("reads no `secret` field back", async () => {
    const source = readFileSync("test/behavioral/leaks/secret-exits.ddd", "utf8");
    for (const m of [await loadSource(source), await loadFixture("secret-flow")]) {
      const pointers = checksOf(probesOf(m)).flatMap(({ c }) =>
        c.kind === "json" && c.value !== "{{foreign}}" ? [c.pointer] : [],
      );
      for (const secret of ["/hash", "/spare", "/code", "/tokenHash", "/previous"]) {
        expect(pointers).not.toContain(secret);
      }
    }
    const pointers = checksOf(probesOf(await loadSource(source))).flatMap(({ c }) =>
      c.kind === "json" && c.value !== "{{foreign}}" ? [c.pointer] : [],
    );
    expect(pointers).toContain("/name");
  });

  it("mints a uuid for a tenant claim the token may lack", async () => {
    expect(probesOf(await loadFixture("shared-audit-no-tenant")).tenantFormat).toBe("uuid");
  });

  it("attacks the reference an operation stores, and not the one it takes out of a list", async () => {
    const send = "operation send(truck: Truck id) { trucks += truck }";
    const text = corpusSourceFor("tenant-child-rows", "node");
    expect(text).toContain(send);
    const set = probesOf(
      await loadSource(
        text.replace(
          send,
          `${send}
        operation swap(old: Truck id, next: Truck id) { trucks -= old  trucks += next }
        operation settle(truck: Truck id) { trucks -= truck  trucks += truck }`,
        ),
      ),
    );
    const rule = "reference: Order.trucks admits only the caller's Truck rows (tenantOwned)";
    const attack = (op: string) => has(set, rule, `POST /api/orders/{id}/${op}`)?.steps.at(-1);
    expect(attack("send")).toMatchObject({ body: { truck: "{{foreign_id}}" } });
    expect(attack("swap")).toMatchObject({ body: { next: "{{foreign_id}}" } });
    expect(attack("settle")).toMatchObject({ body: { truck: "{{foreign_id}}" } });
    expect(attack("recall")).toBeUndefined();
  });

  it("creates a row as a caller who may read the rows it refers to", async () => {
    const set = probesOf(await loadFixture("ref-in-process-held"));
    const creates = set.probes.flatMap((p) =>
      p.steps
        .filter((s) => s.path === "/api/orders" && s.method === "POST" && s.role === "setup")
        .map((s) => p.principals["principal" in s.as ? s.as.principal : ""]!.claims.role),
    );
    expect(creates.length).toBeGreaterThan(0);
    expect(new Set(creates)).toEqual(new Set(["manager"]));
    // Its reference to another tenant's row is still attacked.
    for (const entry of ["POST /api/orders", "POST /api/orders/{id}/relocate"]) {
      const rule = "reference: Order.loc admits only the caller's Loc rows (tenantOwned)";
      expect(has(set, rule, entry)!.steps.at(-1)).toMatchObject({
        role: "attack",
        as: { principal: "B" },
        expect: [{ kind: "status", in: [422] }],
      });
    }
  });

  it("invites a member in a role the invite's own rules let its caller give", async () => {
    // Only an owner invites an owner, and the founder is an admin.
    const set = probesOf(await loadFixture("registry-founded"));
    const invited = set.probes.flatMap((p) =>
      p.steps
        .filter((s) => s.path === "/api/members" && s.method === "POST")
        .map((s) => (s.body as { role?: string } | undefined)?.role),
    );
    expect(invited).toContain("admin");
    expect(invited).not.toContain("owner");
  });

  it("compares a masked value object without the members no answer holds", async () => {
    const source = exitGateSource()
      .replace(
        "aggregate Note is tenantOwned",
        "valueObject Home { street: string  secret door: string }\n      $&",
      )
      .replace(
        "optimisticallyConcurrent has crud {",
        "$& home: Home mask unless currentUser.role == agent",
      );
    const set = probesOf(await loadSource(source));
    const rule = 'mask: Note.home mask unless currentUser.role == "agent"';
    const street = "row-home-street-{{run}}";
    const door = "row-home-door-{{run}}";
    expect(has(set, rule, "GET /api/notes/{id}")!.steps.map((s) => s.expect.at(-1))).toMatchObject([
      { kind: "status" },
      { kind: "jsonNot", pointer: "/home", value: { street } },
      { kind: "json", pointer: "/home", value: { street } },
    ]);
    const byId = JSON.stringify(has(set, rule, "GET /api/notes/{id}")!.steps.slice(1));
    expect(byId).not.toContain(door);
    expect(has(set, rule, "GET /api/notes")!.steps.map((s) => s.expect.at(-1))).toMatchObject([
      { kind: "status" },
      { kind: "absent", values: [street, door] },
      { kind: "present", values: [street] },
    ]);
  });
});

// The one rule of the tenant starter's `Project` bounds a length.
describe("a row whose text a rule bounds by length", () => {
  const withRule = (rule: string) =>
    exitGateSource().replace(
      "aggregate Note is tenantOwned, optimisticallyConcurrent has crud {",
      `$& label: string  invariant ${rule}`,
    );
  const TENANT_NOTE = "tenancy: Note tenantOwned under `tenant: user.tenantId`";
  const noteEntries = [
    "GET /api/notes/{id}",
    "GET /api/notes",
    "POST /api/notes/{id}/update",
    "DELETE /api/notes/{id}",
  ];

  it.each([
    ["label.length > 0", (n: number) => n > 0],
    ["label.trim().length > 0", (n: number) => n > 0],
    ["label.length <= 5", (n: number) => n <= 5],
    ["label.length == 10", (n: number) => n === 10],
    ["label.length >= 3 and label.length < 6", (n: number) => n >= 3 && n < 6],
  ])("is created, and its tenant probed: %s", async (rule, kept) => {
    const set = probesOf(await loadSource(withRule(rule)));
    for (const entry of noteEntries) expect(has(set, TENANT_NOTE, entry), entry).toBeDefined();
    const labels = (role: string) =>
      set.probes
        .filter((p) => p.rule.kind === "invariant" && p.rule.statement.includes("label"))
        .flatMap((p) => p.steps.filter((s) => s.role === role))
        .flatMap((s) => {
          const label = (s.body as { label?: string } | undefined)?.label;
          return label === undefined ? [] : [[...fillRunText(label, "ab12cdp001")].length];
        });
    expect(labels("setup").length).toBeGreaterThan(0);
    expect(labels("setup").every(kept)).toBe(true);
    // The value that breaks the rule does break it.
    expect(labels("attack").length).toBeGreaterThan(0);
    expect(labels("attack").some(kept)).toBe(false);
  });

  it("sends a text of the run's own, one per row", () => {
    const text = runText(12, "row-label");
    expect(fillRunText(text, "ab12cdp001")).toMatch(/^[a-z0-9]{12}$/);
    expect(fillRunText(text, "ab12cdp001")).toBe(fillRunText(text, "ab12cdp001"));
    expect(fillRunText(text, "ab12cdp001")).not.toBe(fillRunText(text, "ab12cdp002"));
    expect(fillRunText(text, "r")).not.toBe(fillRunText(runText(12, "mine-label"), "r"));
    // Too short to tell a leak from chance.
    expect([isMarker(text), isMarker(runText(3, "row-label"))]).toEqual([true, false]);
  });
});

describe("a row whose text a rule holds to a pattern", () => {
  // The exit model's abstract base has no row of its own to probe.
  const ofRows = (unprobed: readonly { aggregate: string }[]) =>
    unprobed.filter((u) => u.aggregate !== "Party");
  const withRule = (rule: string) =>
    exitGateSource().replace(
      "aggregate Note is tenantOwned, optimisticallyConcurrent has crud {",
      `$& label: string  invariant ${rule}`,
    );
  const sent = (set: ProbeSet, role: string) =>
    set.probes
      .filter((p) => p.rule.kind === "invariant" && p.rule.statement.includes("label"))
      .flatMap((p) => p.steps.filter((s) => s.role === role))
      .flatMap((s) => (s.body as { label?: string } | undefined)?.label ?? [])
      .map((label) => fillRunText(label, "ab12cdp001"));

  it.each([
    ["^[^@]+@[^@]+\\.[^@]+$", ""],
    ["^[A-Z0-9][A-Z0-9-]{0,31}$", ""],
    ["^[A-Z]{3}$", ""],
    ["^[a-z0-9]+(-[a-z0-9]+)*$", " and label.length <= 12"],
    ["^(?:draft|sent)-\\d{4}$", ""],
  ])("is created, and its tenant probed: %s", async (pattern, also) => {
    const rule = `label.matches(${JSON.stringify(pattern)})${also}`;
    const set = probesOf(await loadSource(withRule(rule)));
    for (const entry of ["GET /api/notes/{id}", "GET /api/notes", "DELETE /api/notes/{id}"]) {
      expect(
        has(set, "tenancy: Note tenantOwned under `tenant: user.tenantId`", entry),
        entry,
      ).toBeDefined();
    }
    const kept = (v: string) => new RegExp(pattern).test(v) && (!also || v.length <= 12);
    expect(sent(set, "setup").length).toBeGreaterThan(0);
    expect(sent(set, "setup").every(kept)).toBe(true);
    expect(sent(set, "attack").length).toBeGreaterThan(0);
    expect(sent(set, "attack").some(kept)).toBe(false);
    expect(ofRows(set.unprobed)).toEqual([]);
  });

  it("sends a text of the run's own, one per row", () => {
    const text = runTextLike("^[A-Z]{2}-[0-9a-f]+$", 8, "row-code")!;
    const at = (run: string) => fillRunText(text, run);
    expect(at("r1p001")).toMatch(/^[A-Z]{2}-[0-9a-f]{8}$/);
    expect(at("r1p001")).toBe(at("r1p001"));
    expect(new Set(["r1p001", "r1p002", "r2p001"].map(at)).size).toBe(3);
    expect(fillRunText(resalted(text, "mine"), "r1p001")).not.toBe(at("r1p001"));
    // Every place of a text varies, not only its end.
    const many = Array.from({ length: 200 }, (_, i) => at(`r${i}`));
    for (const i of [0, 1, 3, 10]) expect(new Set(many.map((v) => v[i])).size).toBeGreaterThan(8);
    expect(isMarker(text)).toBe(true);
    expect(isMarker(runTextLike("^[0-9]{4}$", 8, "row-pin")!)).toBe(false);
  });

  it("finds no text for a pattern it does not read, and says what is left unchecked", async () => {
    for (const p of ["^(?=.*x).+$", "(a)\\1", "\\bx", "["])
      expect(runTextLike(p, 8, "s")).toBeUndefined();
    const set = probesOf(await loadSource(withRule('label.matches("^(?=.*x).+$")')));
    expect(ofRows(set.unprobed)).toEqual([
      { aggregate: "Note", what: "rules", reasons: [expect.stringContaining("Note's invariants")] },
    ]);
  });
});

describe("a create that asks something of its caller", async () => {
  const source = exitGateSource().replace(
    "aggregate Note is tenantOwned, optimisticallyConcurrent has crud {",
    `aggregate Letter is tenantOwned, optimisticallyConcurrent {
        sender: string
        size: int
        create(sender: string, size: int) {
          precondition sender == currentUser.id
          precondition size > 3
          sender := sender
          size := size
        }
      }
      $&`,
  );
  const set = probesOf(await loadSource(source));

  it("is sent what its preconditions ask", () => {
    const creates = set.probes.flatMap((p) =>
      p.steps.filter((s) => s.role === "setup" && s.path === "/api/letter"),
    );
    expect(creates.length).toBeGreaterThan(0);
    for (const s of creates) {
      const as = "principal" in s.as ? s.as.principal : "";
      const body = s.body as { sender: string; size: number };
      expect(body.sender).toBe(`{{sub:${as}}}`);
      expect(body.size).toBeGreaterThan(3);
    }
    // The read-back asks for what was sent.
    const back = set.probes.flatMap((p) => p.steps.filter((s) => s.role === "check"));
    expect(JSON.stringify(back)).not.toContain("row-sender-");
  });

  it("fits a claim the caller had no value for", async () => {
    const seeded = probesOf(await loadFixture("seed-gated"));
    const p = seeded.probes.find(
      (x) => x.entry === "GET /api/contacts/{id}" && x.steps.length > 1,
    )!;
    const email = (p.steps[0]!.body as { email: string }).email;
    expect(email).toContain("{{run}}");
    expect(p.principals.A!.claims.email).toBe(email);
  });
});

it("leaves out a gate a request may pass by unasked", async () => {
  const set = probesOf(await loadFixture("block-bindings"));
  const gated = (list: readonly { entry: string; rule: { statement: string } }[]) =>
    list.filter((x) => x.rule.statement.startsWith("requires")).map((x) => x.entry);
  // `loops` asks once per row found, `twice` in a tenant the request names.
  for (const entry of ["POST /api/loops", "POST /api/twice"]) {
    expect(gated(set.probes)).not.toContain(entry);
    expect(gated(set.notProbed)).toContain(entry);
  }
  // `hidden` asks ahead of its loop too.
  expect(gated(set.probes)).toContain("POST /api/hidden");
});

describe("a row its creator's stamp shows only to his own kind", async () => {
  const set = probesOf(
    await loadSource(
      withPlurals(`
system Rota {
  roles { admin crew }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  capability ownerStamped {
    stamped createdByRole: string
    filter this.createdByRole == currentUser.role
    stamp onCreate { createdByRole := currentUser.role }
  }
  subdomain Core {
    context Staff has handlers {
      aggregate Engineer has crud is ownerStamped, optimisticallyConcurrent {
        handle: string
        email: string mask unless currentUser.role == admin
      }
      aggregate Pay is optimisticallyConcurrent has crud {
        salary: money mask unless currentUser.role == admin
        bonus: money mask unless currentUser.role == admin
        invariant bonusWithinSalary: bonus <= salary
      }
    }
  }
  api StaffApi has routes(of: Core)
  storage primary { type: postgres }
  resource staffState { for: Staff, kind: state, use: primary }
  deployable d {
    platform: node
    contexts: [Staff]
    resources: [staffState]
    serves: StaffApi
    port: 4000
    auth: required
  }
}`),
    ),
  );
  const roleOf = (p: Probe, name: string) => p.principals[name]!.claims.role;

  it("is read, and attacked, by a caller of the role that made it", () => {
    const update = set.probes.find(
      (p) => p.entry === "POST /api/engineers/{id}/update" && p.rule.kind === "requires",
    )!;
    const attack = update.steps.find((s) => s.role === "attack")!;
    const maker = update.steps[0]!;
    expect(maker.method).toBe("POST");
    const as = (s: typeof attack) => ("principal" in s.as ? s.as.principal : "");
    expect(roleOf(update, as(attack))).toBe(roleOf(update, as(maker)));
    expect(roleOf(update, as(attack))).not.toBe("admin");
    const etag = set.probes.find(
      (p) => p.entry === "GET /api/engineers/{id}" && p.rule.kind === "concurrency",
    )!;
    for (const s of etag.steps) expect(roleOf(etag, as(s))).toBe(roleOf(etag, as(etag.steps[0]!)));
  });

  it("is not probed for a mask no other role can look behind", () => {
    const why = set.notProbed.filter((n) => n.entry.startsWith("GET /api/engineers"));
    expect(why.length).toBe(2);
    for (const n of why) expect(n.reason).toMatch(/reaches the row/);
  });

  it("looks for a masked amount in the longest page, by a value that tells", () => {
    const told = new Set<number>();
    for (const field of ["salary", "bonus"]) {
      const p = set.probes.find(
        (x) => x.entry === "GET /api/pays" && x.rule.statement.includes(`Pay.${field} mask`),
      )!;
      const body = p.steps[0]!.body as { salary: string; bonus: string };
      told.add(Number(body[field as "salary"]));
      expect(Number(body.bonus)).toBeLessThanOrEqual(Number(body.salary));
      const reads = p.steps.slice(1);
      expect(reads.map((s) => s.path)).toEqual(reads.map(() => "/api/pays?pageSize=500"));
    }
    // One each, or the field a caller may read would pass for the masked one beside it.
    expect(told.size).toBe(2);
    for (const n of told) expect(n).toBeGreaterThanOrEqual(918273645);
  });
});
