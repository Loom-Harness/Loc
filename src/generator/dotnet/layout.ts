// ---------------------------------------------------------------------------
// The .NET backend's one layout module: which project of the generated
// solution every file lands in, its path and its namespace, and the project
// graph (`src/ir/plan/code-layout.ts` decides the contexts, the api units and
// the published parts; this module spells them as .NET projects).
//
//   <Root>.slnx  Directory.Build.props  Dockerfile  .dockerignore  certs/
//   Kernel/Kernel.csproj               <Root>.Kernel     domain base types, root-level
//                                                        value objects / enums / records,
//                                                        id types of contexts hosted elsewhere
//   Platform/Platform.csproj           <Root>.Platform.* technical runtime (http, middleware,
//                                                        observability, serialization, auth,
//                                                        persistence plumbing, resources)
//   <Ctx>/Contracts/<Ctx>.Contracts.csproj
//                                      <Root>.<Ctx>.Contracts   the published part: ids and the
//                                                        declarations marked `published`
//   <Group>/<Group>.Contracts.csproj   the published parts of contexts that name each
//                                      other (`publishedGroups`); namespaces stay per context
//   <Ctx>/<Ctx>.csproj                 <Root>.<Ctx>.Domain / .Application.* / .Infrastructure.*
//   <Api>/<Api>.csproj                 <Root>.<Api>.Controllers  every route of one served api
//   Host/Host.csproj                   Program.cs, composition (AssemblyName <Root>), the
//                                      cross-context runtime (dispatch, outbox, channels, seeds)
//   Tests/<Root>.Tests/                the xUnit project
//
// The emitters write each file under its ROLE path (`Domain/Ids/OrderId.cs`,
// `Application/Orders/Commands/…`) in its role namespace (`<Root>.Domain.Ids`,
// …) — names of WHAT the file is.  `relocate` places every file by its role
// and the context whose emission wrote it, and spells each role namespace a
// unit names (its `namespace`, its `using` lines, its qualified references)
// as the namespaces it now lives in, as far as the unit's project can see.
// ---------------------------------------------------------------------------

import {
  type CodeLayout,
  codeLayout,
  type Home,
  namedTypes,
  type Placement,
  type PublishedGroup,
} from "../../ir/plan/code-layout.js";
import type { DeployableIR, EnrichedBoundedContextIR, SystemIR } from "../../ir/types/loom-ir.js";
import { emissionSink } from "../../util/emission-sink.js";
import { plural, upperFirst } from "../../util/naming.js";

// ---------------------------------------------------------------- role paths
/** The role folders the emitters write under (relative to the project root). */
export const ROLE = {
  domain: "Domain",
  ids: "Domain/Ids",
  enums: "Domain/Enums",
  valueObjects: "Domain/ValueObjects",
  events: "Domain/Events",
  common: "Domain/Common",
  criteria: "Domain/Criteria",
  services: "Domain/Services",
  application: "Application",
  applicationCommon: "Application/Common",
  workflows: "Application/Workflows",
  handlers: "Application/Handlers",
  projections: "Application/Projections",
  entryResults: "Application/EntryResults",
  infrastructure: "Infrastructure",
  persistence: "Infrastructure/Persistence",
  configurations: "Infrastructure/Persistence/Configurations",
  joinTables: "Infrastructure/Persistence/JoinTables",
  documents: "Infrastructure/Persistence/Documents",
  eventRecords: "Infrastructure/Persistence/Events",
  workflowState: "Infrastructure/Persistence/Workflows",
  projectionRows: "Infrastructure/Persistence/Projections",
  repositories: "Infrastructure/Repositories",
  dispatch: "Infrastructure/Events",
  channels: "Infrastructure/Channels",
  realtime: "Infrastructure/Realtime",
  caching: "Infrastructure/Caching",
  scheduling: "Infrastructure/Scheduling",
  http: "Api",
  middleware: "Middleware",
  observability: "Observability",
  serialization: "Serialization",
  auth: "Auth",
  resources: "Resources",
  migrations: "Migrations",
} as const;

