// The system as one tenancy sees it (docs/tenancy.md → "Several tenancies").
//
// A system declares any number of tenancies; every tenant fact below the model
// (a stance, an event's tenant, a read floor, a claim) is a fact about ONE of them.
// So the declared system (`DeclaredSystemIR`) carries no single tenancy, and a
// reader takes a VIEW: a complete system with at most one tenancy, holding that
// tenancy's contexts, apis, uis and deployables plus the shared ones, and none
// of another tenancy's.  A generated project is rendered from its deployable's
// view, so it equals the project of a model that declares that tenancy alone.
//
// Which tenancy a context belongs to:
//   - the one it joins (`has multitenancy(Lab)`);
//   - else the one its own subdomain declares (`tenancy using Lab`);
//   - else none: it is shared by every tenancy.
// A deployable serves the tenancy of the contexts it hosts, a frontend its
// target's, a gateway its parts'.  Two is refused
// (`loom.tenancy-deployable-several`); none means it hosts shared contexts only.
//
// An absent tenancy never means "nobody chose one": this module builds every
// view, and it throws where a reader asks for a choice it can't make.

import type {
  ApiIR,
  BoundedContextIR,
  DeclaredSystemIR,
  DeployableIR,
  EnrichedDeclaredSystemIR,
  EnrichedSystemIR,
  SubdomainIR,
  SystemIR,
  TenancyIR,
  TestE2EIR,
  UiIR,
} from "../types/loom-ir.js";
import { apiSubdomains } from "./api-scope.js";

type Scoped = Pick<DeclaredSystemIR, "tenancies"> & {
  readonly subdomains: readonly (Pick<SubdomainIR, "name"> & {
    readonly contexts: readonly Pick<BoundedContextIR, "name" | "joinsTenancy">[];
  })[];
};

/** The tenancy context `name` belongs to, or `undefined` for a shared context.
 *  With one tenancy every context is that tenancy's. */
export function tenancyOfContext(sys: Scoped, name: string): TenancyIR | undefined {
  if (sys.tenancies.length <= 1) return sys.tenancies[0];
  for (const sub of sys.subdomains) {
    const ctx = sub.contexts.find((c) => c.name === name);
    if (!ctx) continue;
    const joined = ctx.joinsTenancy?.registry;
    if (joined !== undefined) return sys.tenancies.find((t) => t.registryName === joined);
    return sys.tenancies.find((t) => t.subdomain === sub.name);
  }
  return undefined;
}

/** The tenancies of the contexts `names`, in source order, each once. */
function tenanciesOf(sys: Scoped, names: Iterable<string>): TenancyIR[] {
  const hit = new Set<TenancyIR>();
  for (const name of names) {
    const t = tenancyOfContext(sys, name);
    if (t) hit.add(t);
  }
  return sys.tenancies.filter((t) => hit.has(t));
}

/** The tenancies `d` serves: those of the contexts it hosts, its target hosts,
 *  or its gathered parts host.  A valid model has at most one. */
export function tenanciesServedBy(
  sys: Scoped & Pick<DeclaredSystemIR, "deployables">,
  d: DeployableIR,
): TenancyIR[] {
  const names = new Set<string>();
  const seen = new Set<string>();
  const collect = (x: DeployableIR | undefined): void => {
    if (!x || seen.has(x.name)) return;
    seen.add(x.name);
    for (const c of x.contextNames) names.add(c);
    const next = [x.targetName, ...(x.gathers ?? []).map((g) => g.deployable)];
    for (const n of next) if (n) collect(sys.deployables.find((o) => o.name === n));
  };
  collect(d);
  return tenanciesOf(sys, names);
}

/** The contexts an api reaches: its subdomain's when it covers one whole, and
 *  every route's. */
function contextsOfApi(sys: Scoped, api: Pick<ApiIR, "sourceModule" | "routes">): string[] {
  const covered = api.sourceModule
    ? sys.subdomains.filter((s) => apiSubdomains(api, sys.subdomains as never).includes(s.name))
    : [];
  return [
    ...new Set([
      ...covered.flatMap((s) => s.contexts.map((c) => c.name)),
      ...api.routes.map((r) => r.binding.context),
    ]),
  ];
}

/** The tenancies the contexts behind `api` belong to. */
export function tenanciesOfApi(
  sys: Scoped,
  api: Pick<ApiIR, "sourceModule" | "routes">,
): TenancyIR[] {
  return tenanciesOf(sys, contextsOfApi(sys, api));
}

