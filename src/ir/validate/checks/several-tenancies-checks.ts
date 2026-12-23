// ---------------------------------------------------------------------------
// Several tenancies in one system: what may not cross from one to another
// (docs/tenancy.md → "Several tenancies").
//
// Each tenancy is generated from its own view of the system
// (`src/ir/util/tenancy-view.ts`): its contexts and the shared ones, and none of
// another tenancy's.  These rules make every view a complete system:
//
//   loom.tenancy-crossing             — a context names a declaration of another
//                                       tenancy, or a shared one names a
//                                       tenancy's;
//   loom.tenancy-deployable-several   — one deployable, gateway, ui or api over
//                                       two tenancies;
//   loom.tenancy-owned-unjoined       — tenant data in a context of no tenancy;
//   loom.tenancy-shared-tenant-context   — a shared context reads the operating tenant;
//   loom.tenancy-join-missing         — `has multitenancy` names no tenancy;
//   loom.tenancy-binding-elsewhere    — a registry, membership or partnership
//                                       outside its tenancy;
//   loom.tenancy-source-no-tenancy    — `tenant:` on a deployable of shared
//                                       contexts only;
//   loom.tenancy-claim-shared         — one claim read as ids of two registries;
//   loom.tenancy-e2e-several-unsupported — a `test e2e` block.
//
// They run on the declared system, and only when it declares several tenancies.
// The checks after them wait until none of these errors is left.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { descriptorFor } from "../../../platform/metadata.js";
import type { BoundedContextIR, DeclaredSystemIR, TenancyIR } from "../../types/loom-ir.js";
import { contextReadsTenantContext } from "../../util/current-tenant.js";
import {
  mountsUi,
  tenanciesOfApi,
  tenanciesOfUi,
  tenanciesServedBy,
  tenancyOfContext,
} from "../../util/tenancy-view.js";
import { classifyTenantStance, eventOrg } from "../../util/tenant-stance.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { validateFrozenSystem } from "./frozen-target-checks.js";

/** Check `sys`, and say whether its tenancies are separate, so that each view
 *  of it is a system the tenancy checks can read. */
export function validateSeveralTenancies(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): boolean {
  if (sys.tenancies.length < 2) return true;
  const before = diags.length;
  checkJoins(sys, diags);
  checkBindings(sys, diags);
  checkSharedContexts(sys, diags);
  checkCrossings(sys, diags);
  checkApiCalls(sys, diags);
  checkServedTenancies(sys, diags);
  checkSources(sys, diags);
  validateFrozenSystem(sys, diags);
  for (const t of sys.e2eTests)
    diags.push({
      severity: "error",
      code: "loom.tenancy-e2e-several-unsupported",
      message: diagMessage("loom.tenancy-e2e-several-unsupported", { test: t.name }),
      source: `${sys.name}/${t.name}`,
    });
  return !diags.slice(before).some((d) => d.severity === "error");
}

const contextsOf = (sys: DeclaredSystemIR): BoundedContextIR[] =>
  sys.subdomains.flatMap((s) => s.contexts);

const quoted = (tenancies: readonly TenancyIR[]): string =>
  tenancies.map((t) => `'${t.registryName}'`).join(", ");

/** `has multitenancy` names its registry. */
function checkJoins(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  for (const ctx of contextsOf(sys)) {
    if (!ctx.joinsTenancy || ctx.joinsTenancy.registry !== undefined) continue;
    diags.push({
      severity: "error",
      code: "loom.tenancy-join-missing",
      message: diagMessage("loom.tenancy-join-missing", {
        context: ctx.name,
        registries: quoted(sys.tenancies),
        first: (tenancyOfContext(sys, ctx.name) ?? sys.tenancies[0]!).registryName,
      }),
      source: ctx.name,
      origin: ctx.origin,
    });
  }
}

/** The registry and the aggregates its block binds live in the tenancy. */
function checkBindings(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  for (const t of sys.tenancies) {
    const bound = [
      ["registry", t.registryName],
      ["membership", t.bindings?.membership],
      ["partnership", t.bindings?.partnership],
    ] as const;
    for (const [kind, name] of bound) {
      const ctx = contextsOf(sys).find((c) => c.aggregates.some((a) => a.name === name));
      if (name === undefined || !ctx || tenancyOfContext(sys, ctx.name) === t) continue;
      diags.push({
        severity: "error",
        code: "loom.tenancy-binding-elsewhere",
        message: diagMessage("loom.tenancy-binding-elsewhere", {
          kind,
          name,
          registry: t.registryName,
          context: ctx.name,
        }),
        source: `${ctx.name}/${name}`,
        origin: ctx.aggregates.find((a) => a.name === name)?.origin,
      });
    }
  }
}