/** A role path's namespace below the root (`Domain/Ids` → `Domain.Ids`). */
const roleNs = (rolePath: string): string => rolePath.replace(/\//g, ".");

// ---------------------------------------------------------------- projects
export type ProjectKind =
  | "kernel"
  | "platform"
  | "contracts"
  | "context"
  | "api"
  | "host"
  | "tests";

export interface DotnetProject {
  /** Unique key: `Kernel`, `Platform`, `Host`, `<Ctx>`, `<Group>.Contracts`, `<Api>`. */
  readonly key: string;
  readonly kind: ProjectKind;
  /** The project file, relative to the solution root. */
  readonly csproj: string;
  /** Its folder (where its files sit). */
  readonly dir: string;
  readonly assemblyName: string;
  /** Keys of the projects it references directly. */
  readonly refs: readonly string[];
  /** The contexts whose code (contracts or context) it holds. */
  readonly contexts: readonly string[];
}

export interface Placed {
  readonly path: string;
  /** The project key the file belongs to (`undefined` for root files). */
  readonly project?: string;
  /** The namespace the unit declares; `undefined` keeps the unit's own. */
  readonly ns?: string;
}

/** The emission scope that wrote a file: a hosted context, or a served api. */
export interface Owner {
  readonly context?: string;
  readonly api?: string;
}

const IMPLICIT_API = "Api";

/** The runtime `DbContext` of a hosted context (`OrdersDbContext`). */
export const runtimeDbContext = (context: string): string => `${context}DbContext`;
/** The runtime `DbContext` over the deployable-wide tables. */
export const PLATFORM_DB_CONTEXT = "PlatformDbContext";
/** The name the emitters give "the runtime context of the unit being written":
 *  `relocate` spells it as the unit's context's, or the platform's. */
const UNIT_DB_CONTEXT = /\bAppDbContext\b/g;

/** The host project: the entry point every build, publish and test names. */
export const HOST_CSPROJ = "Host/Host.csproj";

export interface DotnetLayoutInput {
  readonly root: string;
  readonly contexts: readonly EnrichedBoundedContextIR[];
  readonly deployable: DeployableIR;
  readonly sys: SystemIR;
}

export class DotnetLayout {
  readonly plan: CodeLayout;
  readonly root: string;
  readonly projects = new Map<string, DotnetProject>();
  private readonly contextOfAggregatePlural = new Map<string, string>();
  private readonly contextOfAggregate = new Map<string, string>();
  private readonly contextOfCriterion = new Map<string, string>();
  /** The types the principal (`user { … }`) names: they sit in the kernel
   *  with it, below every context that reads `currentUser`. */
  private readonly principalTypes = new Set<string>();
  private readonly groupOf = new Map<string, PublishedGroup>();
  private readonly apiOfContext = new Map<string, string>();
  /** The project each placed namespace lives in (`relocate` fills it). */
  readonly projectOfNs = new Map<string, string>();

  /** Whether code in namespace `from` can reference namespace `to`. */
  reaches(from: string, to: string): boolean {
    const a = this.projectOfNs.get(from);
    const b = this.projectOfNs.get(to);
    return a === undefined || b === undefined || a === "Tests" || this.visible(a).has(b);
  }

  constructor(input: DotnetLayoutInput) {
    this.root = input.root;
    this.plan = codeLayout({
      deployable: input.deployable,
      contexts: input.contexts,
      subdomains: input.sys.subdomains,
      apis: input.sys.apis,
    });
    for (const c of input.contexts) {
      for (const a of c.aggregates) {
        this.contextOfAggregatePlural.set(plural(upperFirst(a.name)), c.name);
        this.contextOfAggregate.set(a.name, c.name);
        for (const p of a.parts) this.contextOfAggregate.set(p.name, c.name);
      }
      for (const k of c.criteria ?? [])
        this.contextOfCriterion.set(`${upperFirst(k.name)}Criterion`, c.name);
    }
    for (const f of input.sys.user?.fields ?? [])
      for (const n of namedTypes(f.type)) this.principalTypes.add(n);
    if (input.sys.user?.registry) this.principalTypes.add(input.sys.user.registry);
    for (const g of this.plan.publishedGroups) for (const c of g.contexts) this.groupOf.set(c, g);
    for (const c of this.plan.contexts)
      this.apiOfContext.set(c.name, this.plan.derivedRoutesApi(c.name) ?? IMPLICIT_API);
    this.buildProjects();
  }

  // ------------------------------------------------------------ project graph
  /** The project holding `context`'s published part. */
  contractsKey(context: string): string {
    return `${this.groupOf.get(context)?.name ?? context}.Contracts`;
  }

  private buildProjects(): void {
    const R = this.root;
    const add = (p: DotnetProject): void => {
      this.projects.set(p.key, p);
    };
    add({
      key: "Kernel",
      kind: "kernel",
      dir: "Kernel",
      csproj: "Kernel/Kernel.csproj",
      assemblyName: `${R}.Kernel`,
      refs: [],
      contexts: [],
    });
    add({
      key: "Platform",
      kind: "platform",
      dir: "Platform",
      csproj: "Platform/Platform.csproj",
      assemblyName: `${R}.Platform`,
      refs: ["Kernel"],
      contexts: [],
    });
    // Published groups: a lone context's contracts sit inside its folder; a
    // group of several in a folder of its own, named after the group.
    const reach = (c: string): readonly string[] => this.plan.publishedReach(c);
    for (const g of this.plan.publishedGroups) {
      const lone = g.contexts.length === 1;
      const dir = lone ? `${g.name}/Contracts` : g.name;
      const refs = new Set<string>(["Kernel"]);
      for (const c of g.contexts)
        for (const r of reach(c)) if (!g.contexts.includes(r)) refs.add(this.contractsKey(r));
      add({
        key: `${g.name}.Contracts`,
        kind: "contracts",
        dir,
        csproj: `${dir}/${g.name}.Contracts.csproj`,
        assemblyName: `${R}.${g.name}.Contracts`,
        refs: [...refs],
        contexts: g.contexts,
      });
    }
    const allContracts = this.plan.publishedGroups.map((g) => `${g.name}.Contracts`);
    for (const c of this.plan.contexts) {
      add({
        key: c.name,
        kind: "context",
        dir: c.name,
        csproj: `${c.name}/${c.name}.csproj`,
        assemblyName: `${R}.${c.name}`,
        // Every published part: a contracts project references no context
        // project, so this can close no cycle.
        refs: ["Kernel", "Platform", ...allContracts],
        contexts: [c.name],
      });
    }
    const apis = new Set<string>(this.plan.apis.map((a) => a.name));
    for (const a of this.apiOfContext.values()) apis.add(a);
    for (const api of apis) {
      const exposed = new Set<string>(this.plan.apis.find((a) => a.name === api)?.exposes ?? []);
      for (const [c, a] of this.apiOfContext) if (a === api) exposed.add(c);
      add({
        key: api,
        kind: "api",
        dir: api,
        csproj: `${api}/${api}.csproj`,
        assemblyName: `${R}.${api}`,
        refs: [
          "Kernel",
          "Platform",
          ...this.plan.contexts.map((c) => c.name).filter((c) => exposed.has(c)),
        ],
        contexts: [...exposed],
      });
    }
    add({
      key: "Host",
      kind: "host",
      dir: "Host",
      csproj: HOST_CSPROJ,
      assemblyName: R,
      refs: [...this.projects.keys()],
      contexts: [],
    });
  }

  /** The projects `key` sees: itself and every project it references,
   *  transitively. */
  visible(key: string): ReadonlySet<string> {
    const seen = new Set<string>();
    const walk = (k: string): void => {
      if (seen.has(k)) return;
      seen.add(k);
      for (const r of this.projects.get(k)?.refs ?? []) walk(r);
    };
    if (key === "Tests") walk("Host");
    else walk(key);
    return seen;
  }

  // ---------------------------------------------------------------- placement
  private contextOfPlural(plural: string, owner: Owner, path: string): string {
    const c = owner.context ?? this.contextOfAggregatePlural.get(plural);
    if (c === undefined) throw new Error(`dotnet layout: no hosted context owns '${path}'`);
    return c;
  }

  private ownedContext(owner: Owner, path: string): string {
    if (owner.context === undefined)
      throw new Error(`dotnet layout: '${path}' was written outside any context's emission`);
    return owner.context;
  }

  /** Where a published-or-not declaration of `home` lands: the kernel, the
   *  context's published part, or its domain folder `sub`. */
  private declPlace(home: Home | undefined, published: boolean, sub: string, file: string): Placed {
    if (home === undefined || home.unit === "kernel") return this.kernel(file);
    return published
      ? this.contracts(home.context, file)
      : this.inContext(home.context, `Domain/${sub}`, file);
  }

  private kernel(file: string): Placed {
    return { path: `Kernel/${file}`, project: "Kernel", ns: `${this.root}.Kernel` };
  }
  private platform(sub: string, file: string): Placed {
    return {
      path: `Platform/${sub}/${file}`,
      project: "Platform",
      ns: `${this.root}.Platform.${roleNs(sub)}`,
    };
  }
  private host(sub: string, file: string): Placed {
    return {
      path: `Host/${sub}/${file}`,
      project: "Host",
      ns: `${this.root}.Host.${roleNs(sub)}`,
    };
  }
  private contracts(context: string, file: string): Placed {
    const key = this.contractsKey(context);
    const p = this.projects.get(key)!;
    const dir = p.contexts.length === 1 ? p.dir : `${p.dir}/${context}`;
    return { path: `${dir}/${file}`, project: key, ns: `${this.root}.${context}.Contracts` };
  }
  private inContext(context: string, sub: string, file: string): Placed {
    return {
      path: `${context}/${sub}/${file}`,
      project: context,
      ns: `${this.root}.${context}.${roleNs(sub)}`,
    };
  }
  private inApi(api: string, file: string): Placed {
    return {
      path: `${api}/Controllers/${file}`,
      project: api,
      ns: `${this.root}.${api}.Controllers`,
    };
  }

  /** Units no context owns that name hosted contexts' types: they sit in
   *  `Host`, which references every project. */
  private static readonly HOST_SHARED: ReadonlySet<string> = new Set([
    `${ROLE.persistence}/Seed.cs`,
    `${ROLE.persistence}/AuditableInterceptor.cs`,
    // Closed adapters over every context's workflow / projection rows.
    `${ROLE.persistence}/DapperPersistencePorts.cs`,
    `${ROLE.dispatch}/OutboxDomainEventDispatcher.cs`,
    `${ROLE.dispatch}/OutboxRelayService.cs`,
    `${ROLE.dispatch}/RealtimeDomainEventDispatcher.cs`,
    `${ROLE.dispatch}/InProcessDomainEventDispatcher.cs`,
  ]);

  /** The place of the file the emitters wrote at role path `path`. */
  place(path: string, owner: Owner = {}): Placed | undefined {
    const segs = path.split("/");
    const file = segs[segs.length - 1]!;
    const dir = segs.slice(0, -1).join("/");
    // Root files.
    if (segs.length === 1) {
      if (file === "Program.cs") return { path: "Host/Program.cs", project: "Host" };
      if (file.endsWith(".csproj")) return { path: HOST_CSPROJ, project: "Host" };
      return { path };
    }
    // `certs/` and the embedded SPA's `ClientApp/` are the image build's inputs
    // (the Dockerfile copies them from the solution root); `wwwroot/` is the
    // host's content root.
    if (segs[0] === "certs" || segs[0] === "ClientApp") return { path };
    if (segs[0] === "wwwroot") return { path: `Host/${path}`, project: "Host" };
    if (segs[0] === "Tests") return { path, project: "Tests" };
    const stem = file.replace(/\.cs$/, "");
    const L = this.plan;
    switch (dir) {
      case ROLE.ids: {
        const agg = stem.replace(/Id$/, "");
        const c = this.contextOfAggregate.get(agg);
        return c === undefined || this.principalTypes.has(agg)
          ? this.kernel(file)
          : this.contracts(c, file);
      }
      case ROLE.enums:
      case ROLE.valueObjects: {
        if (stem === "_namespace") return undefined;
        if (this.principalTypes.has(stem)) return this.kernel(file);
        // A declared `command`/`query` payload record is emitted beside the
        // value objects; it lives where its declaring context puts records.
        const declared = dir === ROLE.enums ? "enum" : "value-object";
        const kind =
          declared === "value-object" &&
          L.homeOf(declared, stem) === undefined &&
          L.homeOf("record", stem)
            ? "record"
            : declared;
        const home = L.homeOf(kind, stem);
        const published = home?.unit === "context" && isPublished(L.placeOf(kind, home, stem));
        return this.declPlace(home, !!published, dir.slice(`${ROLE.domain}/`.length), file);
      }
      case ROLE.events: {
        if (stem === "IDomainEvent") return this.kernel(file);
        const home = L.homeOf("event", stem);
        const published = home?.unit === "context" && isPublished(L.placeOf("event", home, stem));
        return this.declPlace(home, !!published, "Events", file);
      }
      case ROLE.common:
        return this.kernel(file);
      case ROLE.criteria:
        return this.inContext(
          owner.context ?? this.ownedContext({ context: this.contextOfCriterion.get(stem) }, path),
          "Domain/Criteria",
          file,
        );
      case ROLE.services:
        return this.inContext(this.ownedContext(owner, path), "Domain/Services", file);
      case ROLE.applicationCommon:
        return this.platform("Application", file);
      case ROLE.workflows:
      case ROLE.handlers:
      case ROLE.projections:
      case ROLE.entryResults: {
        // The step runner and its failure type name no context; Platform's
        // exception filter answers the failure.
        if (dir === ROLE.workflows && file === "WorkflowSteps.cs")
          return this.platform("Workflows", file);
        const sub = dir.slice(`${ROLE.application}/`.length);
        return owner.context
          ? this.inContext(owner.context, `Application/${sub}`, file)
          : this.host(`Application/${sub}`, file);
      }
      case ROLE.persistence:
        if (owner.context) return this.inContext(owner.context, "Infrastructure", file);
        if (DotnetLayout.HOST_SHARED.has(path)) return this.host("Persistence", file);
        return this.platform("Persistence", file);
      case ROLE.configurations:
      case ROLE.joinTables:
      case ROLE.documents:
      case ROLE.eventRecords:
      case ROLE.workflowState:
      case ROLE.projectionRows: {
        const sub = dir.slice(`${ROLE.persistence}/`.length);
        return owner.context
          ? this.inContext(owner.context, `Infrastructure/${sub}`, file)
          : this.platform(`Persistence/${sub}`, file);
      }
      case ROLE.repositories: {
        const c = owner.context ?? this.contextOfAggregate.get(stem.replace(/Repository$/, ""));
        if (c === undefined) throw new Error(`dotnet layout: no hosted context owns '${path}'`);
        return this.inContext(c, "Infrastructure/Repositories", file);
      }
      case ROLE.dispatch:
        return DotnetLayout.HOST_SHARED.has(path)
          ? this.host("Events", file)
          : this.platform("Events", file);
      case ROLE.caching:
        return this.platform("Caching", file);
      case ROLE.channels:
      case ROLE.scheduling:
        return this.host(dir.slice(`${ROLE.infrastructure}/`.length), file);
      case ROLE.realtime:
        return this.platform("Realtime", file);
      case ROLE.http:
        if (owner.api) return this.inApi(owner.api, file);
        if (owner.context) return this.inApi(this.apiOfContext.get(owner.context)!, file);
        return this.platform("Http", file);
      case ROLE.auth:
        // The principal is a domain type: the ambient request context and
        // `currentUser` rules name it.
        if (file === "User.cs" || file === "EventOrigin.cs") return this.kernel(file);
        // The request's principal resolution reads the tenant registry, a
        // hosted context's repository.
        if (file === "UserMiddleware.cs") return this.host(dir, file);
        return this.platform(dir, file);
      case ROLE.middleware:
      case ROLE.observability:
      case ROLE.serialization:
      case ROLE.resources:
        return this.platform(dir, file);
    }
    if (segs[0] === ROLE.migrations) {
      // Migrations/contexts/<Ctx>/… and Migrations/deployables/<d>/…
      if (segs[1] === "contexts" && this.projects.has(segs[2]!) && segs.length === 4)
        return this.inContext(segs[2]!, "Infrastructure/Migrations", file);
      return {
        path: `Host/${segs.slice(0, -1).join("/")}/${file}`,
        project: "Host",
        ns: `${this.root}.Host.Migrations`,
      };
    }
    if (segs[0] === ROLE.domain && segs.length === 3) {
      return this.inContext(this.contextOfPlural(segs[1]!, owner, path), `Domain/${segs[1]}`, file);
    }
    if (segs[0] === ROLE.application && segs.length === 4) {
      const c = this.contextOfPlural(segs[1]!, owner, path);
      return this.inContext(c, `Application/${segs[1]}/${segs[2]}`, file);
    }
    throw new Error(`dotnet layout: no place for '${path}'`);
  }

  // ------------------------------------------------------------ project files
  /** Every project's `.csproj`, given the host project text the emitters
   *  rendered (its package set), the solution file and the shared props. */
  projectFiles(hostCsproj: string, hasTests: boolean): Map<string, string> {
    const out = emissionSink("generator/dotnet/layout");
    const { props, platformPackages, hostPackages } = splitCsproj(hostCsproj);
    out.set("Directory.Build.props", props);
    // The test project keeps its own settings: the nearest props file wins.
    if (hasTests)
      out.set(
        "Tests/Directory.Build.props",
        "<!-- Auto-generated.  The test project sets its own properties. -->\n<Project>\n</Project>\n",
      );
    const rel = (from: DotnetProject, to: DotnetProject): string => {
      const up = from.dir
        .split("/")
        .map(() => "..")
        .join("/");
      return `${up}/${to.csproj}`;
    };
    for (const p of this.projects.values()) {
      const refs = p.refs
        .map((r) => this.projects.get(r)!)
        .filter((r) => r.key !== p.key)
        .map((r) => `    <ProjectReference Include="${rel(p, r)}" />`);
      const nested = [...this.projects.values()]
        .filter((q) => q.key !== p.key && q.dir.startsWith(`${p.dir}/`))
        .map((q) => q.dir.slice(p.dir.length + 1));
      // Every project is a web project, as the one project was: the web SDK
      // brings the ASP.NET Core framework and its analyzer defaults.
      const lines = [
        "<!-- Auto-generated. -->",
        '<Project Sdk="Microsoft.NET.Sdk.Web">',
        "  <PropertyGroup>",
        ...(p.kind === "host" ? [] : ["    <OutputType>Library</OutputType>"]),
        // No project serves static files; SDK 11 refuses a library's scoped-css
        // bundle endpoints otherwise.
        "    <StaticWebAssetsEnabled>false</StaticWebAssetsEnabled>",
        `    <AssemblyName>${p.assemblyName}</AssemblyName>`,
        `    <RootNamespace>${p.kind === "host" ? this.root : p.assemblyName}</RootNamespace>`,
        "  </PropertyGroup>",
      ];
      if (nested.length > 0) {
        lines.push("  <ItemGroup>");
        for (const n of nested)
          lines.push(
            `    <Compile Remove="${n}/**" />`,
            `    <Content Remove="${n}/**" />`,
            `    <EmbeddedResource Remove="${n}/**" />`,
            `    <None Remove="${n}/**" />`,
          );
        lines.push("  </ItemGroup>");
      }
      if (p.kind === "kernel" || p.kind === "contracts")
        lines.push("  <ItemGroup>", ...kernelPackages(hostCsproj), "  </ItemGroup>");
      if (p.kind === "platform") lines.push("  <ItemGroup>", platformPackages, "  </ItemGroup>");
      if (p.kind === "host") lines.push(hostPackages);
      if (refs.length > 0) lines.push("  <ItemGroup>", ...refs, "  </ItemGroup>");
      lines.push("</Project>", "");
      out.set(p.csproj, lines.join("\n"));
    }
    const solution = [
      "<Solution>",
      ...[...this.projects.values()].map((p) => `  <Project Path="${p.csproj}" />`),
      ...(hasTests
        ? [`  <Project Path="Tests/${this.root}.Tests/${this.root}.Tests.csproj" />`]
        : []),
      "</Solution>",
      "",
    ];
    out.set(`${this.root}.slnx`, solution.join("\n"));
    return out;
  }

  /** Every project file, solution-relative, in dependency order (a project
   *  after the ones it references). */
  csprojPaths(): string[] {
    return [...this.projects.values()].map((p) => p.csproj);
  }

  /** Each context and api project's marker type (`<Root>.Orders.OrdersModule`):
   *  what Host names to hand the assembly to the Mediator generator, the
   *  validator and extern-handler scans, and MVC's application parts. */
  assemblyMarkers(): { contexts: string[]; apis: string[] } {
    const of = (kind: ProjectKind): string[] =>
      [...this.projects.values()]
        .filter((p) => p.kind === kind)
        .map((p) => `global::${this.root}.${p.key}.${p.key}Module`);
    return { contexts: of("context"), apis: of("api") };
  }

  /** The marker type files (`assemblyMarkers`). */
  markerFiles(): Map<string, string> {
    const out = emissionSink("generator/dotnet/layout");
    for (const p of this.projects.values()) {
      if (p.kind !== "context" && p.kind !== "api") continue;
      out.set(
        `${p.dir}/${p.key}Module.cs`,
        [
          "// Auto-generated.",
          `namespace ${this.root}.${p.key};`,
          "",
          `/// <summary>Names the ${p.key} assembly to the host's composition.</summary>`,
          `public static class ${p.key}Module`,
          "{",
          "}",
          "",
        ].join("\n"),
      );
    }
    return out;
  }
}

const isPublished = (p: Placement): boolean => p.unit === "context" && p.published;

// ---------------------------------------------------------------- csproj split
/** The package lines of the host csproj the emitters rendered, split: the
 *  shared `<PropertyGroup>` becomes `Directory.Build.props`; every runtime
 *  package goes to Platform (flowing to every project referencing it); the
 *  build-time-only ones (the Mediator source generator, EF design/tools)
 *  stay in Host. */
function splitCsproj(text: string): {
  props: string;
  platformPackages: string;
  hostPackages: string;
} {
  const pg = / {2}<PropertyGroup>[\s\S]*?<\/PropertyGroup>\n/.exec(text)?.[0] ?? "";
  const groups = [...text.matchAll(/ {2}<ItemGroup>\n([\s\S]*?) {2}<\/ItemGroup>\n/g)].map(
    (m) => m[1]!,
  );
  // An audit suppression holds per project, and every project that
  // references Platform restores its packages: it goes to the shared props.
  const audit = groups.filter((g) => g.includes("<NuGetAuditSuppress"));
  const props = `<!-- Auto-generated. -->\n<Project>\n${pg.replace(/\s*<RootNamespace>[^<]*<\/RootNamespace>/, "")}${audit.map((g) => `  <ItemGroup>\n${g}  </ItemGroup>\n`).join("")}</Project>\n`;
  const pkgGroups = groups.filter((g) => g.includes("<PackageReference"));
  const otherGroups = groups.filter(
    (g) =>
      !g.includes("<PackageReference") &&
      !g.includes('Remove="Tests/**"') &&
      !g.includes("<NuGetAuditSuppress"),
  );
  // One element per package (a self-closing reference, or one with child
  // asset metadata), each with the comment lines right above it.
  const items: string[] = [];
  for (const g of pkgGroups) {
    let cur: string[] = [];
    let open = false;
    for (const line of g.split("\n")) {
      if (line === "") continue;
      cur.push(line);
      if (/<PackageReference[^>]*[^/]>\s*$/.test(line)) open = true;
      if (open && /<\/PackageReference>/.test(line)) open = false;
      if (!open && /<PackageReference[\s\S]*\/>\s*$|<\/PackageReference>/.test(line)) {
        items.push(cur.join("\n"));
        cur = [];
      }
    }
    if (cur.length) items.push(cur.join("\n"));
  }
  const buildOnly = (i: string): boolean =>
    /Include="(Mediator\.SourceGenerator|Microsoft\.EntityFrameworkCore\.(Design|Tools))"/.test(i);
  const platformPackages = items.filter((i) => !buildOnly(i)).join("\n");
  const hostItems = items.filter(buildOnly);
  const hostPackages = [
    ...(hostItems.length ? ["  <ItemGroup>", ...hostItems, "  </ItemGroup>"] : []),
    ...otherGroups.map((g) => `  <ItemGroup>\n${g}  </ItemGroup>`),
  ].join("\n");
  return { props, platformPackages, hostPackages };
}

/** The packages the kernel (and every published part over it) needs: the
 *  Mediator abstractions its event base implements. */
function kernelPackages(hostCsproj: string): string[] {
  const m = /^\s*<PackageReference Include="Mediator\.Abstractions"[^\n]*\/>$/m.exec(hostCsproj);
  return m ? [m[0]] : [];
}

// ---------------------------------------------------------------- relocation
const DECL_RE =
  /^(?: {0,4})(?:\[[^\]]*\]\s*)*(?:(?:public|internal|private|protected|static|sealed|abstract|partial|readonly|file|unsafe|new)\s+)*(?:class|record\s+struct|record\s+class|record|struct|interface|enum)\s+@?([A-Za-z_]\w*)/gm;