/** The tenancies the apis `ui` names belong to. */
export function tenanciesOfUi(
  sys: Scoped & Pick<DeclaredSystemIR, "apis">,
  ui: Pick<UiIR, "apiParams">,
): TenancyIR[] {
  const names = new Set(ui.apiParams.map((p) => p.apiName));
  return tenanciesOf(
    sys,
    sys.apis.filter((a) => names.has(a.name)).flatMap((a) => contextsOfApi(sys, a)),
  );
}

/** Does `d` serve the ui `name`? */
export function mountsUi(d: Pick<DeployableIR, "uiName" | "hostedUiNames">, name: string): boolean {
  return d.uiName === name || d.hostedUiNames.includes(name);
}

/** The declared system cut down to `tenancy` (or, for `undefined`, to the
 *  shared contexts).  Only for a system that declares several. */
function viewOf(sys: DeclaredSystemIR, tenancy: TenancyIR | undefined): SystemIR {
  // A declaration of two tenancies is refused; until the diagnostic is read it
  // sits in the first one's view.
  const mine = (served: readonly TenancyIR[]): boolean =>
    served.length === 0 || served[0] === tenancy;
  const contexts = new Set(
    sys.subdomains
      .flatMap((s) => s.contexts.map((c) => c.name))
      .filter((n) => {
        const t = tenancyOfContext(sys, n);
        return t === undefined || t === tenancy;
      }),
  );
  const subdomains = sys.subdomains.flatMap((s) => {
    const kept = s.contexts.filter((c) => contexts.has(c.name));
    if (kept.length === s.contexts.length) return [s];
    return kept.length === 0 ? [] : [{ ...s, contexts: kept }];
  });
  const apis = sys.apis.filter((a) => mine(tenanciesOfApi(sys, a)));
  const apiNames = new Set(apis.map((a) => a.name));
  const deployables = sys.deployables.filter((d) => mine(tenanciesServedBy(sys, d)));
  const deployableNames = new Set(deployables.map((d) => d.name));
  const channels = new Set(
    subdomains.flatMap((s) => s.contexts.flatMap((c) => c.channels.map((ch) => ch.name))),
  );
  const { registry: _registry, ...principal } = sys.user ?? { fields: [] };
  // A claim that is an id of another tenancy's row is none of this one's: a token for
  // this tenancy need not carry it, and no body here may read it.
  const foreign = new Set(
    sys.subdomains
      .flatMap((s) => s.contexts)
      .filter((c) => !contexts.has(c.name))
      .flatMap((c) => c.aggregates.map((a) => a.name)),
  );
  const user = {
    ...principal,
    fields: principal.fields.filter((f) => {
      const t = f.type.kind === "optional" ? f.type.inner : f.type;
      return t.kind !== "id" || !foreign.has(t.targetName);
    }),
  };
  return {
    // `e2eTests` stay whole: one suite drives the system, and the test hooks a
    // backend serves (`advance`, `settle`) answer to all of it.  A reader that
    // judges a test takes `testView`.
    ...sys,
    tenancies: tenancy ? [tenancy] : [],
    tenancy,
    ...(sys.user ? { user: tenancy ? { ...user, registry: tenancy.registryName } : user } : {}),
    subdomains,
    apis,
    deployables,
    uis: sys.uis.filter((u) => {
      const mounts = sys.deployables.filter((d) => mountsUi(d, u.name));
      return (
        mine(tenanciesOfUi(sys, u)) &&
        (mounts.length === 0 || mounts.some((d) => deployableNames.has(d.name)))
      );
    }),
    dataSources: sys.dataSources.filter(
      (d) => contexts.has(d.contextName) && (d.apiName === undefined || apiNames.has(d.apiName)),
    ),
    channelSources: sys.channelSources.filter((c) => channels.has(c.channelName)),
    timerSources: sys.timerSources.filter((t) => contexts.has(t.context)),
    ...(sys.adapters ? { adapters: sys.adapters.filter((a) => contexts.has(a.context)) } : {}),
  };
}

/** `sys` as each of its tenancies sees it, in source order, then as its shared
 *  contexts see it when a system with several tenancies has any.  A system with
 *  at most one tenancy has one view: itself.
 *
 *  Phase ⑥ enriches each view and keeps it on the enriched system
 *  (`EnrichedDeclaredSystemIR.tenancyViews`), so a system-wide derivation (the
 *  value objects in reach, an error's status) never reads another tenancy. */
