import type { AstNode } from "langium";
import {
  readArgBoolLiteral,
  readArgInt,
  readArgRef,
  readArgRefs,
  readArgString,
} from "../../macros/api/_read.js";
import { BUILTIN_PACK_LATEST } from "../../util/builtin-formats.js";
import { renderHeader, wordedCalls } from "../decl-header.js";
import type {
  ActionDecl,
  Aggregate,
  Api,
  AuthBlock,
  AuthConfigValue,
  BoundedContext,
  Component,
  ComponentDecl,
  Containment,
  ContextMember,
  Deployable,
  DerivedProp,
  EntityPart,
  EnumDecl,
  EventDecl,
  FunctionDecl,
  I18nBlock,
  Invariant,
  LanguageDecl,
  Layout,
  LayoutNamedSlot,
  MenuBlock,
  MenuLink,
  MenuSection,
  OnDecl,
  Operation,
  Page,
  PageProp,
  Parameter,
  PermissionsBlock,
  Property,
  Repository,
  Requirement,
  RolesBlock,
  Solution,
  StateBlock,
  Storage,
  Subdomain,
  System,
  TestBlock,
  TestCase,
  TestE2E,
  TestPrincipal,
  TestStatement,
  TestTenantContext,
  ThemeBlock,
  Ui,
  UiApiParam,
  UserBlock,
  ValueObject,
  Workflow,
} from "../generated/ast.js";
import { printExpr, withIndent } from "./print-expr.js";
import { printStmt } from "./print-stmt.js";
import { printTypeAtom, printTypeRef } from "./print-type.js";

// ---------------------------------------------------------------------------
// AST → `.ddd` source printer for *structural* constructs — systems, modules,
// aggregates, value objects, events, repositories, views, workflows,
// deployables, storages, apis, ui blocks, and the traceability artefacts.
//
// Companion to `print-expr.ts` / `print-stmt.ts` (which handle expressions and
// statement bodies, invoked here for derived props, filters, operation bodies,
// page bodies, etc.).  The System / Model Builder edits the structural model
// visually and writes the changed block back over its CST range; this re-emits
// a structural sub-tree as faithful source.
//
// Round-trip contract (gated by test/print-structural-roundtrip.test.ts):
// printing a node, splicing the text over the node's own CST range, and
// re-parsing yields a structurally identical AST.  Output is canonically
// 2-space-indented; only parse-equivalence is guaranteed, not byte identity
// with the original source.
// ---------------------------------------------------------------------------

const INDENT = "  ";

function indent(s: string): string {
  return s
    .split("\n")
    .map((l) => (l.length > 0 ? INDENT + l : l))
    .join("\n");
}

// The body helpers take a THUNK, not a printed array: they own the one-level
// indent they apply, so running the item printers inside `withIndent` is what
// keeps the shared line-width budget (`print-expr.ts`) aware of how far right
// the text will actually land.  Passing pre-printed strings would measure every
// nested widget call from column 0 (2026-07 unfold review, defect 5).
type Items = () => string[];

/** `<header> { <body-items, newline-joined> }`, indented; `<header> {}` empty. */
function block(header: string, items: Items): string {
  const printed = withIndent(items);
  if (printed.length === 0) return `${header} {}`;
  return `${header} {\n${indent(printed.join("\n"))}\n}`;
}

/** Join declaration-shaped members the way hand-written `.ddd` does: a blank
 *  line separates a member from its neighbour when either of them spans
 *  multiple lines, while runs of one-liners (an aggregate's field list, a
 *  capability's mixin members) stay tight.
 *
 *  Only declaration CONTAINERS opt into this (`declBlock` below) — a page's
 *  `route:` / `body:` props stay glued even though `body:` is multi-line,
 *  matching `examples/*.ddd`.  Without it, unfolding a `ui` ejects five to
 *  seven pages as one undifferentiated wall (2026-07 unfold review, defect 7). */
export function joinDecls(items: string[]): string {
  let out = "";
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (i > 0) out += item.includes("\n") || items[i - 1]!.includes("\n") ? "\n\n" : "\n";
    out += item;
  }
  return out;
}

/** Like `block`, but blank-line-separates multi-line members (`joinDecls`). */
function declBlock(header: string, items: Items): string {
  const printed = withIndent(items);
  if (printed.length === 0) return `${header} {}`;
  return `${header} {\n${indent(joinDecls(printed))}\n}`;
}

/** Like `block`, but the body items are comma-separated (enum values, event
 *  fields, permission decls — grammar rules that join with `,`). */
function commaBlock(header: string, items: Items): string {
  const printed = withIndent(items);
  if (printed.length === 0) return `${header} {}`;
  return `${header} {\n${indent(printed.join(",\n"))}\n}`;
}

function quote(s: string): string {
  return JSON.stringify(s);
}

// This mirrors the grammar's `Platform` datatype-rule keyword alternatives
// (src/language/ddd.langium).  A keyword prints bare; anything
// else came from the `STRING` alternative and re-quotes.  Kept honest by
// `print-keyword-mirrors.test.ts`, which derives the expected sets straight
// from the parsed grammar (the `walker-stdlib` pattern) — a stale entry here
// (missing platform/pack, or a retired keyword) fails CI (C6).
export const PLATFORM_KEYWORDS: ReadonlySet<string> = new Set([
  "dotnet",
  "node",
  "web",
  "feliz",
  "flutter",
  "elixir",
  "python",
  "java",
  "gateway",
  "mock",
]);
/** A bare `design:` name is a built-in pack family (pack discovery, not the
 *  grammar — D-REGISTRY-NAMES); a pin or a custom pack path is the STRING
 *  alternative and re-quotes. */
export const DESIGN_BAREWORDS: ReadonlySet<string> = new Set(Object.keys(BUILTIN_PACK_LATEST));

/** Platform / DesignPack are `name | STRING` rules: print a known name bare,
 *  otherwise re-quote (the value came from the STRING alternative). */