/** A context of no tenancy holds no tenant data and reads no operating tenant. */
function checkSharedContexts(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const registries = quoted(sys.tenancies);
  // Whether a declaration is tenant data is the same answer under each tenancy.
  const joined = { tenancy: sys.tenancies[0] };
  for (const ctx of contextsOf(sys)) {
    if (tenancyOfContext(sys, ctx.name)) continue;
    const owned = [
      ...ctx.aggregates.map((a) => ({
        kind: "aggregate",
        decl: a,
        holdsTenantData: classifyTenantStance(a, joined) === "tenantOwned",
      })),
      ...ctx.events.map((e) => ({
        kind: "event",
        decl: e,
        holdsTenantData: eventOrg(joined, e) === "org",
      })),
    ].filter(({ holdsTenantData }) => holdsTenantData);
    for (const { kind, decl } of owned)
      diags.push({
        severity: "error",
        code: "loom.tenancy-owned-unjoined",
        message: diagMessage("loom.tenancy-owned-unjoined", {
          kind,
          name: decl.name,
          context: ctx.name,
          registries,
          first: sys.tenancies[0]!.registryName,
        }),
        source: `${ctx.name}/${decl.name}`,
        origin: decl.origin,
      });
    if (owned.length > 0 || !(contextReadsTenantContext(ctx) || entersOrg(ctx))) continue;
    diags.push({
      severity: "error",
      code: "loom.tenancy-shared-tenant-context",
      message: diagMessage("loom.tenancy-shared-tenant-context", { context: ctx.name, registries }),
      source: ctx.name,
      origin: ctx.origin,
    });
  }
}

/** Does `ctx` hold a `with currentTenant = …` block? */
function entersOrg(ctx: BoundedContextIR): boolean {
  let found = false;
  eachIrObject(ctx, (o) => {
    if (o.kind === "with-tenant") found = true;
  });
  return found;
}

// ---------------------------------------------------------------------------
// Crossings.  The IR refers to a declaration by its name and by nothing else,
// so a reference from one context to another is a string in the first equal to a
// name the second declares.  Reading every string therefore reaches every kind
// of reference, including one added to the IR later.
// ---------------------------------------------------------------------------

/** Keys whose content is not a reference this context makes: the lookup pools
 *  of every sibling's types, source spans, and texts shown to people. */
const NOT_REFERENCES: ReadonlySet<string> = new Set([
  "siblingValueObjects",
  "siblingEnums",
  "origin",
  "sql",
  "message",
  "label",
  "display",
]);

/** Visit every object of an IR subtree, skipping {@link NOT_REFERENCES}. */
function eachIrObject(node: unknown, visit: (o: Record<string, unknown>) => void): void {
  if (Array.isArray(node)) {
    for (const x of node) eachIrObject(x, visit);
    return;
  }
  if (node === null || typeof node !== "object") return;
  const o = node as Record<string, unknown>;
  visit(o);
  for (const [key, value] of Object.entries(o))
    if (!NOT_REFERENCES.has(key) && typeof value === "object") eachIrObject(value, visit);
}

/** Every string an IR subtree could name a declaration by. */
function namesIn(node: unknown): Set<string> {
  const out = new Set<string>();
  eachIrObject(node, (o) => {
    // A literal's value is data, not a name.
    if (o.kind === "literal") return;
    for (const [key, value] of Object.entries(o)) {
      if (NOT_REFERENCES.has(key)) continue;
      if (typeof value === "string") out.add(value);
      else if (Array.isArray(value)) for (const v of value) if (typeof v === "string") out.add(v);
    }
  });
  return out;
}

/** The names a context declares that another context could refer to.  Only
 *  capitalised names: a lower-case workflow or criterion name is reached with
 *  its context's name beside it, and alone it reads like any field. */
function declaredNames(ctx: BoundedContextIR): string[] {
  return [
    ctx.name,
    ...[
      ...ctx.aggregates,
      ...ctx.aggregates.flatMap((a) => a.parts),
      ...ctx.events,
      ...ctx.valueObjects,
      ...ctx.enums,
      ...ctx.payloads,
      ...ctx.repositories,
      ...ctx.workflows,
      ...ctx.commandHandlers,
      ...ctx.queryHandlers,
      ...ctx.criteria,
      ...ctx.domainServices,
      ...ctx.ports,
      ...ctx.channels,
      ...ctx.projections,
      ...ctx.retrievals,
    ]
      .map((d) => d.name)
      .filter((n) => /^[A-Z]/.test(n)),
  ];
}

/** The tenancy-owned declarations `own` does not declare itself, each with its
 *  context, for the contexts of a tenancy other than `tenancy`. */
function foreignNames(
  sys: DeclaredSystemIR,
  tenancy: TenancyIR | undefined,
): Map<string, { context: string; tenancy: TenancyIR }> {
  const reachable = new Set<string>();
  const out = new Map<string, { context: string; tenancy: TenancyIR }>();
  for (const ctx of contextsOf(sys)) {
    const t = tenancyOfContext(sys, ctx.name);
    if (t === undefined || t === tenancy) {
      for (const n of declaredNames(ctx)) reachable.add(n);
      for (const v of ctx.enums.flatMap((e) => e.values)) reachable.add(String(v));
    } else {
      for (const n of declaredNames(ctx))
        if (!out.has(n)) out.set(n, { context: ctx.name, tenancy: t });
    }
  }
  for (const n of reachable) out.delete(n);
  return out;
}

