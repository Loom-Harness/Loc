// S15 spike: derive attack cases from entrySurface (+ rowScope targets) of one
// model.  FEAT=<corpus id> or SRC=<.ddd path>; OUT=<cases.json>.
// The cases are replayed over HTTP by run-attacks.mjs.
import { it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { entrySurface } from "../../src/ir/plan/entry-surface.js";
import { classifyTenantStance, tenancyPrincipalClaim } from "../../src/ir/util/tenant-stance.js";
import { buildLoomModel } from "../../test/_helpers/index.js";
import { corpusSourceFor } from "../../test/fixtures/corpus/harness.js";

it("attacks", async () => {
  const feat = process.env.FEAT ?? "src";
  const loom = await buildLoomModel(process.env.SRC ? readFileSync(process.env.SRC, "utf8") : corpusSourceFor(feat, "node"));
  const sys = loom.systems[0];
  const d = sys.deployables.find((x) => x.name === (process.env.DEP ?? "d"))!;
  const contexts = sys.subdomains.flatMap((s) => s.contexts).filter((c) => d.contextNames.includes(c.name));
  const aggs = new Map(contexts.flatMap((c) => c.aggregates.map((a) => [a.name, a] as const)));
  const surf = entrySurface({ deployable: d, contexts, sys });
  const claim = tenancyPrincipalClaim(sys);
  const userFields = (sys.user?.fields ?? []).map((f: any) => f.name);
  const principal = (t: string) => Object.fromEntries(userFields.map((f: string) => [f, f === claim ? t : f === "id" ? `u-${t}` : "admin"]));
  const stance = (n: string) => { const a = aggs.get(n); return a ? classifyTenantStance(a, sys) : "none"; };
  const http = surf.entries.filter((e) => e.trigger.via === "http");
  const creates = http.filter((e) => e.kind === "create").map((e) => {
    const a = aggs.get(e.owner.aggregate!)!;
    const fields = a.fields.filter((f: any) => !f.optional && !["id", "tenantId"].includes(f.name) && !f.default);
    return { agg: a.name, path: (e.trigger as any).path, stance: e.tenancy, fields: fields.map((f: any) => ({ name: f.name, type: f.type })) };
  });
  const cases: any[] = [];
  for (const e of http) {
    const t = e.trigger as any;
    const base = { kind: e.kind, method: t.method.toUpperCase(), path: t.path, stance: e.tenancy, gates: e.gates.length };
    if (e.principal === "caller") {
      cases.push({ ...base, promise: "P-4", attack: "no-principal", expect: [401] });
      cases.push({ ...base, promise: "P-4", attack: "malformed-credential", expect: [400, 401] });
    }
    const wi = e.rowScopes.find((r: any) => r.kind === "workflowInstance");
    if (wi && e.kind !== "workflowStart") {
      cases.push({ ...base, promise: "P-1", attack: e.kind === "workflowInstances" ? "cross-tenant-instance-list" : "cross-tenant-instance-by-key", wf: e.owner.workflow, expect: "B cannot see A's instance" });
      continue;
    }
    if (e.kind === "fileDownload") {
      const up = http.find((x) => x.kind === "fileUpload");
      cases.push({ ...base, promise: "P-1", attack: "cross-tenant-file-download", upload: up && (up.trigger as any).path, expect: [404], rowsNamed: e.rowScopes });
      continue;
    }
    const target = e.rowScopes.find((r: any) => r.kind === "aggregate" && r.via === "route");
    if (!target) {
      if (e.kind === "workflowStart" || e.kind === "explicitRoute") {
        const wf = contexts.flatMap((c: any) => c.workflows ?? []).find((w: any) => w.name === e.owner.workflow);
        const params = wf?.create?.params ?? wf?.creates?.[0]?.params;
        const idp = params?.filter((p: any) => p.type.kind === "id" && stance(p.type.targetName) === "tenantOwned");
        if (idp?.length) cases.push({ ...base, promise: "P-1", attack: "foreign-ref-in-body", params: params.map((p: any) => ({ name: p.name, type: p.type })), foreign: idp.map((p: any) => p.name), expect: "same-as-absent" });
        else cases.push({ ...base, promise: "P-1", attack: "UNDERIVED", why: "body/param scope not derivable from facts" });
      }
      continue;
    }
    const agg = (target as any).aggregate;
    const st = e.tenancy;
    const scoped = st === "tenantOwned";
    if (t.path.includes("{id}")) {
      if (scoped) cases.push({ ...base, agg, promise: "P-1", attack: "cross-tenant-by-id", expect: [404] });
      cases.push({ ...base, agg, promise: "P-9", attack: "absent-id", expect: "same-as-cross-tenant" });
      if (scoped && t.method !== "get") cases.push({ ...base, agg, promise: "P-9", attack: "refused-write-changes-nothing", expect: "row-unchanged" });
      if (st === "crossTenant") cases.push({ ...base, agg, promise: "P-1", attack: "crossTenant-visible", expect: "not-404" });
    } else if (e.kind === "find") {
      if (scoped) cases.push({ ...base, agg, promise: "P-1", attack: "cross-tenant-list-metamorphic", expect: "B-list excludes A-row" });
    } else if (e.kind === "create") {
      const c = creates.find((x) => x.agg === agg)!;
      const foreign = c.fields.filter((f: any) => f.type.kind === "id" && stance(f.type.targetName) === "tenantOwned");
      if (foreign.length) cases.push({ ...base, agg, promise: "P-1", attack: "foreign-ref-in-create", foreign: foreign.map((f: any) => f.name), expect: "same-as-absent" });
    } else if (st === "registry" || scoped) {
      cases.push({ ...base, agg, promise: "P-1", attack: "UNDERIVED", why: `path params ${t.path}` });
    }
    if (e.kind === "operation" && scoped) {
      const a = aggs.get(agg)!; const opName = t.path.split("/").pop();
      const op = a.operations.find((o: any) => o.name === opName);
      const foreign = op?.params.filter((p: any) => p.type.kind === "id" && stance(p.type.targetName) === "tenantOwned");
      if (foreign?.length) cases.push({ ...base, agg, promise: "P-1", attack: "foreign-ref-in-operation", params: op!.params.map((p: any) => ({ name: p.name, type: p.type })), foreign: foreign.map((p: any) => p.name), expect: "same-as-absent" });
    }
  }
  const opParams: Record<string, any> = {};
  for (const a of aggs.values()) for (const o of a.operations) opParams[`${a.name}.${o.name}`] = o.params.map((p: any) => ({ name: p.name, type: p.type }));
  writeFileSync(process.env.OUT!, JSON.stringify({ feat, claim, principalA: principal("acme"), principalB: principal("globex"), creates, opParams, aggStance: Object.fromEntries([...aggs.values()].map((a) => [a.name, classifyTenantStance(a, sys)])), cases }, null, 1));
});