export function tenancyViews(sys: EnrichedDeclaredSystemIR): readonly EnrichedSystemIR[];
export function tenancyViews(sys: DeclaredSystemIR): readonly SystemIR[];
export function tenancyViews(
  sys: DeclaredSystemIR & Pick<EnrichedDeclaredSystemIR, "tenancyViews">,
): readonly SystemIR[] {
  if (sys.tenancyViews) return sys.tenancyViews;
  if (sys.tenancies.length <= 1) return [{ ...sys, tenancy: sys.tenancies[0] }];
  const shared = sys.subdomains.some((s) =>
    s.contexts.some((c) => tenancyOfContext(sys, c.name) === undefined),
  );
  return [...sys.tenancies, ...(shared ? [undefined] : [])].map((t) => viewOf(sys, t));
}

function pick(sys: DeclaredSystemIR, tenancy: TenancyIR | undefined, what: string): SystemIR {
  const view = tenancyViews(sys).find((v) => v.tenancy?.registryName === tenancy?.registryName);
  if (!view) throw new Error(`internal: no tenancy view of system '${sys.name}' holds ${what}`);
  return view;
}

/** `sys` as deployable `d` sees it: the view its project is rendered from. */
export function deployableView(sys: EnrichedDeclaredSystemIR, d: DeployableIR): EnrichedSystemIR;
export function deployableView(sys: DeclaredSystemIR, d: DeployableIR): SystemIR;
export function deployableView(sys: DeclaredSystemIR, d: DeployableIR): SystemIR {
  if (sys.tenancies.length <= 1) return tenancyViews(sys)[0]!;
  const served = tenanciesServedBy(sys, d);
  if (served.length > 1)
    throw new Error(
      `internal: deployable '${d.name}' serves ${served.length} tenancies (${served
        .map((t) => t.registryName)
        .join(", ")}); the validator refuses it (loom.tenancy-deployable-several)`,
    );
  return pick(sys, served[0], `deployable '${d.name}'`);
}

/** `sys` as `test e2e` block `t` sees it: as the deployable it runs against
 *  does. */
export function testView(sys: DeclaredSystemIR, t: Pick<TestE2EIR, "deployableName">): SystemIR {
  const target = sys.deployables.find((d) => d.name === t.deployableName);
  return target ? deployableView(sys, target) : tenancyViews(sys)[0]!;
}

/** `sys` as context `name` sees it. */
export function contextView(sys: EnrichedDeclaredSystemIR, name: string): EnrichedSystemIR;
export function contextView(sys: DeclaredSystemIR, name: string): SystemIR;
export function contextView(sys: DeclaredSystemIR, name: string): SystemIR {
  if (sys.tenancies.length <= 1) return tenancyViews(sys)[0]!;
  return pick(sys, tenancyOfContext(sys, name), `context '${name}'`);
}

/** `sys` for a reader that needs one tenancy and has nothing to choose it by.
 *  It throws on a system with several, so such a reader refuses to generate
 *  instead of reading one tenancy's facts for another's data. */
export function onlyTenancyView(sys: EnrichedDeclaredSystemIR, reader: string): EnrichedSystemIR;
export function onlyTenancyView(sys: DeclaredSystemIR, reader: string): SystemIR;
export function onlyTenancyView(sys: DeclaredSystemIR, reader: string): SystemIR {
  if (sys.tenancies.length > 1)
    throw new Error(
      `internal: ${reader} reads one tenancy, and system '${sys.name}' declares ${sys.tenancies.length}`,
    );
  return tenancyViews(sys)[0]!;
}

/** Make reading `tenancy` off the declared system throw.  The type refuses it
 *  already, but a plain-JavaScript caller of the compiled output would read
 *  `undefined`, which every tenant fact takes for "this system has no tenancy".
 *  The property isn't enumerable, so a view (`{ ...sys, tenancy }`) replaces it. */
export function refuseTenancyRead(sys: EnrichedDeclaredSystemIR): EnrichedDeclaredSystemIR {
  return Object.defineProperty(sys, "tenancy", {
    enumerable: false,
    configurable: true,
    get(): never {
      throw new Error(
        `system '${sys.name}' is the declared one and has no single tenancy; ` +
          "take a view of it (`deployableView`, src/ir/util/tenancy-view.ts)",
      );
    },
  });
}