function checkCrossings(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  for (const ctx of contextsOf(sys)) {
    const own = tenancyOfContext(sys, ctx.name);
    const foreign = foreignNames(sys, own);
    const names = namesIn(ctx);
    for (const [name, at] of foreign) {
      // A declaration's own name already names its context.
      if (!names.has(name) || name === at.context) continue;
      diags.push({
        severity: "error",
        code: "loom.tenancy-crossing",
        message: own
          ? diagMessage("loom.tenancy-crossing", {
              where: `context '${ctx.name}'`,
              tenancy: own.registryName,
              name,
              target: at.context,
              other: at.tenancy.registryName,
            })
          : diagMessage("loom.tenancy-crossing#shared", {
              where: `context '${ctx.name}'`,
              name,
              target: at.context,
              other: at.tenancy.registryName,
            }),
        source: ctx.name,
        origin: ctx.origin,
      });
    }
  }
}

/** A typed call to an in-system api stays inside the tenancy, or goes to a
 *  shared one. */
function checkApiCalls(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  for (const r of sys.dataSources) {
    const api = sys.apis.find((a) => a.name === r.apiName);
    if (!api) continue;
    const own = tenancyOfContext(sys, r.contextName);
    const other = tenanciesOfApi(sys, api).find((t) => t !== own);
    if (!other) continue;
    diags.push({
      severity: "error",
      code: "loom.tenancy-crossing",
      message: diagMessage("loom.tenancy-crossing#api-call", {
        resource: r.name,
        context: r.contextName,
        tenancy: own ? `tenancy '${own.registryName}'` : "shared",
        api: api.name,
        other: other.registryName,
      }),
      source: `${sys.name}/${r.name}`,
      origin: r.origin,
    });
  }
}

/** One tenancy per backend, gateway, ui and api. */
function checkServedTenancies(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const refuse = (name: string, message: string): void => {
    diags.push({
      severity: "error",
      code: "loom.tenancy-deployable-several",
      message,
      source: `${sys.name}/${name}`,
    });
  };
  for (const d of sys.deployables) {
    // A frontend serves its target's tenancy, so the target is the one to split.
    if (descriptorFor(d.platform).isFrontend && !d.gathers) continue;
    const served = tenanciesServedBy(sys, d);
    if (served.length < 2) continue;
    const tenancies = quoted(served);
    if (d.gathers)
      refuse(
        d.name,
        diagMessage("loom.tenancy-deployable-several#gateway", { deployable: d.name, tenancies }),
      );
    else
      refuse(
        d.name,
        diagMessage("loom.tenancy-deployable-several", { deployable: d.name, tenancies }),
      );
  }
  for (const api of sys.apis) {
    const served = tenanciesOfApi(sys, api);
    if (served.length < 2) continue;
    refuse(
      api.name,
      diagMessage("loom.tenancy-deployable-several#api", {
        api: api.name,
        tenancies: quoted(served),
      }),
    );
  }
  const everyName = foreignNames(sys, undefined);
  for (const ui of sys.uis) {
    const names = namesIn(ui);
    const read = new Set([
      ...[...everyName].filter(([n]) => names.has(n)).map(([, at]) => at.tenancy),
      ...tenanciesOfUi(sys, ui),
      ...sys.deployables
        .filter((d) => mountsUi(d, ui.name))
        .flatMap((d) => tenanciesServedBy(sys, d).slice(0, 1)),
    ]);
    if (read.size < 2) continue;
    const tenancies = quoted(sys.tenancies.filter((t) => read.has(t)));
    refuse(ui.name, diagMessage("loom.tenancy-deployable-several#ui", { ui: ui.name, tenancies }));
  }
}

/** A deployable of shared contexts names no tenant, and two tenancies read from
 *  one claim are worth a warning. */
function checkSources(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const byClaim = new Map<string, { deployable: string; tenancy: TenancyIR }>();
  for (const d of sys.deployables) {
    if (!d.tenant || descriptorFor(d.platform).isFrontend) continue;
    const [tenancy] = tenanciesServedBy(sys, d);
    const source = `${sys.name}/${d.name}`;
    if (!tenancy) {
      diags.push({
        severity: "error",
        code: "loom.tenancy-source-no-tenancy",
        message: diagMessage("loom.tenancy-source-no-tenancy#shared", { deployable: d.name }),
        source,
        origin: d.origin,
      });
      continue;
    }
    if (d.tenant.kind !== "claim") continue;
    const first = byClaim.get(d.tenant.claim);
    if (!first) byClaim.set(d.tenant.claim, { deployable: d.name, tenancy });
    else if (first.tenancy !== tenancy)
      diags.push({
        severity: "warning",
        code: "loom.tenancy-claim-shared",
        message: diagMessage("loom.tenancy-claim-shared", {
          claim: d.tenant.claim,
          deployable: d.name,
          tenancy: tenancy.registryName,
          first: first.deployable,
          firstTenancy: first.tenancy.registryName,
        }),
        source,
        origin: d.origin,
      });
  }
}