const NS_DECL_RE = /^namespace\s+([\w.]+)\s*[;{]?\s*$/m;
const USING_DIRECTIVE_RE = /^\s*(?:global\s+)?using\s/;
const USING_LINE_RE = /^(\s*)using\s+(?:global::)?([\w.]+)\s*;[ \t]*$/;

interface Unit {
  readonly from: string;
  readonly placed: Placed;
  readonly oldNs?: string;
  readonly types: readonly string[];
  readonly text: string;
}

/**
 * Place every file of `flat` (role path → text, `owners` naming the emission
 * scope that wrote each) and spell its namespaces for its new home.
 */
export function relocate(
  layout: DotnetLayout,
  flat: ReadonlyMap<string, string>,
  owners: ReadonlyMap<string, Owner>,
): Map<string, string> {
  const R = layout.root;
  const units: Unit[] = [];
  const outFiles = emissionSink("generator/dotnet/layout#relocate");
  const placedFrom = new Map<string, string>();
  const globals = new Map<string, string>();
  for (const [from, text] of flat) {
    const placed = layout.place(from, owners.get(from));
    if (placed === undefined) continue;
    if (placedFrom.has(placed.path))
      throw new Error(
        `dotnet layout: '${from}' and '${placedFrom.get(placed.path)}' both land at '${placed.path}'`,
      );
    placedFrom.set(placed.path, from);
    if (!from.endsWith(".cs")) {
      outFiles.set(placed.path, text);
      continue;
    }
    const oldNs = NS_DECL_RE.exec(text)?.[1];
    const types = [...text.matchAll(DECL_RE)].map((m) => m[1]!);
    units.push({ from, placed, oldNs, types, text });
  }
  // Old namespace → the new namespaces (with their projects) its units went to;
  // (old namespace, type) → new namespace.
  const nsMap = new Map<string, Map<string, string>>();
  const typeNs = new Map<string, string>();
  const addNs = (old: string, ns: string, project: string): void => {
    if (!nsMap.has(old)) nsMap.set(old, new Map());
    nsMap.get(old)!.set(ns, project);
  };
  // A namespace no unit declares a type in exists in its own project only
  // (an assembly's metadata carries no empty namespace).
  const typed = new Set<string>();
  for (const u of units) {
    if (u.oldNs === undefined) continue;
    const ns = u.placed.ns ?? u.oldNs;
    if (u.types.length > 0) typed.add(ns);
    addNs(u.oldNs, ns, u.placed.project ?? "Host");
    layout.projectOfNs.set(ns, u.placed.project ?? "Host");
    for (const t of u.types) typeNs.set(`${u.oldNs}|${t}`, ns);
  }
  const oldNamespaces = [...nsMap.keys()].sort((a, b) => b.length - a.length);
  // A namespace `<P>.<Root>` (the `Orders` context of the `Orders` root, the
  // implicit `Api` api of the `Api` root) shadows the root inside `<P>` and
  // below: a name `Orders.X` written there binds to `Orders.Orders.X`.  The
  // names rewritten inside such a namespace are fully qualified.
  const nsPrefixes = new Set(
    [...layout.projectOfNs.keys()].flatMap((n) =>
      n.split(".").map((_, i, a) => a.slice(0, i + 1).join(".")),
    ),
  );
  const rootShadowedIn = (ns: string): boolean =>
    ns.split(".").some((_, i, a) => nsPrefixes.has([...a.slice(0, i + 1), R].join(".")));
  const qualified = new RegExp(
    `(global::)?\\b(${oldNamespaces.map((n) => n.replace(/\./g, "\\.")).join("|")})\\.([A-Za-z_]\\w*)`,
    "g",
  );
  for (const u of units) {
    const project = u.placed.project ?? "Host";
    const sees = layout.visible(project);
    const expand = (old: string): string[] => {
      const targets = nsMap.get(old);
      if (targets === undefined) return [];
      return [...targets]
        .filter(([n, p]) => p === project || ((sees.has(p) || project === "Tests") && typed.has(n)))
        .map(([n]) => n);
    };
    const lines = u.text.split("\n");
    const out: string[] = [];
    const seen = new Set<string>();
    for (const line of lines) {
      const ns = NS_DECL_RE.exec(line);
      if (ns && u.placed.ns !== undefined && ns[1] === u.oldNs) {
        // The unit's old namespace and its enclosing ones were in scope
        // without a `using`; wherever their types went, they still are.
        const chain = u.oldNs.split(".").map((_, i, a) => a.slice(0, a.length - i).join("."));
        for (const old of chain)
          for (const n of expand(old)) {
            if (n === u.placed.ns || seen.has(n) || u.placed.ns.startsWith(`${n}.`)) continue;
            seen.add(n);
            out.push(`using ${n};`);
          }
        out.push(line.replace(ns[1]!, u.placed.ns));
        continue;
      }
      const us = USING_LINE_RE.exec(line);
      if (us && !nsMap.has(us[2]!) && us[2]!.startsWith(`${R}.`)) continue;
      if (us && nsMap.has(us[2]!)) {
        for (const n of expand(us[2]!)) {
          if (n === u.placed.ns || seen.has(n)) continue;
          seen.add(n);
          out.push(`${us[1]}using ${n};`);
        }
        continue;
      }
      out.push(line);
    }
    let text = out
      .join("\n")
      .replace(
        UNIT_DB_CONTEXT,
        owners.get(u.from)?.context
          ? runtimeDbContext(owners.get(u.from)!.context!)
          : PLATFORM_DB_CONTEXT,
      );
    if (oldNamespaces.length > 0) {
      const shadowed = u.placed.ns !== undefined && rootShadowedIn(u.placed.ns);
      const rewrite = (line: string, qualify: boolean): string =>
        line.replace(qualified, (m, g: string | undefined, old: string, name: string) => {
          const ns = typeNs.get(`${old}|${name}`);
          if (ns === undefined) return m;
          return `${g ?? (qualify ? "global::" : "")}${ns}.${name}`;
        });
      // A `using` directive binds from the global namespace.
      text = shadowed
        ? text
            .split("\n")
            .map((line) => rewrite(line, !USING_DIRECTIVE_RE.test(line)))
            .join("\n")
        : rewrite(text, false);
    }
    // A global alias binds in its own project only: it moves to the
    // `GlobalUsings.cs` of every project that sees its target.
    text = text.replace(GLOBAL_ALIAS_RE, (_m, alias: string, target: string) => {
      globals.set(`global using ${alias} = ${target};`, target.replace(/^global::/, ""));
      return "";
    });
    outFiles.set(u.placed.path, text);
  }
  const testsDir = [...outFiles.keys()]
    .find((p) => p.startsWith("Tests/"))
    ?.split("/")
    .slice(0, 2)
    .join("/");
  const homes: [string, string][] = [
    ...[...layout.projects.values()].map((p): [string, string] => [p.key, p.dir]),
    ...(testsDir ? [["Tests", testsDir] as [string, string]] : []),
  ];
  for (const [project, dir] of homes) {
    const sees = project === "Tests" ? undefined : layout.visible(project);
    const lines = [...globals]
      .filter(([, target]) => {
        const owner = layout.projectOfNs.get(target.slice(0, target.lastIndexOf(".")));
        return sees === undefined || owner === undefined || sees.has(owner);
      })
      .map(([line]) => line)
      .sort();
    if (lines.length > 0)
      outFiles.set(`${dir}/GlobalUsings.cs`, ["// Auto-generated.", ...lines, ""].join("\n"));
  }
  return outFiles;
}

const GLOBAL_ALIAS_RE = /^[ \t]*global using (\w+) = ([\w.:]+);[ \t]*\n?/gm;

/** The role-path roots the emitters write under and name role namespaces
 *  by (`${ns}.${ROLE_ROOT.Domain}.Ids`): `relocate` places each file and
 *  spells each namespace for the project it lands in. */
export const ROLE_ROOT = {
  Domain: "Domain",
  Application: "Application",
  Infrastructure: "Infrastructure",
  Api: "Api",
  Middleware: "Middleware",
  Observability: "Observability",
  Serialization: "Serialization",
  Migrations: "Migrations",
} as const;