function enumOrString(value: string, keywords: ReadonlySet<string>): string {
  return keywords.has(value) ? value : quote(value);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** `frame: extern from "<path>"` or `frame: <expr>`. */
function frameClauseText(node: import("../generated/ast.js").FrameClause): string {
  if (node.extern) return `frame: extern from ${quote(node.externPath ?? "")}`;
  return `frame: ${printExpr(node.value!)}`;
}

/** Print any structural AST node back to `.ddd` source. */
export function printStructural(node: AstNode): string {
  switch (node.$type) {
    case "System":
      return printSystem(node as System);
    case "Subdomain":
      return printSubdomain(node as Subdomain);
    case "Deployable":
      return printDeployable(node as Deployable);
    case "ThemeBlock":
      return printThemeBlock(node as ThemeBlock);
    case "I18nBlock":
      return printI18nBlock(node as I18nBlock);
    case "UserBlock":
      return printUserBlock(node as UserBlock);
    case "ServicePrincipal": {
      const sp = node as import("../generated/ast.js").ServicePrincipal;
      return `user ${sp.name} { ${sp.settings.map((st) => `${st.key}: ${st.value}`).join("  ")} }`;
    }
    case "AuthBlock":
      return printAuthBlock(node as AuthBlock);
    case "TenancyDecl":
      return printTenancyDecl(node as import("../generated/ast.js").TenancyDecl);
    case "TenancyBlock":
      return printTenancyBlock(node as import("../generated/ast.js").TenancyBlock);
    case "TestE2E":
      return printTestE2E(node as TestE2E);
    case "Ui":
      return printUi(node as Ui);
    case "Api":
      return printApi(node as Api);
    case "Storage":
      return printStorage(node as Storage);
    case "Adapter":
      return printAdapter(node as import("../generated/ast.js").Adapter);
    case "AdapterParam":
      return printAdapterParam(node as import("../generated/ast.js").AdapterParam);
    case "Resource":
      return printDataSource(node as import("../generated/ast.js").Resource);
    case "Layout":
      return printLayout(node as Layout);
    case "Capability":
      return printCapability(node as import("../generated/ast.js").Capability);
    case "BoundedContext":
      return printBoundedContext(node as BoundedContext);
    case "EnumDecl":
      return printEnumDecl(node as EnumDecl);
    case "ValueObject":
      return printValueObject(node as ValueObject);
    case "Aggregate":
      return printAggregate(node as Aggregate);
    case "EventDecl":
      return printEventDecl(node as EventDecl);
    case "PayloadDecl":
      return printPayloadDecl(node as import("../generated/ast.js").PayloadDecl);
    case "Channel":
      return printChannel(node as import("../generated/ast.js").Channel);
    case "ChannelSource":
      return printChannelSource(node as import("../generated/ast.js").ChannelSource);
    case "TimerSource":
      return printTimerSource(node as import("../generated/ast.js").TimerSource);
    case "Repository":
      return printRepository(node as Repository);
    case "Workflow":
      return printWorkflow(node as Workflow);
    case "Projection":
      return printProjection(node as import("../generated/ast.js").Projection);
    case "Migration":
      return printMigration(node as import("../generated/ast.js").Migration);
    case "LanguageDecl":
      return printLanguage(node as LanguageDecl);
    case "Requirement":
      return printRequirement(node as Requirement);
    case "Solution":
      return printSolution(node as Solution);
    case "TestCase":
      return printTestCase(node as TestCase);
    case "EntityPart":
      return printEntityPart(node as EntityPart);
    case "Operation":
      return printOperation(node as Operation);
    case "CommandHandler":
      return printCommandHandler(node as import("../generated/ast.js").CommandHandler);
    case "QueryHandler":
      return printQueryHandler(node as import("../generated/ast.js").QueryHandler);
    case "Create":
      return printCreate(node as import("../generated/ast.js").Create);
    case "Destroy":
      return printDestroy(node as import("../generated/ast.js").Destroy);
    case "Apply":
      return printApply(node as import("../generated/ast.js").Apply);
    case "FunctionDecl":
      return printFunctionDecl(node as FunctionDecl);
    case "DerivedProp":
      return printDerivedProp(node as DerivedProp);
    case "Invariant":
      return printInvariant(node as Invariant);
    case "Unique":
      return printUnique(node as import("../generated/ast.js").Unique);
    case "Containment":
      return printContainment(node as Containment);
    case "Property":
      return printProperty(node as Property);
    case "TestBlock":
      return printTestBlock(node as TestBlock);
    case "FilterDecl":
      return printFilterDecl(node as import("../generated/ast.js").FilterDecl);
    case "StampDecl":
      return printStampDecl(node as import("../generated/ast.js").StampDecl);
    case "SavePrecondition":
      return printSavePrecondition(node as import("../generated/ast.js").SavePrecondition);
    case "ObserveDecl":
      return printObserveDecl(node as import("../generated/ast.js").ObserveDecl);
    case "ImplementsDecl":
      return printImplementsDecl(node as import("../generated/ast.js").ImplementsDecl);
    case "Page":
      return printPage(node as Page);
    case "Component":
      return printComponent(node as Component);
    case "Store":
      return printStore(node as import("../generated/ast.js").Store);
    case "Area":
      return printArea(node as import("../generated/ast.js").Area);
    case "StateBlock":
      return printStateBlock(node as StateBlock);
    case "MenuBlock":
      return printMenuBlock(node as MenuBlock);
    case "SubframeClause":
      return `subframe: ${printExpr((node as import("../generated/ast.js").SubframeClause).value)}`;
    case "FrameClause":
      return frameClauseText(node as import("../generated/ast.js").FrameClause);
    case "PermissionsBlock":
      return printPermissionsBlock(node as PermissionsBlock);
    case "RolesBlock":
      return printRolesBlock(node as RolesBlock);
    case "UiApiParam":
      return printUiApiParam(node as UiApiParam);
    case "UiChannelParam":
      return printUiChannelParam(node as import("../generated/ast.js").UiChannelParam);
    case "UiReadModelUpdate":
      return printUiReadModelUpdate(node as import("../generated/ast.js").UiReadModelUpdate);
    case "UiNotification":
      return printUiNotification(node as import("../generated/ast.js").UiNotification);
    case "UiFunction":
      return printUiFunction(node as import("../generated/ast.js").UiFunction);
    case "Criterion":
      return printCriterion(node as import("../generated/ast.js").Criterion);
    case "DomainService":
      return printDomainService(node as import("../generated/ast.js").DomainService);
    case "DomainServiceOperation":
      return printDomainServiceOperation(
        node as import("../generated/ast.js").DomainServiceOperation,
      );
    case "PortDecl":
      return printPortDecl(node as import("../generated/ast.js").PortDecl);
    case "PortOperation":
      return printPortOperation(node as import("../generated/ast.js").PortOperation);
    case "Retrieval":
      return printRetrieval(node as import("../generated/ast.js").Retrieval);
    case "Seed":
      return printSeed(node as import("../generated/ast.js").Seed);
    case "PolicyDecl":
      return printPolicyDecl(node as import("../generated/ast.js").PolicyDecl);
    default:
      throw new Error(`printStructural: unhandled node ${node.$type}`);
  }
}

// ---------------------------------------------------------------------------
// System / deployment shape
// ---------------------------------------------------------------------------

function printSystem(node: System): string {
  return declBlock(`system ${node.name}`, () => node.members.map(printStructural));
}

function printSubdomain(node: Subdomain): string {
  // `contexts`, `permissions` and `sensitivity` are interleaved in source but
  // stored in separate arrays; AST equality is per-array, so textual order
  // between them is free.
  const items = [
    ...node.permissions.map(printPermissionsBlock),
    ...node.sensitivity.map((b) => `sensitivity { ${b.tags.join(", ")} }`),
    ...node.tenancies.map(printTenancyBlock),
    ...node.contexts.map(printBoundedContext),
  ];
  return declBlock(`subdomain ${node.name}`, () => items);
}

function printPermissionsBlock(node: PermissionsBlock): string {
  if (node.decls.length === 0) return "permissions {}";
  const printDecl = (d: (typeof node.decls)[number]): string => {
    if (!d.implies || d.implies.length === 0) return d.name;
    // `edit implies read` (single) / `admin implies [read, write]` (multi) —
    // mirrors the grammar's bracket-only-for-multi form.
    const targets = d.implies.length === 1 ? d.implies[0]! : `[${d.implies.join(", ")}]`;
    return `${d.name} implies ${targets}`;
  };
  return `permissions {\n${indent(node.decls.map(printDecl).join(", "))}\n}`;
}

function printRolesBlock(node: RolesBlock): string {
  const printDecl = (d: (typeof node.decls)[number]): string =>
    d.grants.length === 0 ? d.name : `${d.name} grants [${d.grants.join(", ")}]`;
  return commaBlock("roles", () => node.decls.map(printDecl));
}

function printThemeBlock(node: ThemeBlock): string {
  return block("theme", () => node.props.map((p) => `${p.name}: ${quote(p.value)}`));
}

function printI18nBlock(node: I18nBlock): string {
  return block("i18n", () => (node.source === undefined ? [] : [`source: ${quote(node.source)}`]));
}

function printUserBlock(node: UserBlock): string {
  return block("user", () => node.fields.map((f) => `${f.name}: ${printTypeRef(f.type)}`));
}

function printAuthValue(v: AuthConfigValue): string {
  return v.$type === "EnvAuthValue" ? `env(${quote(v.env)})` : quote(v.value);
}

function printAuthBlock(node: AuthBlock): string {
  const items: string[] = [];
  if (node.provider) items.push(`provider: ${node.provider}`);
  if (node.oidc) {
    const o = node.oidc;
    const oidcItems: string[] = [];
    if (o.issuer) oidcItems.push(`issuer: ${printAuthValue(o.issuer)}`);
    if (o.clientId) oidcItems.push(`clientId: ${printAuthValue(o.clientId)}`);
    if (o.clientSecret) oidcItems.push(`clientSecret: ${printAuthValue(o.clientSecret)}`);
    if (o.audience) oidcItems.push(`audience: ${printAuthValue(o.audience)}`);
    if (o.scopes.length) oidcItems.push(`scopes: [${o.scopes.map(quote).join(", ")}]`);
    items.push(block("oidc", () => oidcItems));
  }
  if (node.sessions) items.push(`sessions: ${node.sessions}`);
  if (node.claims) {
    // ClaimsMap entries are comma-separated in the grammar (`(',' entry)*`),
    // so join with `,\n` — a bare newline fails to re-parse with 2+ claims.
    const entries = node.claims.entries.map((e) => `${e.field}: ${quote(e.path)}`);
    items.push(
      entries.length === 0 ? "claims: {}" : `claims: {\n${indent(entries.join(",\n"))}\n}`,
    );
  }
  if (node.enforcement) items.push(`enforcement: ${node.enforcement}`);
  return block("auth", () => items);
}

function printTenancyDecl(node: import("../generated/ast.js").TenancyDecl): string {
  // `tenancy by user.<claim> of <registry>` — the `user.` prefix is fixed
  // surface syntax (multi-tenancy).  Both slots are cross-references
  // (1b.1); print the source text like every other cross-ref printer arm.
  return `tenancy by user.${node.claim.$refText} of ${node.registry.$refText}`;
}

function printTenancyBlock(node: import("../generated/ast.js").TenancyBlock): string {
  const head = `tenancy using ${node.registry.$refText}`;
  if (node.entries.length === 0) return head;
  return block(head, () => node.entries.map((e) => `${e.kind} using ${printMacroCall(e.binding)}`));
}

function printLayout(node: Layout): string {
  // Layout slots emit one block per non-main slot + a single bare
  // `main` keyword.  Slot bodies route through printExpr (same as
  // page body printing).
  const items: string[] = [];
  for (const slot of node.slots) {
    if (slot.$type === "LayoutMainSlot") {
      items.push("main");
    } else {
      const named = slot as LayoutNamedSlot;
      items.push(block(named.name, () => [printExpr(named.body)]));
    }
  }
  return block(`layout ${node.name}`, () => items);
}

function printStorage(node: Storage): string {
  const items: string[] = [`type: ${node.type}`];
  if (node.instance) items.push(`instance: ${node.instance}`);
  if (node.connection) items.push(`connection: ${printConnectionSource(node.connection)}`);
  const cfg = printConfigItem(node.config);
  if (cfg) items.push(cfg);
  return block(`storage ${node.name}`, () => items);
}

function printConfigItem(
  config: readonly import("../generated/ast.js").ConfigEntry[],
): string | undefined {
  if (!config.length) return undefined;
  const pairs = config.map((e) => `${e.key}: ${printConfigValue(e.value)}`).join(", ");
  return `config: { ${pairs} }`;
}

function printConfigValue(v: import("../generated/ast.js").ConfigValue): string {
  return JSON.stringify(v.value);
}

function printDataSource(node: import("../generated/ast.js").Resource): string {
  const items: string[] = [];
  if (node.context) items.push(`for: ${node.context.$refText}`);
  if (node.kind) items.push(`kind: ${node.kind}`);
  if (node.use) items.push(`use: ${node.use.$refText}`);
  if (node.schema) items.push(`schema: ${JSON.stringify(node.schema)}`);
  if (node.tablePrefix) items.push(`tablePrefix: ${JSON.stringify(node.tablePrefix)}`);
  if (node.keyPrefix) items.push(`keyPrefix: ${JSON.stringify(node.keyPrefix)}`);
  if (node.ttl) items.push(`ttl: ${node.ttl}`);
  if (node.isolationLevel) items.push(`isolationLevel: ${node.isolationLevel}`);
  if (node.readonly) items.push(`readonly: true`);
  if (node.legacyShape) items.push(`shape: ${node.legacyShape}`);
  if (node.shapes.length > 0) {
    items.push(`shape: { ${node.shapes.map((e) => `${e.aggregate}: ${e.shape}`).join(", ")} }`);
  }
  if (node.layouts.length > 0) {
    items.push(
      `inheritanceUsing: { ${node.layouts.map((e) => `${e.aggregate}: ${e.layout}`).join(", ")} }`,
    );
  }
  if (node.indexes.length > 0) {
    // `Entity.col` for a single column, `Entity.(a, b)` for a composite —
    // mirrors the `IndexSpec` grammar (explicit entity qualification).
    const specs = node.indexes.map((s) =>
      s.columns.length === 1
        ? `${s.entity}.${s.columns[0]!}`
        : `${s.entity}.(${s.columns.join(", ")})`,
    );
    items.push(`index: [${specs.join(", ")}]`);
  }
  const cfg = printConfigItem(node.config);
  if (cfg) items.push(cfg);
  return block(`resource ${node.name}`, () => items);
}

function printConnectionSource(node: import("../generated/ast.js").ConnectionSource): string {
  switch (node.$type) {
    case "ServiceConnectionSource":
      return `service(${node.service})`;
    case "EnvConnectionSource":
      return `env(${JSON.stringify(node.env)})`;
    case "SecretConnectionSource":
      return `secret(${node.secret})`;
    case "LiteralConnectionSource":
      return `literal(${JSON.stringify(node.literal)})`;
  }
}

function printApi(node: Api): string {
  // `from <Subdomain>` still parses (the validator refuses it with
  // `loom.api-from-removed`), so a source that carries it prints back unchanged.
  const from = node.source ? ` from ${node.source.$refText}` : "";
  const head = `api ${node.name}${printHeader(node.header)}${from}`;
  const items: string[] = [];
  if (node.urlStyle) items.push(`urlStyle: ${node.urlStyle}`);
  for (const s of node.statuses ?? []) items.push(`httpStatus ${s.error} -> ${s.code}`);
  // Explicit transport bindings (unfoldable-api-derivation.md, Layer 4):
  //   route POST "/orders" -> Ordering.PlaceOrder
  for (const r of node.routes ?? []) {
    if (r.target) {
      items.push(
        `route ${r.method} ${JSON.stringify(r.path)} -> ${r.target.context.$refText}.${r.target.handler}`,
      );
      continue;
    }
    const sends = r.sends!;
    const binds = r.binds.map(
      (b) =>
        `${b.field}: ${b.rawBody ? "raw body" : `${b.source} ${JSON.stringify(b.wire ?? "")}`}`,
    );
    const replies = r.replies.map(
      (b) =>
        `${b.field}: ${
          b.rawBody
            ? `raw body ${JSON.stringify(b.mediaType ?? "")}`
            : b.attachment
              ? "attachment"
              : `header ${JSON.stringify(b.header ?? "")}`
        }`,
    );
    items.push(
      `route ${r.method} ${JSON.stringify(r.path)} send ${sends.context.$refText}.${sends.record}${
        binds.length > 0 ? ` { ${binds.join(", ")} }` : ""
      }${replies.length > 0 ? ` reply { ${replies.join(", ")} }` : ""}`,
    );
  }
  return items.length === 0 ? head : block(head, () => items);
}

function printDeployable(node: Deployable): string {
  // D-REALIZATION-AXES: `platform: <p>` may carry an optional `{ … }` block
  // holding the `persistence:` axis.  Print the block only when it is set
  // (bare `platform: dotnet` otherwise).
  const platformLine = `platform: ${enumOrString(node.platform ?? "", PLATFORM_KEYWORDS)}`;
  const persistence = node.persistence;
  const items: string[] = [
    persistence ? block(platformLine, () => [`persistence: ${persistence}`]) : platformLine,
  ];
  if (node.contextRefs.length > 0) {
    items.push(`contexts: [${node.contextRefs.map((r) => r.$refText).join(", ")}]`);
  }
  if (node.dataSourceRefs.length > 0) {
    items.push(`dataSources: [${node.dataSourceRefs.map((r) => r.$refText).join(", ")}]`);
  }
  if (node.adapters.length > 0) {
    items.push(`adapters: [${node.adapters.map((r) => r.$refText).join(", ")}]`);
  }
  if (node.channelRefs.length > 0) {
    items.push(`channels: [${node.channelRefs.map((r) => r.$refText).join(", ")}]`);
  }
  if (node.origins.length > 0) {
    items.push(`origins: [${node.origins.map((o) => JSON.stringify(o)).join(", ")}]`);
  }
  if (node.gathers.length > 0) {
    const parts = node.gathers.map((g) => `${g.deployable.$refText} at ${quote(g.path)}`);
    items.push(`gathers: [${parts.join(", ")}]`);
  }
  if (node.apps.length > 0) {
    items.push(
      block("apps", () => node.apps.map((a) => `app ${a.part.$refText} label ${quote(a.label)}`)),
    );
  }
  if (node.targets) items.push(`targets: ${node.targets.$refText}`);
  if (node.hosts.length > 0) {
    items.push(`hosts: [${node.hosts.map((h) => h.$refText).join(", ")}]`);
  }
  if (node.servesNone) items.push("serves: none");
  else if (node.serves.length > 0) {
    items.push(`serves: [${node.serves.map((s) => s.$refText).join(", ")}]`);
  }
  if (node.uiSugar) {
    items.push(`ui: ${node.uiSugar.ref.$refText}`);
  } else if (node.uiCompose) {
    const binds = node.uiCompose.bindings.map((b) => `${b.name}: ${b.source.$refText}`);
    items.push(commaBlock(`ui: ${node.uiCompose.ref.$refText}`, () => binds));
  }
  if (node.port !== undefined) items.push(`port: ${node.port}`);
  if (node.auth) items.push(`auth: ${node.auth}`);
  if (node.tenant?.claim) items.push(`tenant: user.${node.tenant.claim.$refText}`);
  else if (node.tenant?.via)
    items.push(`tenant: ${node.tenant.via} ${JSON.stringify(node.tenant.name ?? "")}`);
  if (node.design) items.push(`design: ${enumOrString(node.design, DESIGN_BAREWORDS)}`);
  return block(`deployable ${node.name}`, () => items);
}

function printTestE2E(node: TestE2E): string {
  const verifies = node.verifies ? ` verifies ${node.verifies.$refText}` : "";
  const header = `test e2e ${quote(node.name)} against ${node.deployable.$refText}${verifies}${printTestPrincipal(node.principal)}`;
  return block(header, () => node.body.map(printTestStatement));
}

// ---------------------------------------------------------------------------
// UI / pages
// ---------------------------------------------------------------------------

function printUi(node: Ui): string {
  return declBlock(`ui ${node.name}${printHeader(node.header)}`, () => [
    // `framework:` is a direct property of the `ui` node, not a member, so the
    // members-only walk below dropped it — a printed ui silently lost its
    // framework and reverted to the default on re-parse (so the LSP
    // "unfold macro" action could change which frontend a ui renders as).
    // Invisible until now because the examples that declare it explicitly are
    // rare: most bind the framework through the `deployable … ui: X` sugar.
    ...(node.framework ? [`framework: ${node.framework}`] : []),
    ...node.members.map(printStructural),
  ]);
}

/** `area <Name> { …pages / sub-areas… }` — members are Pages and nested
 *  Areas, each printed through the structural printer. */
function printArea(node: import("../generated/ast.js").Area): string {
  return declBlock(`area ${node.name}`, () => node.members.map(printStructural));
}

function printUiApiParam(node: UiApiParam): string {
  return `api ${node.name}: ${node.apiRef.$refText}`;
}

function printUiChannelParam(node: import("../generated/ast.js").UiChannelParam): string {
  return `channel ${node.name}: ${node.context}.${node.channel}`;
}

function printUiFunction(node: import("../generated/ast.js").UiFunction): string {
  const params = node.params.map(printParameter).join(", ");
  return `function ${node.name}(${params}): ${printTypeRef(node.returnType)} extern from ${quote(node.externPath)}`;
}

function printUiNotification(node: import("../generated/ast.js").UiNotification): string {
  return block(`on ${node.context.$refText}.${node.event.$refText}(${node.bind})`, () =>
    node.body.map(printStmt),
  );
}

function printUiReadModelUpdate(node: import("../generated/ast.js").UiReadModelUpdate): string {
  return block(`on ${node.source.$refText}.updated(${node.bind})`, () => node.body.map(printStmt));
}

function printPage(node: Page): string {
  const params = node.params.length > 0 ? `(${node.params.map(printParameter).join(", ")})` : "";
  // The menu metadata the scaffold macros synthesise has no source spelling
  // (`menu { … }` is a removed form), so an ejected page carries none.
  const written = node.props.filter((p) => !(p.$type === "PageMenuMeta" && !p.legacySpelling));
  return block(`page ${node.name}${params}`, () => written.map(printPageProp));
}

function printPageProp(node: PageProp): string {
  switch (node.$type) {
    case "RouteProp":
      return `route: ${quote(node.value)}`;
    case "TitleProp":
      return `title: ${printExpr(node.value)}`;
    case "RequiresProp":
      return `requires ${printExpr(node.expr)}`;
    case "BodyProp":
      return `body: ${printExpr(node.expr)}`;
    case "StateBlock":
      return printStateBlock(node);
    case "PageMenuMeta":
      return commaBlock("menu", () => node.entries.map((e) => `${e.name}: ${printExpr(e.value)}`));
    case "LayoutProp":
      return `layout: ${node.value}`;
    case "DescriptionProp":
      return `description: ${quote(node.value)}`;
    case "OgImageProp":
      return `ogImage: ${quote(node.value)}`;
    case "CanonicalProp":
      return `canonical: ${quote(node.value)}`;
    case "DerivedProp":
      return printDerivedProp(node);
    case "UseProp":
      return `use ${node.name} = ${printExpr(node.value)}`;
    case "ActionDecl":
      return printActionDecl(node);
    default: {
      const exhaustive: never = node;
      throw new Error(`printPageProp: unhandled ${(exhaustive as { $type: string }).$type}`);
    }
  }
}

function printComponentDecl(node: ComponentDecl): string {
  switch (node.$type) {
    case "DerivedProp":
      return printDerivedProp(node);
    case "ActionDecl":
      return printActionDecl(node);
    case "StateBlock":
      return printStateBlock(node);
    default:
      return unhandledMember("printComponentDecl", node);
  }
}

/** The arm every member sub-dispatch ends in: a union member with no `case`
 *  fails the typecheck (`never`), and throws by name if one reaches here. */
function unhandledMember(printer: string, node: never): never {
  throw new Error(`${printer}: unhandled node ${(node as { $type: string }).$type}`);
}

function printComponent(node: Component): string {
  const params = node.params.map(printParameter).join(", ");
  // An extern component declares no body — its rendering lives in a
  // hand-written module at the `from` path.
  if (node.extern) {
    const header = `component ${node.name}(${params}) extern from ${quote(node.externPath ?? "")}`;
    return block(header, () => node.decls.map(printComponentDecl));
  }
  const items = [
    ...node.decls.map(printComponentDecl),
    `body: ${node.body ? printExpr(node.body) : ""}`,
  ];
  return declBlock(`component ${node.name}(${params})`, () => items);
}

/** `store Name { state {…} action …(…) {…} }` — a shared client-side state
 *  container (named-actions-and-stores.md §3).  Its decls reuse the StateBlock
 *  / ActionDecl printers verbatim (same surface as a page/component body).
 *  The optional `persist: <lifetime>` clause (frontend-state-management.md
 *  §3.1) round-trips as a header modifier. */
function printStore(node: import("../generated/ast.js").Store): string {
  const persist = node.lifetime ? ` persist: ${node.lifetime}` : "";
  return declBlock(`store ${node.name}${persist}`, () => node.decls.map(printStoreDecl));
}

function printStoreDecl(d: import("../generated/ast.js").StoreDecl): string {
  switch (d.$type) {
    case "ActionDecl":
      return printActionDecl(d);
    case "StateBlock":
      return printStateBlock(d);
    default:
      return unhandledMember("printStoreDecl", d);
  }
}

function printStateBlock(node: StateBlock): string {
  return block("state", () =>
    node.fields.map((f) => {
      const init = f.init ? ` = ${printExpr(f.init)}` : "";
      return `${f.name}: ${printTypeRef(f.type)}${init}`;
    }),
  );
}

function printMenuBlock(node: MenuBlock): string {
  return block("menu", () => node.sections.map(printMenuSection));
}

function printMenuSection(node: MenuSection): string {
  if (node.links.length === 0) return `section ${quote(node.label)} {}`;
  return `section ${quote(node.label)} {\n${indent(node.links.map(printMenuLink).join(",\n"))}\n}`;
}

function printMenuLink(node: MenuLink): string {
  if (node.externalUrl) {
    return `link ${quote(node.externalLabel!)} -> ${quote(node.externalUrl)}`;
  }
  const head = `link ${node.page!.$refText}`;
  if (node.props.length === 0) return head;
  const props = node.props.map((p) => `${p.name}: ${printExpr(p.value)}`).join(", ");
  return `${head} { ${props} }`;
}

// ---------------------------------------------------------------------------
// Bounded context + domain members
// ---------------------------------------------------------------------------

function printBoundedContext(node: BoundedContext): string {
  return declBlock(
    `context ${node.name}${printHeader(node.header, appliedCapabilities(node))}`,
    () =>
      // a synthesized repository (no source text) is not part of the written model
      node.members
        .filter((m) => !(m.$type === "Repository" && !m.$cstNode))
        .filter((m) => !isAppliedCapability(m))
        .map((m) => printContextMember(m)),
  );
}

/** `capability <name> { <field|filter|stamp|precondition>… }`
 * (typed-capabilities.md) — a pure-mixin bundle.  Every body member
 * (`Property`/`FilterDecl`/`StampDecl`/`SavePrecondition`) is itself printable, so it reuses `printStructural`. */
function printCapability(node: import("../generated/ast.js").Capability): string {
  return declBlock(`capability ${node.name}`, () => node.members.map((m) => printStructural(m)));
}

/** `filter <expr>` — applies to its aggregate, or every aggregate at context scope. */
function printFilterDecl(node: import("../generated/ast.js").FilterDecl): string {
  return `filter ${printExpr(node.expr)}`;
}

/** `stamp <event>, … { ... }` */
function printStampDecl(node: import("../generated/ast.js").StampDecl): string {
  return block(`stamp ${node.events.join(", ")}`, () =>
    (node.assignments ?? []).map((a) => printStmt(a as never)),
  );
}

/** `precondition <event>, … <expr> [else <Error>]` — a save-time precondition. */
function printSavePrecondition(node: import("../generated/ast.js").SavePrecondition): string {
  const orElse = node.error ? ` else ${node.error}` : "";
  return `precondition ${node.events.join(", ")} ${printExpr(node.expr)}${orElse}`;
}

/** `observe <event>, … [when <expr>] { ... }` — the observe lifecycle verb. */
function printObserveDecl(node: import("../generated/ast.js").ObserveDecl): string {
  const guard = node.guard ? ` when ${printExpr(node.guard)}` : "";
  const tags = node.tags.length > 0 ? `(${node.tags.join(", ")})` : "";
  return block(`observe ${node.events.join(", ")}${tags}${guard}`, () =>
    (node.body ?? []).map((st) => printStmt(st)),
  );
}

/** `implements <Cap>` (typed capability application) */
function printImplementsDecl(node: import("../generated/ast.js").ImplementsDecl): string {
  return `implements ${node.cap}`;
}

/** `seed [dataset] [raw] { <Agg> { … } … }` (database-seeding.md) */
function printSeed(node: import("../generated/ast.js").Seed): string {
  const dataset = node.dataset ? ` ${node.dataset}` : "";
  const raw = node.raw ? " raw" : "";
  return block(`seed${dataset}${raw}`, () =>
    node.rows.map(
      (r) => `${r.aggregate.$refText}${r.label ? ` ${r.label}` : ""} ${printExpr(r.value)}`,
    ),
  );
}

/** `policy <Name>? { allow <level> on <Aggregate> … read <Aggregate> requires <expr> }` (authorization.md §3;
 *  multi-tenancy — the read-reachability ladder) OR the function
 *  form `policy <Name>(<params>): bool = <expr>` (authorization — a
 *  named, requires-gated authorization predicate). */
function printPolicyDecl(node: import("../generated/ast.js").PolicyDecl): string {
  // Function form: carries a `returnType` (the read-ladder block has none).
  if (node.returnType) {
    const params = node.params.map(printParameter).join(", ");
    return `policy ${node.name}(${params}): ${printTypeRef(node.returnType)} = ${node.body ? printExpr(node.body) : ""}`;
  }
  const name = node.name ? ` ${node.name}` : "";
  return block(`policy${name}`, () =>
    (node.rules ?? []).map((r) => {
      if (r.gate) return `${r.effect} ${r.target} requires ${printExpr(r.gate)}`;
      const verb = r.verb ? `${r.verb} ` : "";
      if (r.effect === "deny") return `deny ${verb}on ${r.target}`;
      const when = r.when ? ` when ${printExpr(r.when)}` : "";
      if (r.level) {
        const row = r.row ? ` where ${printExpr(r.row)}` : "";
        const as = r.binding ? ` as ${r.binding}` : "";
        return `allow ${verb}${r.level} on ${r.target}${as}${when}${row}`;
      }
      const across = r.crossTenant ? "crossTenant " : "";
      if (r.row)
        return `allow ${across}${verb}on ${r.target} as ${r.binding} where ${printExpr(r.row)}`;
      return `allow ${across}${verb}on ${r.target}${when}`;
    }),
  );
}

function printContextMember(node: ContextMember): string {
  return printStructural(node);
}

/** The `published ` prefix a context declaration carries, or nothing. */
function publishedPrefix(node: { readonly published: boolean }): string {
  return node.published ? "published " : "";
}

function printEnumDecl(node: EnumDecl): string {
  return commaBlock(`${publishedPrefix(node)}enum ${node.name}`, () =>
    node.values.map((v) => v.name),
  );
}

function printValueObject(node: ValueObject): string {
  return declBlock(`${publishedPrefix(node)}valueObject ${node.name}`, () =>
    node.members.map(printStructural),
  );
}

function printAggregate(node: Aggregate): string {
  // Header modifiers in grammar order (ddd.langium `Aggregate`, M-T5.17
  // + the sort-by-meaning amendment):
  //   [abstract] aggregate <name> [extends <Base>]
  //   [persistedAs: …] [crossTenant] [audited] [with …]
  const abstract = node.isAbstract ? "abstract " : "";
  const ext = node.superType ? ` extends ${node.superType.$refText}` : "";
  // Enum-axis modifiers emit the canonical colon form (M-T5.17 finding #1),
  // matching every other enum-value pick in Loom (`type:`, `kind:`, `platform:`).
  const persistedAs = node.persistedAs ? ` persistedAs: ${node.persistedAs}` : "";
  // The removed `shape:` / `inheritanceUsing:` header spellings still print, so
  // a printed source keeps the error the validator raises on them.
  const shape = node.legacyShape ? ` shape: ${node.legacyShape}` : "";
  const inheritanceUsing = node.legacyInheritanceUsing
    ? ` inheritanceUsing: ${node.legacyInheritanceUsing}`
    : "";
  // `crossTenant` (multi-tenancy) is a realization modifier, so it
  // prints in the header region beside the enum axes rather than in the prefix
  // slot.  The group is order-independent; we emit it last for a stable,
  // diff-friendly canonical form.
  const crossTenant = node.crossTenant ? " crossTenant" : "";
  // `audited` — the aggregate-wide command-audit flag, same header region and
  // same category as `crossTenant` (participation in a compiler-owned facility).
  const audited = node.audited ? " audited" : "";
  return declBlock(
    `${abstract}aggregate ${node.name}${ext}${persistedAs}${shape}${inheritanceUsing}${crossTenant}${audited}${printLimits(node.limits)}${printHeader(node.header, appliedCapabilities(node))}`,
    () => node.members.filter((m) => !isAppliedCapability(m)).map(printStructural),
  );
}

/** The canonical header: one `is` list, then one `has` list, each word once,
 *  items in source order.  The removed `with` words print last, as written. */
/** A capability a macro applied to its host: an `ImplementsDecl` member with no
 *  source text (one the author wrote is the removed `implements` and prints as
 *  written). */
function isAppliedCapability(m: { $type: string; $cstNode?: unknown }): boolean {
  return m.$type === "ImplementsDecl" && !m.$cstNode;
}

/** The registry marker: only the `tenancy using <Registry>` block writes it, and
 *  an authored one is refused, so the printed text leaves it to the block. */
const BLOCK_WRITTEN_CAPABILITY = "tenantRegistry";

function appliedCapabilities(host: {
  members: readonly { $type: string; $cstNode?: unknown }[];
}): string[] {
  return host.members.flatMap((m) =>
    isAppliedCapability(m) &&
    "cap" in m &&
    typeof m.cap === "string" &&
    m.cap &&
    m.cap !== BLOCK_WRITTEN_CAPABILITY
      ? [m.cap]
      : [],
  );
}

function printHeader(
  header: import("../generated/ast.js").DeclHeader | undefined,
  appliedCaps: readonly string[] = [],
): string {
  const items = [
    ...wordedCalls(header).map((i) => ({ word: i.word, text: printMacroCall(i.call) })),
    // A capability a macro applied to its host reads as one more `is` item,
    // applied after the written ones.
    ...appliedCaps.map((text) => ({ word: "is" as const, text })),
  ];
  return items.length === 0 ? "" : ` ${renderHeader(items)}`;
}

function printMacroCall(c: import("../generated/ast.js").MacroCall): string {
  const args = c.registry ? [c.registry] : (c.args ?? []).map(printMacroArg);
  if (args.length === 0 && c.$cstNode?.text?.endsWith("()")) {
    return `${c.name}()`;
  }
  return args.length === 0 ? c.name : `${c.name}(${args.join(", ")})`;
}

function printMacroArg(a: import("../generated/ast.js").MacroArg): string {
  return `${a.name}: ${printMacroArgValue(a.value)}`;
}

function printMacroArgValue(v: import("../generated/ast.js").MacroArgValue): string {
  switch (v.$type) {
    case "MacroArgString":
      return quote(readArgString(v) ?? "");
    case "MacroArgBool":
      return readArgBoolLiteral(v) ?? "false";
    case "MacroArgInt":
      return String(readArgInt(v) ?? 0);
    case "MacroArgRef":
      return readArgRef(v) ?? "";
    case "MacroArgRefList":
      return `[${readArgRefs(v).join(", ")}]`;
  }
}

function printEntityPart(node: EntityPart): string {
  return declBlock(`entity ${node.name}`, () => node.members.map(printStructural));
}

function printEventDecl(node: EventDecl): string {
  const across = node.crossTenant ? " crossTenant" : "";
  return commaBlock(
    `${publishedPrefix(node)}event ${node.name}${across}${printHeader(node.header)}`,
    () => node.fields.map(printProperty),
  );
}

/** Payload family (`command`/`query`/`response`/`error` <Name> { … }) —
 *  same record shape as an event; the `kind` keyword carries the intent. */
function printPayloadDecl(node: import("../generated/ast.js").PayloadDecl): string {
  // Named union (P4): `payload Foo = A or B or C`.  Variant atoms only — the
  // record form falls through to the brace block below.
  if (node.variants.length > 0) {
    return `${publishedPrefix(node)}${node.kind} ${node.name} = ${node.variants.map(printTypeAtom).join(" or ")}`;
  }
  return commaBlock(`${publishedPrefix(node)}${node.kind} ${node.name}`, () =>
    node.fields.map(printProperty),
  );
}

/** `channel <Name> { carries: … delivery: … retention: … key: … }`
 *  (channels.md). */
function printChannel(node: import("../generated/ast.js").Channel): string {
  const items: string[] = [`carries: [${node.carries.map((c) => c.$refText).join(", ")}]`];
  if (node.delivery) items.push(`delivery: ${node.delivery}`);
  if (node.retention) items.push(`retention: ${node.retention}`);
  if (node.key) items.push(`key: ${node.key}`);
  return block(`channel ${node.name}`, () => items);
}

/** `channelSource <Name> { for: <channel> use: <storage> }` — binds a
 *  channel contract to a physical transport storage. */
function printChannelSource(node: import("../generated/ast.js").ChannelSource): string {
  const items: string[] = [`for: ${node.channel?.$refText ?? ""}`];
  if (node.use) items.push(`use: ${node.use.$refText}`);
  return block(`channelSource ${node.name}`, () => items);
}

function printTimerSource(node: import("../generated/ast.js").TimerSource): string {
  const items: string[] = [`for: ${node.event?.$refText ?? ""}`];
  // STRING props (cron / timezone) had their delimiters stripped by Langium —
  // re-quote on emission.  `every` is a DURATION token, printed verbatim.
  if (node.cron) items.push(`cron: ${JSON.stringify(node.cron)}`);
  if (node.every) items.push(`every: ${node.every}`);
  if (node.timezone) items.push(`in: ${JSON.stringify(node.timezone)}`);
  if (node.overlap) items.push(`overlap: allow`);
  return block(`timerSource ${node.name}`, () => items);
}

/** A repository declares no reads of its own, so it prints as its header. */
function printRepository(node: Repository): string {
  return `repository ${node.name} for ${node.aggregate.$refText}`;
}

/** ` ignoring *` / ` ignoring A, B` — the trailing filter-bypass clause shared
 *  by inline-read printing (named-filter-bypass.md §11).  Returns
 *  "" when the read bypasses nothing, so it spreads cleanly onto the tail. */
export function printIgnoringClause(node: { bypassAll?: boolean; bypass?: string[] }): string {
  if (node.bypassAll) return " ignoring *";
  return node.bypass && node.bypass.length > 0 ? ` ignoring ${node.bypass.join(", ")}` : "";
}

/** `criterion <Name>[(<params>)] of <T> = <expr>` — the single-line form
 *  round-trips both source variants (the `{ where: … }` block lowers to
 *  the same `body`). */
function printCriterion(node: import("../generated/ast.js").Criterion): string {
  const params = node.params.length > 0 ? `(${node.params.map(printParameter).join(", ")})` : "";
  const alias = node.alias ? ` as ${node.alias}` : "";
  return `criterion ${node.name}${params} of ${printTypeRef(node.target)}${alias} = ${printExpr(node.body)}`;
}

/** `domainService <Name> { operation … }` — a stateless container of
 *  non-mutating operations (domain-services.md). */
function printDomainService(node: import("../generated/ast.js").DomainService): string {
  // Operations and unit `test`s live in separate typed lists (grammar
  // `(operations | tests)*`); print operations first, then tests.  Source-order
  // interleaving isn't preserved (the AST doesn't retain it), but reparse is
  // stable — both spellings lower to the same two lists.
  return declBlock(`domainService ${node.name}`, () => [
    ...node.operations.map(printDomainServiceOperation),
    ...node.tests.map(printTestBlock),
  ]);
}

/** One `operation <name>(<params>)[: <ret>] { <stmts> }` of a domain
 *  service — statement-body only in v1 (no `=`-shorthand), no
 *  private/extern/audited/when modifiers. */
function printDomainServiceOperation(
  node: import("../generated/ast.js").DomainServiceOperation,
): string {
  const params = node.params.map(printParameter).join(", ");
  const ret = node.returnType ? `: ${printTypeRef(node.returnType)}` : "";
  return block(
    `${callableLead(node)}operation ${node.name}(${params})${ret}${callableSig(node)}${callableGates(node)}`,
    () => node.stmts.map(printStmt),
  );
}

/** `adapter <Name>(<settings>) for <Ctx>.<Port> { use: <storage> }`. */
function printAdapter(node: import("../generated/ast.js").Adapter): string {
  const params = node.params.length > 0 ? `(${node.params.map(printAdapterParam).join(", ")})` : "";
  const use = node.use ? ` { use: ${node.use.$refText} }` : "";
  return `adapter ${node.name}${params} for ${node.port.$refText}${use}`;
}

/** One adapter setting: `<name>: <type>[ secret]`. */
function printAdapterParam(node: import("../generated/ast.js").AdapterParam): string {
  return `${node.name}: ${printTypeRef(node.type)}${node.secret ? " secret" : ""}`;
}

/** `port <Name> { read … effect … }` — an outside system's operations
 *  (target-language.md §10). */
function printPortDecl(node: import("../generated/ast.js").PortDecl): string {
  return block(`port ${node.name}`, () => node.operations.map(printPortOperation));
}

/** One `read|effect <name>(<params>)[: <ret>]` of a port — no body. */
function printPortOperation(node: import("../generated/ast.js").PortOperation): string {
  const params = node.params.map(printParameter).join(", ");
  const ret = node.returnType ? `: ${printTypeRef(node.returnType)}` : "";
  return `${node.kind} ${node.name}(${params})${ret}`;
}

/** `retrieval <Name>[(<params>)] of <T>` — single-line `= <where>` when no
 *  `sort`/`loads`, otherwise the `{ where … sort: … loads: … }` block. */
function printRetrieval(node: import("../generated/ast.js").Retrieval): string {
  const params = node.params.length > 0 ? `(${node.params.map(printParameter).join(", ")})` : "";
  const head = `retrieval ${node.name}${params} of ${printTypeRef(node.target)}`;
  if (node.sort.length === 0 && node.loads.length === 0) {
    return `${head} = ${printExpr(node.where)}`;
  }
  const items: string[] = [`where ${printExpr(node.where)}`];
  if (node.sort.length > 0) {
    items.push(`sort: [${node.sort.map(printSortItem).join(", ")}]`);
  }
  if (node.loads.length > 0) {
    items.push(`loads: [${node.loads.map(printLoadPath).join(", ")}]`);
  }
  return block(head, () => items);
}

function printSortItem(node: import("../generated/ast.js").SortItem): string {
  const dir = node.direction ? ` ${node.direction}` : "";
  return `${printLoadPath(node.path)}${dir}`;
}

function printLoadPath(node: import("../generated/ast.js").LoadPath): string {
  return node.segments.map((s) => `${s.name}${s.collection ? "[]" : ""}`).join(".");
}

function printWorkflow(node: Workflow): string {
  // A2-S5f: members-only body, no header params.
  const es = node.eventSourced ? " persistedAs: eventLog" : "";
  let head = `workflow ${node.name}${es}`;
  if (node.transactional) {
    head += node.isolation ? ` transactional(${node.isolation})` : " transactional";
  }
  // The instance-read gate rides the header, after the modifiers and before the
  // body — the same position `projection … requires` prints in.
  if (node.gate) head += ` requires ${printExpr(node.gate)}`;
  return declBlock(head, () => node.members.map(printWorkflowMember));
}

function printWorkflowMember(m: Workflow["members"][number]): string {
  switch (m.$type) {
    case "WorkflowCreateDecl":
      return printWorkflowCreateDecl(m);
    case "OnDecl":
      return printOnDecl(m);
    case "Property":
      return printProperty(m);
    case "Apply":
      return printApply(m);
    case "FunctionDecl":
      return printFunctionDecl(m);
    default:
      return unhandledMember("printWorkflowMember", m);
  }
}

// `create [name](params) [by <expr>] { … }` workflow starter (workflow-and-applier.md A2-S5f).
function printWorkflowCreateDecl(node: import("../generated/ast.js").WorkflowCreateDecl): string {
  const name = node.name ? ` ${node.name}` : "";
  const params = node.params.map(printParameter).join(", ");
  const by = node.correlation ? ` by ${printExpr(node.correlation)}` : "";
  // The optional `: T` result sits after the signature modifiers, before `by`.
  const ret = node.returnType ? `: ${printTypeRef(node.returnType)}` : "";
  // Authorization gate (authorization.md §11.3) — after `by`, before the body;
  // the modifier slots bracket it exactly as the grammar orders them.
  return block(
    `${callableLead(node)}create${name}(${params})${ret}${callableSig(node)}${by}${callableGates(node)}`,
    () => node.body.map(printStmt),
  );
}

// `on(e: Event) [by <expr>] { … }` reactor member (workflow-and-applier.md A2).
function printOnDecl(node: OnDecl): string {
  const by = node.correlation ? ` by ${printExpr(node.correlation)}` : "";
  const head = `${callableLead(node)}on(${node.param}: ${node.event.$refText})${callableSig(node)}${by}${callableGates(node)}`;
  return block(head, () => node.body.map(printStmt));
}

function printProjectionMember(
  m: import("../generated/ast.js").Projection["members"][number],
): string {
  switch (m.$type) {
    case "ProjectionOn":
      return printProjectionOn(m);
    case "Property":
      return printProperty(m);
    default:
      return unhandledMember("printProjectionMember", m);
  }
}

// `projection <Name>[(params)] [keyed by <field>] { … }` read model
// (projection.md + read-path-architecture.md rev.13).  The body is the state
// fields + `on(e)` folds, then the optional query-time comprehension clauses
// (`from`/`where`/`join`/`order by`/`select`).
function printProjection(node: import("../generated/ast.js").Projection): string {
  const params = node.params.length > 0 ? `(${node.params.map(printParameter).join(", ")})` : "";
  const keyed = node.key ? ` keyed by ${node.key}` : "";
  const items: string[] = node.members.map(printProjectionMember);
  if (node.source) {
    items.push(`from ${node.source.$refText}${node.sourceAlias ? ` as ${node.sourceAlias}` : ""}`);
  }
  if (node.filter) items.push(`where ${printExpr(node.filter)}`);
  // `ignoring */A, B` — source-aggregate capability-filter bypass, printed in
  // grammar order (after `where`, before `join`).  Trim the leading space the
  // shared helper adds for the tail-append case.
  const ignoring = printIgnoringClause(node).trimStart();
  if (ignoring) items.push(ignoring);
  for (const j of node.joins) {
    items.push(`join ${j.aggregate.$refText} as ${j.alias} on ${printExpr(j.idRef)}`);
  }
  if (node.groupBys.length > 0) {
    items.push(`group by ${node.groupBys.map(printExpr).join(", ")}`);
  }
  if (node.selects.length > 0) {
    const sels = node.selects.map((s) => `${s.field} = ${printExpr(s.expr)}`).join(", ");
    items.push(`select ${sels}`);
  }
  // `requires <gate>` — the authorization gate rides the DECLARATION HEADER
  // (after `keyed by`), like every other gate in the language, so it prints
  // there rather than among the query clauses.
  const gate = node.gate ? ` requires ${printExpr(node.gate)}` : "";
  return declBlock(`projection ${node.name}${params}${keyed}${gate}`, () => items);
}

// `on(e: Event) [by <expr>] { … }` pure fold member of a projection.
function printProjectionOn(node: import("../generated/ast.js").ProjectionOn): string {
  const by = node.correlation ? ` by ${printExpr(node.correlation)}` : "";
  const head = `on(${node.param}: ${node.event.$refText})${by}`;
  return block(head, () => node.body.map(printStmt));
}

function printProperty(node: Property): string {
  const provenanced = `${node.provenanced ? " provenanced" : ""}${node.unchecked ? " unchecked" : ""}`;
  const sensitivity =
    node.sensitivity && node.sensitivity.tags.length > 0
      ? ` sensitive(${node.sensitivity.tags.join(", ")})${node.sensitivity.subject ? ` of ${node.sensitivity.subject}` : ""}`
      : "";
  const access = node.access ? ` ${node.access}` : "";
  // `= <expr>` default clause — grammar places it after the access modifier
  // and before `check` (ddd.langium Property rule), so the expression can't
  // greedily swallow a trailing modifier keyword.
  const def = node.default ? ` = ${printExpr(node.default)}` : "";
  const check = node.check
    ? ` check ${node.checkName ? `${node.checkName}: ` : ""}${printExpr(node.check)}`
    : "";
  // `mask unless <expr>` — the read mask, grammar-last (after `check`).
  const mask = node.maskUnless ? ` mask unless ${printExpr(node.maskUnless)}` : "";
  return `${node.name}: ${printTypeRef(node.type)}${provenanced}${sensitivity}${access}${def}${check}${mask}`;
}

function printContainment(node: Containment): string {
  return `contains ${node.name}: ${node.partType.$refText}${node.collection ? "[]" : ""}${node.optional ? "?" : ""}`;
}

function printDerivedProp(node: DerivedProp): string {
  return `derived ${node.name}: ${printTypeRef(node.type)} = ${printExpr(node.expr)}`;
}

/** `action <name>(<params>) { <stmts> }` — the named page/component event
 *  handler (named-actions-and-stores.md, Proposal A Stage 1).  Body prints
 *  through the shared statement printer, exactly like an operation body. */
function printActionDecl(node: ActionDecl): string {
  const params = node.params.map(printParameter).join(", ");
  return block(
    `${callableLead(node)}action ${node.name}(${params})${callableSig(node)}${callableGates(node)}`,
    () => node.stmts.map(printStmt),
  );
}

function printInvariant(node: Invariant): string {
  const priv = node.serverOnly ? "private " : "";
  const guard = node.guard ? ` when ${printExpr(node.guard)}` : "";
  const name = node.name ? `${node.name}: ` : "";
  return `${priv}invariant ${name}${printExpr(node.expr)}${guard}`;
}

function printUnique(node: import("../generated/ast.js").Unique): string {
  return `unique (${node.columns.join(", ")})${node.ignoring ? ` ignoring ${node.ignoring}` : ""}`;
}

// ---------------------------------------------------------------------------
// The shared callable modifier / clause surface (M-T5.21).
//
// Every callable site parses the SAME three grammar fragments
// (`CallableLeadModifiers` / `CallableSigModifiers` / `CallableGates`), so
// every printer re-emits the same header slots, in the same order: the
// modifiers after the return type, then the gates.  These three helpers are
// that order, stated once.
//
// This matters beyond tidiness: a printer that DROPPED one of the new slots
// would turn source the legality table refuses into source it accepts —
// silently, on `unfold`, which promises the expansion "re-parses to a working
// program".  Printing the modifier keeps the refusal.
// ---------------------------------------------------------------------------

function callableLead(node: { private?: boolean }): string {
  return node.private ? "private " : "";
}

function callableSig(node: { extern?: boolean; audited?: boolean }): string {
  return `${node.extern ? " extern" : ""}${node.audited ? " audited" : ""}`;
}

function printLimits(limits: readonly import("../generated/ast.js").RateLimit[]): string {
  return limits
    .map(
      (l) =>
        ` rateLimited(${l.args.map((a) => `${a.name ? `${a.name}: ` : ""}${printExpr(a.value)}`).join(", ")})`,
    )
    .join("");
}

function callableGates(node: {
  gates: readonly import("../generated/ast.js").Expression[];
  when?: import("../generated/ast.js").Expression;
  limits: readonly import("../generated/ast.js").RateLimit[];
}): string {
  const gate = node.gates.map((g) => ` requires ${printExpr(g)}`).join("");
  const when = node.when ? ` when ${printExpr(node.when)}` : "";
  const limits = printLimits(node.limits);
  return `${gate}${when}${limits}`;
}

function printFunctionDecl(node: FunctionDecl): string {
  const params = node.params.map(printParameter).join(", ");
  const head = `${callableLead(node)}function ${node.name}(${params}): ${printTypeRef(node.returnType)}${callableSig(node)}${callableGates(node)}`;
  // Block form (domain-services.md rev. 4) prints as `head { stmts }`; the
  // expression form keeps the `= expr` single-line shape.
  if (node.body === undefined) {
    return block(head, () => node.block.map(printStmt));
  }
  return `${head} = ${printExpr(node.body)}`;
}

function printOperation(node: Operation): string {
  const params = node.params.map(printParameter).join(", ");
  // Exception-less `or`-union return (exception-less.md): `: X or NotFound`,
  // grammar-positioned after extern/audited; the authorization gate
  // (authorization.md §11.3) and the canCommand `when` gate (criterion.md use
  // site 2) follow it, before the body — all three through the shared
  // callable helpers above, which state that order once.
  const ret = node.returnType ? `: ${printTypeRef(node.returnType)}` : "";
  return block(
    `${callableLead(node)}operation ${node.name}(${params})${ret}${callableSig(node)}${callableGates(node)}`,
    () => node.body.map(printStmt),
  );
}

// `commandHandler name(params)[: T] [isolation(<level>)] [requires …] [extern] { … } | ;`
// application-layer context member (unfoldable-api-derivation.md, Layer 3).
// Return type is optional; the gates precede `extern`.  An `extern` handler is
// bodyless (`;`) — the impl is a scaffold-once user file the generated
// dispatch calls.
function printCommandHandler(node: import("../generated/ast.js").CommandHandler): string {
  const params = node.params.map(printParameter).join(", ");
  const ret = node.returnType ? `: ${printTypeRef(node.returnType)}` : "";
  const sig = callableSig(node);
  const level = node.isolation ? ` isolation(${node.isolation})` : "";
  const head = `${callableLead(node)}commandHandler ${node.name}(${params})${ret}${level}${callableGates(node)}${sig}`;
  return node.extern && node.body.length === 0
    ? `${head};`
    : block(head, () => node.body.map(printStmt));
}

// `queryHandler name(params): T [requires …] [extern] { … } | ;`
// application-layer context member (unfoldable-api-derivation.md, Layer 3).
// Return type is required.  An `extern` handler is bodyless (`;`).
function printQueryHandler(node: import("../generated/ast.js").QueryHandler): string {
  const params = node.params.map(printParameter).join(", ");
  const sig = callableSig(node);
  const head = `${callableLead(node)}queryHandler ${node.name}(${params}): ${printTypeRef(node.returnType)}${callableGates(node)}${sig}`;
  return node.extern && node.body.length === 0
    ? `${head};`
    : block(head, () => node.body.map(printStmt));
}

function printCreate(node: import("../generated/ast.js").Create): string {
  // Lifecycle factory.  Unnamed (`create(...)`) is the canonical creator;
  // a name is optional.  Parens are always present in the grammar.
  const name = node.name ? ` ${node.name}` : "";
  const params = node.params.map(printParameter).join(", ");
  return block(
    `${callableLead(node)}create${name}(${params})${callableSig(node)}${callableGates(node)}`,
    () => node.body.map(printStmt),
  );
}

function printDestroy(node: import("../generated/ast.js").Destroy): string {
  // Lifecycle terminator.  Both the name and the parameter list are
  // optional — the canonical hard delete reads `destroy { }`.
  const name = node.name ? ` ${node.name}` : "";
  const params = node.params.map(printParameter).join(", ");
  const paramClause = node.params.length > 0 || node.name ? `(${params})` : "";
  return block(
    `${callableLead(node)}destroy${name}${paramClause}${callableSig(node)}${callableGates(node)}`,
    () => node.body.map(printStmt),
  );
}

function printApply(node: import("../generated/ast.js").Apply): string {
  // `$refText` (not `.ref`) — the printer must work on detached / not-yet-linked
  // nodes (the round-trip harness re-parses without a workspace), and the source
  // reference text is exactly what we re-emit.
  return block(
    `${callableLead(node)}apply(${node.param}: ${node.event.$refText})${callableSig(node)}${callableGates(node)}`,
    () => node.body.map(printStmt),
  );
}

function printTestBlock(node: TestBlock): string {
  const forHead = node.target ? ` for ${node.target.$refText}` : "";
  const verifies = node.verifies ? ` verifies ${node.verifies.$refText}` : "";
  return block(
    `test ${quote(node.name)}${forHead}${verifies}${printTestPrincipal(node.principal)}`,
    () => node.body.map(printTestStatement),
  );
}

/** The ` as { claim: value, … }` principal clause of a test head, or "". */
function printTestPrincipal(node: TestPrincipal | undefined): string {
  if (!node) return "";
  const claims = node.claims.map((c) => `${c.name}: ${printExpr(c.value)}`).join(", ");
  return claims.length > 0 ? ` as { ${claims} }` : " as {}";
}

/** TestStatement adds `expect` (with a method matcher) over the ordinary
 *  Statement set. */
function printTestStatement(node: TestStatement): string {
  switch (node.$type) {
    case "ExpectStmt":
      return `expect ${printExpr(node.expr)}`;
    case "TestPrincipal":
      return printTestPrincipal(node).trimStart();
    case "TestTenantContext":
      return printTestTenantContext(node);
    case "TestFailSend": {
      const context = node.target.context ? `${node.target.context.$refText}.` : "";
      return `${node.verb} send ${context}${node.target.record}`;
    }
    case "TestAdvance":
      return `${node.verb} ${node.amount}`;
    default:
      // Every remaining member of `TestStatement` is an ordinary statement; a
      // member that is not fails this argument's type.
      return printStmt(node);
  }
}

/** A test body's `in { tenant: acme, reason: "…" }` operating-context line. */
function printTestTenantContext(node: TestTenantContext): string {
  const entries = node.entries.map((e) => `${e.key}: ${e.orgName ?? quote(e.text ?? "")}`);
  return `in { ${entries.join(", ")} }`;
}

// ---------------------------------------------------------------------------
// Traceability
// ---------------------------------------------------------------------------

function printMigration(node: import("../generated/ast.js").Migration): string {
  return block(`migration ${JSON.stringify(node.name)}`, () =>
    node.steps.map((s) => {
      if (s.$type === "TableRename")
        return s.fromContext !== undefined
          ? `${s.fromContext}.${s.fromTable} -> ${s.toContext}.${s.to}`
          : `${s.fromTable} -> ${s.to}`;
      if (s.$type === "SqlStep")
        return `sql ${s.placement ? `${s.placement} ` : ""}${JSON.stringify(s.sql)}`;
      if (s.$type === "ProjectionFill") {
        if (!s.source) return `${s.projection} ${s.emptyWord}`;
        const where = s.filter ? ` where ${printExpr(s.filter)}` : "";
        const selects = s.selects.map((x) => `${x.field} = ${printExpr(x.expr)}`).join(", ");
        return `${s.projection} := from ${s.source.$refText} as ${s.sourceAlias}${where} select ${selects}`;
      }
      // ColumnStep — a rename (`renamedTo`; the owner an aggregate, or an enum for
      // a value rename) or a backfill (`value`).
      return s.value !== undefined
        ? `${s.owner.$refText}.${s.field} := ${printExpr(s.value)}`
        : `${s.owner.$refText}.${s.field} -> ${s.renamedTo}`;
    }),
  );
}

function printLanguage(node: LanguageDecl): string {
  return block(`language ${node.name}`, () =>
    node.terms.map((t) =>
      block(`term ${t.name}`, () => t.props.map((p) => `${p.name}: ${printExpr(p.value)}`)),
    ),
  );
}

function printRequirement(node: Requirement): string {
  const parent = node.parent ? ` parent ${node.parent.$refText}` : "";
  return block(`requirement ${node.name}${parent}`, () =>
    node.props.map((p) => `${p.name}: ${printExpr(p.value)}`),
  );
}

function printSolution(node: Solution): string {
  const items: string[] = [];
  if (node.title !== undefined) items.push(`title: ${quote(node.title)}`);
  if (node.entitles.length > 0) {
    items.push(`entitles [${node.entitles.map((e) => e.$refText).join(", ")}]`);
  }
  return block(`solution ${node.name} for ${node.requirement.$refText}`, () => items);
}

function printTestCase(node: TestCase): string {
  const items: string[] = [];
  if (node.title !== undefined) items.push(`title: ${quote(node.title)}`);
  if (node.covers.length > 0) {
    items.push(`covers [${node.covers.map((c) => c.$refText).join(", ")}]`);
  }
  return block(`testCase ${node.name} verifies ${node.requirement.$refText}`, () => items);
}

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

function printParameter(node: Parameter): string {
  const base = `${node.name}: ${printTypeRef(node.type)}`;
  return node.default ? `${base} = ${printExpr(node.default)}` : base;
}
