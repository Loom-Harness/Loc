import * as path from "node:path";
import { AstUtils, type LangiumDocument, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { STDLIB_LAYOUT_COMPONENTS } from "../../src/generator/react/body-walker.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import { type Model, reflection } from "../../src/language/generated/ast.js";
import { repoRoot } from "../_helpers/examples.js";
import { extractErrors } from "../_helpers/parse.js";

// ---------------------------------------------------------------------------
// Conformance completeness guard for `examples/showcase.ddd`.
//
// `showcase.ddd` is the dedicated fixture meant to exercise EVERY language
// feature so the cross-generator harness has one system that touches the
// whole surface.  This guard measures coverage against two real registries:
//
//   1. Every concrete AST node kind  — `reflection.getAllTypes()` minus the
//      abstract union supertypes (which are never emitted as a `$type`).
//   2. Every React walker UI primitive — `STDLIB_LAYOUT_COMPONENTS`.
//
// HARD GATE (enabled).  The showcase now exercises every instantiable AST
// kind and every walker primitive, so missing coverage is a hard error — a
// new grammar rule / walker primitive must be added to showcase.ddd (or, if
// genuinely unreachable from `.ddd`, to ALLOWLIST with a reason).  The handful
// of unreachable kinds are allowlisted below.
// ---------------------------------------------------------------------------

const HARD_GATE = true;

const SHOWCASE = "examples/showcase.ddd";

/**
 * Abstract union supertypes in the grammar — declared as `X: A | B | ...`,
 * never instantiated, so they never appear as a concrete `node.$type`.
 * They must be excluded from the "every kind appears" check or it can never
 * pass.
 *
 * DERIVED, not hand-maintained: a type is an abstract supertype iff
 * `reflection.getAllSubTypes(t)` lists a member other than `t` itself (the
 * call always includes `t`).  The previous hand-list rotted — it was missing
 * 11 real unions (ConfigValue, ConnectionSource, AuthConfigValue,
 * MacroArgValue, StoreDecl, AreaMember, CapabilityMember, WorkflowMember,
 * LayoutSlot, ViewSource, PostfixSuffix), so those were "required" yet can
 * never appear as a concrete `$type`, making HARD_GATE permanently
 * unreachable (BUG-002).  Deriving it means new grammar unions are excluded
 * automatically.
 */
function abstractSupertypes(): Set<string> {
  const s = new Set<string>();
  for (const t of reflection.getAllTypes()) {
    if (reflection.getAllSubTypes(t).some((x) => x !== t)) s.add(t);
  }
  return s;
}

/**
 * Reference-only concrete interfaces that the parser never emits as a `$type`
 * (they exist solely as cross-reference / property types, and reflection
 * exposes no subtypes for them so the derivation above can't catch them).
 * Kept as a tiny explicit residual.
 */
const REFERENCE_ONLY = new Set<string>(["LValue", "NamedType"]);

const UNION_SUPERTYPES = new Set<string>([...abstractSupertypes(), ...REFERENCE_ONLY]);

/**
 * Concrete AST kinds intentionally excluded from the coverage requirement —
 * legacy/deprecated forms or kinds mutually exclusive with one already
 * present.  Each entry needs a justifying comment.  Seeded empty; populated
 * as the first guard runs reveal genuinely uncoverable kinds.
 */
const ALLOWLIST = new Set<string>([
  // A `frame:` clause is rendered by React with the shadcn pack only; every
  // other frontend is frozen and refuses it (`loom.target-frozen-unsupported`),
  // and `frontend-showcase-render.test.ts` renders this fixture through all of
  // them.  Covered by `test/language/validation/frame.test.ts` and the
  // `frame-ui` behavioral fixture.
  // `implements <Cap>` is a removed spelling of `is <Cap>`, refused by
  // `loom.removed-implements`; a macro-applied capability carries no source text.
  "ImplementsDecl",
  // The initial fill of a folded projection, and showcase.ddd holds no folded
  // projection.  Covered by `test/language-corpus/surface/migration.ddd`,
  // `test/system/migration-projection-fill.test.ts` and the migration-evolution
  // e2e.  Draining it: #8011.
  "ProjectionFill",
  // The removed `layout` and `menu { }` forms parse only to be refused
  // (`loom.removed-layout`, `loom.removed-menu`), so showcase.ddd never parses
  // their nodes (#7674).
  "Layout",
  "LayoutMainSlot",
  "LayoutNamedSlot",
  "LayoutProp",
  "MenuBlock",
  "MenuLink",
  "MenuLinkProp",
  "MenuSection",
  // A binding's per-aggregate `shape: { … }` / `inheritanceUsing: { … }` map
  // entries move a table layout, which no conformance probe observes.  Covered by
  // `test/language/validation/resource-layout.test.ts` and the persistence
  // corpus fixtures.
  "ShapeEntry",
  "LayoutEntry",
  "SubframeClause",
  // The menu entries a scaffolded page carries for the generated shell's
  // sidebar.  The showcase's scaffolded ui is React/shadcn, whose written frame
  // replaces them.  Covered by `test/generator/_frontend/nav-labels.test.ts`.
  "PageMenuMeta",
  "MenuMetaEntry",
  // `StepStmt` is refused (`loom.workflow-steps-later-version`), so no showcase
  // can carry it.
  "StepStmt",
  // The removed ui `channel` parameter parses only to be refused
  // (`loom.removed-ui-channel`), and so does its `api` one
  // (`loom.removed-ui-api-param`).
  "UiApiParam",
  "UiChannelParam",
  // `as tenant o { … }` is the removed spelling of the `with` block: it parses
  // only so the error lands on the keyword, and a model that writes it is
  // refused (`loom.removed-as-tenant`), so showcase.ddd cannot.
  "AsTenantStmt",
  // A deployable's `tenant:` source and a test's `in { tenant }` line name a tenant
  // of a tenant registry, which showcase.ddd does not declare; the corpus
  // fixtures tenant-source.ddd and tenant-source-path.ddd and their wire
  // goldens exercise them on node.
  "TenantSource",
  "TestTenantContext",
  "TestInEntry",
  // `advance <duration>` renders on the live targets only, and showcase.ddd
  // replays its suite on frozen backends too; the corpus fixture test-clock.ddd
  // and its wire golden exercise it on node.
  "TestAdvance",
  // `fail send`, the same way (corpus fixture test-delivery.ddd).
  "TestFailSend",
  // `with currentTenant = x { … }` needs `tenancy by` too; the corpus
  // fixture tenant-with.ddd and its wire golden exercise it on node.
  "WithStmt",
  // No stdlib macro declares an `int` parameter, and macros cannot be defined
  // in `.ddd` source — so this macro-argument kind is unreachable from ANY
  // `.ddd` fixture.  Unreachable by construction, not a coverage gap.
  // (`MacroArgString` left this list when showcase.ddd gained
  // `getHandler(of: …, key: "…")`.)
  "MacroArgInt",
  // showcase.ddd is the single-file cross-generator conformance fixture; an
  // `import` would make it a multi-file project (a second partial file in
  // examples/ that standalone-generate matrices would choke on, plus the
  // isolated `build([showcase])` here wouldn't resolve it). Multi-file imports
  // are covered by web/src/examples/multifile-*.ddd instead.
  "ImportStmt",
  // `tenancy by` is whole-system: it imposes the explicit-stance rule on EVERY
  // aggregate (loom.tenancy-stance-unmarked is an error) and AND-s a per-tenant
  // filter into every generated read — wiring it into showcase.ddd would
  // change the semantics of every conformance dimension rather than add one.
  // Tenancy is covered by its dedicated corpus fixtures
  // (test/fixtures/corpus/tenancy-owned.ddd + tenancy-filter.ddd) instead.
  // Tenancy-izing the showcase is a deliberate follow-up, not a drive-by
  // (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/multi-tenancy-implementation.md).
  "TenancyDecl",
  // The tenancy block names the registry of a `tenancy by` system, so it
  // waives for the same reason; the tenancy-block validation tests and the
  // tenancy corpus fixtures cover it.
  "TenancyBlock",
  "TenancyEntry",
  // Folded projections (materialized read models folded from events) now emit
  // on ALL FIVE backends — read-model row schema, migration, pure `on(e){…}`
  // fold handlers, and the `GET /projections/<name>` read controller (verified
  // by generation; per-backend tests under test/generator/*/*projection*).
  // They stay OUT of the shared showcase fixture, not because any backend
  // can't emit them, but because showcase feeds the STRICT cross-backend
  // OpenAPI-parity gate (conformance-parity, LOOM_E2E_STRICT_PARITY) plus every
  // frontend/backend build matrix: adding a projection's read-model + read
  // route to the ONE shared system would perturb every conformance dimension
  // (and risk parity drift on the new endpoints) rather than add one honestly.
  // Dedicated compile-tier coverage lives in test/fixtures/corpus/projection.ddd
  // (backends: ALL), the same isolation reason `TenancyDecl` uses above.
  "Projection",
  "ProjectionOn",
  // The query-time projection comprehension (read-path-architecture.md rev.13,
  // § "projection generalises") — `join <Agg> as <c> on <idRef>` follows and
  // `select <field> = <expr>` projections.  The query-time emit has since
  // landed on all five backends (node/python/elixir/java/dotnet), so it has
  // no per-backend gate.  Excluded from the shared showcase for the same
  // parity/blast-radius reason as folded `Projection` above.
  "ProjectionJoin",
  "ProjectionSelect",
  // `policy {}` (+ its `PolicyReadRule` rows) is the tenant policy block.  It
  // is NOT grammar-only — enrichment (`applyPolicyDenies`) turns a `deny` into
  // each aggregate's read / write filters, which every backend then emits; the
  // rows are validated by the `loom.policy-*` gates.  It only validates on a `tenancy
  // by` system with `tenantOwned` aggregates, so adding it to showcase.ddd would
  // require tenancy-izing the whole fixture — the same reason `TenancyDecl` is
  // excluded above.  Covered end-to-end across all five backends by
  // test/fixtures/corpus/tenancy-hierarchy.ddd (`allow local` / `deny write`),
  // plus test/ir/policy-levels.test.ts.
  "PolicyDecl",
  "PolicyReadRule",
  // The explicit application/transport layer (unfoldable-api-derivation.md) —
  // `commandHandler`/`queryHandler` context members and `route <M> <P> ->
  // Context.Handler` api bindings.  These now EMIT on all five backends: each
  // `src/generator/<backend>/explicit-handlers-emit.ts` renders the dispatch +
  // the `route` binding into per-backend HTTP routes, and an `extern` handler
  // scaffolds a user-owned impl once.  They stay out of the shared showcase for
  // the SAME strict-OpenAPI-parity / build-matrix blast-radius reason as
  // `Projection` above (a `route` adds a parity-checked endpoint to the one
  // shared system).  Dedicated compile-tier coverage on all five backends is
  // test/fixtures/corpus/extern-handlers.ddd (backends: ALL).
  //
  // `QueryHandler`, `CommandHandler`, `Route` and `RecordRef` are covered by
  // synthesis: `api … from <Subdomain>` desugars to `routes` +
  // `handlers`, which write command/query handlers and explicit routes
  // into the expanded model this gate measures (macros run).  `HandlerRef` (the
  // `route … -> Ctx.Handler` form) is covered the same way.
  // The VALUE form of a variant `match` (`let t = match r { Order o => …, … }`).
  // Its showcase witness matched a union FIND's result, and union finds are
  // gone; the remaining union value in a domain body is an `or`-returning
  // operation's result bound by a sibling operation, which
  // `loom.vanilla-op-call-position` refuses on the elixir deployable this
  // fixture carries.  Authored instead by
  // test/language/validators/fixtures/stmt-placement-allowed.ddd (the
  // clause census's witness).
  "VariantArm",
  // The `if <cond> { … } else { … }` STATEMENT (M-FT.11).  It renders on all
  // five backends, so nothing keeps it out of showcase.ddd any more; it is not
  // authored there yet.  Corpus coverage instead: `if-branch-shapes.ddd` reaches
  // every shape on all five backends (compile + behavioural legs), and
  // `examples/banking.ddd` hand-authors the statement (and `??`).  Authoring one
  // into showcase.ddd deletes this entry — the ratchet below fails on a stale
  // entry, so it cannot be forgotten.
  "IfStmt",
  // A storage `connection:` clause parses but no emitter reads it, so any
  // model that writes it is refused (`loom.reserved-not-emitted`, an error).
  // Parse coverage lives in
  // test/language/parsing/storage-instance-connection.test.ts.  Remove the
  // connection entries when the clause is wired.
  "EnvConnectionSource",
  "LiteralConnectionSource",
  "SecretConnectionSource",
  "ServiceConnectionSource",
  // A permission query (`can o.op(args)`).  It lowers to the operation's own
  // gate expression, so it adds no node any target renders; covered on all
  // five backends by test/fixtures/corpus/can-permission-query.ddd.
  "CanExpr",
  // A `send` route's binding block (`{ payload: raw body }`).  It renders on
  // the reference backend only (a frozen one refuses it as
  // `loom.target-frozen-unsupported`), and showcase.ddd must generate on all
  // five; covered on node by test/fixtures/corpus/webhook-binding.ddd.
  "RouteBind",
  // A route's `reply { … }` block, for the same reason; covered on node by
  // test/fixtures/corpus/route-reply.ddd.
  "ReplyBind",
  // A `channelSource` is a warning (`loom.channelsource-unbound`) until a
  // deployable lists it under `channels:`, which provisions a broker and an
  // outbox relay — on one backend of the shared parity fixture that perturbs
  // every conformance dimension, the blast-radius reason `Projection` gives
  // above.  Covered by test/fixtures/corpus/channels-broker*.ddd and
  // examples/timers.ddd.
  "ChannelSource",
  // An `observe` member is refused on the frozen targets
  // (`loom.target-frozen-unsupported`), and showcase.ddd must generate on all
  // five; covered on node by test/fixtures/corpus/observe-write.ddd.
  "ObserveDecl",
  // A `port`, its operations and the `adapter` bound to it render on the
  // reference backend only (a frozen one refuses them as
  // `loom.target-frozen-unsupported`), and showcase.ddd must generate on all
  // five; covered on node by test/fixtures/corpus/ports.ddd.
  "PortDecl",
  "PortOperation",
  "Adapter",
  "AdapterParam",
  // A `rateLimited` clause renders on the reference backend only, likewise;
  // covered on node by test/fixtures/corpus/rate-limited.ddd.
  "RateLimit",
  // A ui's `on <Projection>.updated(k)` listener is refused on the frozen
  // targets (`loom.target-frozen-unsupported`), and showcase.ddd must generate
  // on all five; covered on node by test/behavioral/browser-backplane.ddd
  // (booted) and parsed in test/language-corpus/surface/frame.ddd.
  "UiReadModelUpdate",
]);

async function buildShowcase(): Promise<LangiumDocument<Model>> {
  const services = createDddServices(NodeFileSystem);
  const doc = await services.shared.workspace.LangiumDocuments.getOrCreateDocument(
    URI.file(path.join(repoRoot, SHOWCASE)),
  );
  await services.shared.workspace.DocumentBuilder.build([doc], { validation: true });
  return doc as LangiumDocument<Model>;
}

/** Names of every walker primitive / component invoked anywhere in the model.
 *  A UI element invocation (`Avatar { "P" }`, `Tabs { … }`) parses as a
 *  `BuilderCall` whose `type` IS the primitive name — that is what the walker
 *  dispatches on, so coverage must read `BuilderCall.type`.  (We also collect
 *  every `name` string for decls/components referenced by bare name.)  An
 *  earlier version collected only `node.name`, which `BuilderCall` does not
 *  carry — so it reported every primitive as uncovered even when used. */
function invokedNames(model: Model): Set<string> {
  const names = new Set<string>();
  for (const node of AstUtils.streamAst(model)) {
    const n = node as { $type: string; name?: unknown; type?: unknown };
    if (n.$type === "BuilderCall" && typeof n.type === "string") names.add(n.type);
    if (typeof n.name === "string") names.add(n.name);
  }
  return names;
}

/** Walker primitives that are React-only today, so they must NOT appear in
 *  `showcase.ddd` — which feeds the cross-frontend render matrix
 *  (`frontend-showcase-render.test.ts`) that drives the SAME source through
 *  Vue / Svelte / Angular. A React-only primitive there would fail-fast on a
 *  missing pack template. Excluded from the walker-primitive coverage gate
 *  until it's backfilled across the other frontends and can join the shared
 *  fixture.
 *
 *  `ProvenanceInfo` — the provenance "?" disclosure — now renders on ALL SIX
 *  frontends (React/Vue/Svelte/Angular/Feliz off the JSON wire, HEEx off the
 *  server-side struct; M-T1.19 landed). It stays out of the shared showcase
 *  fixture for a different reason: putting a `provenanced` field in
 *  `showcase.ddd` would add the provenance runtime to every cross-backend
 *  deployable (perturbing every conformance dimension, like
 *  `TenancyDecl`/`Projection`). It's covered by its own fixtures instead
 *  (`examples/provenance.ddd` + `web/src/examples/provenance-system.ddd` +
 *  the cross-target render gate `provenance-info-cross-target.test.ts`).
 *
 *  `Timeline` — the entity audit trail (docs/audit.md) — is out for the SAME
 *  reason, one step removed: it is only meaningful over an `audited` aggregate,
 *  and marking one `audited` in `showcase.ddd` would add the audit runtime
 *  (the `audit_records` table plus a transactional insert on every public
 *  command) to every cross-backend deployable — perturbing exactly the
 *  conformance dimensions `provenanced` does.  Covered instead by
 *  `test/generator/_walker/timeline-cross-target.test.ts`, which renders it
 *  through React/Vue/Svelte/Angular AND HEEx, and by the `audit-history`
 *  corpus fixture on the backend side.  (Feliz and Flutter fall through to a
 *  visible comment for now — the `renderTimeline` WalkerTarget seam is where
 *  they fork when they port it.) */
const SHOWCASE_EXCLUDED_PRIMITIVES: ReadonlySet<string> = new Set([
  "ProvenanceInfo",
  "Timeline",
  // DataGrid — excluded for the same reason as `ProvenanceInfo` above, not the
  // staged-pack-rollout one an earlier revision of this comment gave.
  //
  // `showcase.ddd` is a CROSS-FRONTEND fixture: `frontend-showcase-render.test.ts`
  // renders its `Console` ui through every frontend including **Feliz**, and the
  // python/dotnet fullstack tests embed the built bundle.  DataGrid ships on the
  // four JS frontends only — Feliz and Flutter emit F# and Dart through their own
  // toolchains with no TanStack adapter, and HEEx has no client row model — so
  // putting one here breaks the fixture for the three targets that legitimately
  // don't have it.  (Verified: adding it turned `feliz:Console renders cleanly`
  // plus five python-fullstack cases red.)
  //
  // It is well covered elsewhere: a per-frontend generator suite
  // (`test/generator/{react,vue,svelte,angular}/data-grid.test.ts`), the
  // cross-pack `data-grid-packs.test.ts`, and real-toolchain verification of
  // generated projects (`tsc` / `vue-tsc` / `svelte-check` / `ng build`).  And
  // `primitive-data-grid` IS required of all four JS formats via
  // `REQUIRED_PRIMITIVES`, so the pack-completeness half is enforced.
  //
  // Remove this entry if/when Feliz and Flutter gain a DataGrid.
  "DataGrid",
  // Chart (M-T1.3 Phase 4) — excluded for BOTH reasons at once.  It ships on
  // react + mantine@v9 only (`loom.target-unsupported#chart` staged rollout),
  // so the cross-frontend fixture can't carry one; and its `of:` requires a
  // readable GROUPED projection served by a backend, while `showcase.ddd`'s
  // `Console` ui is the frontend-only render-matrix fixture.  Covered by its
  // own suites instead (`test/generator/walker/walker-chart.test.ts`,
  // `test/ir/ui-chart-gates.test.ts`,
  // `test/generator/react/projection-read-grouped.test.ts`).  Remove when the
  // pack backfill lands and `primitive-chart` joins REQUIRED_PRIMITIVES.
  "Chart",
  // Dropdown — refused on every frontend (`loom.target-unsupported#dropdown`)
  // until each target's packs render the menu button, so the cross-frontend
  // fixture can't carry one.  Covered by `test/language/dropdown-shape.test.ts`
  // and the driven-primitive census.  Remove when every frontend renders it.
  "Dropdown",
  // Frame / Nav / NavSection / NavLink — the frame's primitives render on React
  // with the shadcn pack only; the cross-frontend fixture can't carry one.  Covered by
  // `test/language/validation/frame.test.ts` and the `frame-ui` behavioral
  // fixture.
  "Frame",
  "Subframe",
  "Nav",
  "NavSection",
  "NavLink",
  // InstanceView renders on React with the shadcn pack only.  Covered by the
  // driven-primitive census and the `instance-view-ui` behavioral fixture.
  "InstanceView",
  // OrgSwitch renders on React with the shadcn pack only, in a tenancy with a
  // membership.  Covered by `test/ir/tenant-switch.test.ts` and the `tenant-switch-ui`
  // behavioral fixture.
  "OrgSwitch",
]);

describe("conformance: showcase.ddd completeness", () => {
  it(`parses and validates ${SHOWCASE} with no errors`, async () => {
    const doc = await buildShowcase();
    const errors = extractErrors(doc.diagnostics);
    expect(errors, `validation errors in ${SHOWCASE}:\n${errors.join("\n")}`).toEqual([]);
  });

  // Langium validation (above) does not catch IR-level rules that
  // `generate system` enforces (extern-body shape, required create fields,
  // nullable finds in workflows, e2e target resolution).  Run the same
  // lower → enrich → validate pipeline the CLI runs so an ungenerable
  // fixture can't pass the guard.
  it(`lowers and IR-validates ${SHOWCASE} with no errors (generation gate)`, async () => {
    const doc = await buildShowcase();
    const loom = enrichLoomModel(lowerModel(doc.parseResult.value));
    const errors = validateLoomModel(loom)
      .filter((d) => d.severity === "error")
      .map((d) => `${d.source}: ${d.message}`);
    expect(errors, `IR-level errors in ${SHOWCASE} (these block \`generate system\`)`).toEqual([]);
  });

  it("reports AST-node-kind coverage", async () => {
    const doc = await buildShowcase();
    const model = doc.parseResult.value;

    const seen = new Set<string>([model.$type]);
    for (const node of AstUtils.streamAst(model)) seen.add(node.$type);

    const required = reflection
      .getAllTypes()
      .filter((t) => !UNION_SUPERTYPES.has(t) && !ALLOWLIST.has(t));
    const missing = required.filter((t) => !seen.has(t)).sort();

    if (missing.length > 0) {
      console.warn(
        `[showcase coverage] ${missing.length}/${required.length} AST kinds uncovered:\n  ` +
          missing.join("\n  "),
      );
    } else {
      console.info(`[showcase coverage] all ${required.length} AST kinds covered.`);
    }

    if (HARD_GATE) {
      expect(missing, "AST node kinds not exercised by showcase.ddd").toEqual([]);
    }
  });

  // The ALLOWLIST ratchets, like every other waiver in this repo: an entry
  // earns its place by being genuinely uncovered.  Without this, an entry
  // added for a real reason survives the fix that makes it wrong — the
  // showcase grows the construct, the waiver keeps saying it cannot, and the
  // next reader trusts a stale claim.  (`IfStmt` is the live example: it is
  // allowlisted only while elixir cannot render the statement, and M-T6.59
  // deleting that limit must delete the entry.)
  it("allowlisted AST kinds are genuinely absent from showcase.ddd", async () => {
    const doc = await buildShowcase();
    const seen = new Set<string>([doc.parseResult.value.$type]);
    for (const node of AstUtils.streamAst(doc.parseResult.value)) seen.add(node.$type);

    const stale = [...ALLOWLIST].filter((t) => seen.has(t)).sort();
    expect(
      stale,
      "ALLOWLIST entries that showcase.ddd now DOES exercise — delete each entry " +
        "(the waiver ratchets; a stale one is a false claim about the fixture).",
    ).toEqual([]);
  });

  it("reports walker-primitive coverage", async () => {
    const doc = await buildShowcase();
    const model = doc.parseResult.value;

    const used = invokedNames(model);
    const primitives = [...STDLIB_LAYOUT_COMPONENTS]
      .filter((p) => !SHOWCASE_EXCLUDED_PRIMITIVES.has(p))
      .sort();
    const missing = primitives.filter((p) => !used.has(p));

    if (missing.length > 0) {
      console.warn(
        `[showcase coverage] ${missing.length}/${primitives.length} walker primitives uncovered:\n  ` +
          missing.join("\n  "),
      );
    } else {
      console.info(`[showcase coverage] all ${primitives.length} walker primitives covered.`);
    }

    if (HARD_GATE) {
      expect(missing, "walker primitives not exercised by showcase.ddd").toEqual([]);
    }
  });
});
