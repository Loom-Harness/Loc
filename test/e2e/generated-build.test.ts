import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { modelOnBackend } from "../_helpers/backend-variant.js";
import { CORPUS_DEPLOYABLE, materializeCorpusFixture } from "../fixtures/corpus/harness.js";
import { generateBackendProjectAsync } from "./support/backend-project.js";
import { limiter, PARALLELISM, sh } from "./support/parallel.js";
import { sharedDependencies } from "./support/shared-deps.js";

// ---------------------------------------------------------------------------
// Generator regression test: emit each example, install deps, run
// `tsc --noEmit` (type-check only — tsup handles emit), then run
// `npm run build` to exercise the tsup bundle.  Catches generator
// drift that breaks generated TS without running the full docker
// e2e.
//
// Slow (~60s with cached node_modules) — opt-in via LOOM_TS_BUILD=1
// so `npm test` stays fast.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");

// The node layout is context-first (src/generator/typescript/layout.ts): a file
// lives under its context / api folder, so the harness looks a generated file
// up by its path suffix anywhere in the project instead of a fixed folder.
function genFiles(proj: string, rel: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "dist") continue;
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (f === path.join(proj, rel) || f.endsWith(`${path.sep}${rel}`)) out.push(f);
    }
  };
  walk(proj);
  return out;
}
const hasGen = (proj: string, rel: string): boolean => genFiles(proj, rel).length > 0;
const readGen = (proj: string, rel: string): string =>
  genFiles(proj, rel)
    .map((f) => fs.readFileSync(f, "utf8"))
    .join("\n");

const ENABLED = process.env.LOOM_TS_BUILD === "1";

// Cases run beside each other, PARALLELISM at a time, and share one install per
// dependency set.  A case's clock covers its wait for a slot, and a step's the
// other compiles running beside it.
const CASE_TIMEOUT = 1_800_000;
const STEP_TIMEOUT = 300_000;
const limit = limiter(PARALLELISM);
const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-deps-"));
const linkDependencies = sharedDependencies(workRoot);

function compileCase(name: string, body: () => Promise<void>): void {
  it.concurrent(
    name,
    async () => {
      // A compile that fails throws out of `body`.
      await expect(limit(body)).resolves.toBeUndefined();
    },
    CASE_TIMEOUT,
  );
}

describe.skipIf(!ENABLED)(
  "generated TS type-checks (tsc) AND bundles (tsup) under strict mode",
  () => {
    // The shared installs make this a large tree; give the delete room.
    afterAll(() => {
      fs.rmSync(workRoot, { recursive: true, force: true });
    }, 300_000);

    it.concurrent.each([
      "examples/sales.ddd",
      "examples/banking.ddd",
      "examples/inventory.ddd",
      "examples/roster.ddd",
      // crud lifecycle — the only example that emits a canonical
      // destroy, so this cell is what compiles the Hono DELETE route +
      // repo `delete()` paths.
      "examples/lifecycle.ddd",
      // Document-persistence path (`normalised(false)`): jsonb column +
      // JSON round-trip through `_create` (toDoc / fromDoc).
      "examples/document.ddd",
      // First-boot seeding (database-seeding.md): compiles host/seed.ts + the
      // host/boot.ts runSeeds wiring + the db:seed package.json script.
      "examples/seeding.ddd",
      // Value-object array (`Money[]`): the id-less child table + the repo
      // load/save round-trip (bulk-load → `new Money(...)`, delete + re-insert
      // with ordinal).
      "examples/value-collections.ddd",
      // In-process event dispatch (channels.md): a channel-carried event with
      // an `on(e: Event)` reactor + an event-triggered `create(e: Event) by`
      // starter — type-checks the generated `createInProcessDispatcher`, the
      // reactor/starter handlers, and the `createApp` in-process default.
      "test/fixtures/dispatch-sample.ddd",
      // Exception-less operation returns (exception-less.md, spike): an
      // `operation foo(): X or NotFound` emits a tagged-union domain method
      // signature + a route that captures the result and translates an
      // `error`-variant to an RFC-7807 ProblemDetails (404), a success to 200.
      // Compiles the inline tagged-union return type + the route translation.
      "test/e2e/fixtures/ts-build/operation-return.ddd",
      // A declared error with a field named like a member of the problem body,
      // `params` included, answered by a workflow's own route.
      "test/behavioral/start-from-elsewhere.ddd",
      // `ignoring <Cap>` / `ignoring *` filter-bypass (named-filter-bypass.md §11):
      // node honors a bypass by omitting the capability's predicate from the
      // Drizzle `and(...)` chain across repository finds + a view read. Pins that
      // the bypassed/`*`/normal read variants all type-check.
      "test/e2e/fixtures/ts-build/filter-bypass.ddd",
      // A routed paged read over `currentUser` (criterion, retrieval, a claim
      // as a criterion argument): the route binds the principal and passes it
      // to the paged find.
      "test/e2e/fixtures/ts-build/paged-principal.ddd",
      // money-inside-VO: Decimal/moneySchema imports key on the VO-registry-
      // aware deep money check (S9 follow-through) — pins the previously
      // ungated latent tsc break + the emitted field-wise VO equals().
      "test/e2e/fixtures/ts-build/money-vo.ddd",
      // Part-in-part nesting (Order → Shipment[] → Label[]): a nested part's
      // Drizzle FK + `parentId` brand target its DIRECT parent
      // (labels.shipment_id / ShipmentId), and the repository recursively saves
      // + hydrates the nested level (nested-parts-alignment Phase 2 — node).
      // Pins the previously-latent forward-ref (z.array(LabelResponse)) + the
      // Shipment._create({...labels}) type-check.
      "test/e2e/fixtures/ts-build/nested-parts.ddd",
      // F2: an `<Agg> id` / `datetime` LITERAL written in a `test` block, in
      // BOTH positions that take a declared type — an operation parameter and
      // a `create({ ... })` create-input field, required and optional.  The
      // emitted `<context>/*.test.ts` is inside this project's `tsc --noEmit`
      // (the generated tsconfig is `include: ["**/*.ts"]`), so this is the cell
      // that typechecks an EMITTED TEST FILE.  Nothing did before: the
      // behavioral tier transpiles the emitted tests through esbuild without
      // typechecking them, and vitest does not typecheck at all — so a raw
      // literal against a branded/`Date` signature ran green everywhere and
      // failed only in the user's own `npm run typecheck`.
      "test/e2e/fixtures/ts-build/typed-test-literals.ddd",
      // A subtype's seed row and `create` with fields of its base, and a projection
      // grouped by a column only the subtype fills.  esbuild drops the types, so the
      // behavioural run of the same model does not see these mistakes.
      "test/e2e/fixtures/ts-build/inherited-fields.ddd",
    ])(
      "%s — the node deployable type-checks + tsup-bundles",
      (example) =>
        limit(async () => {
          const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-"));
          try {
            const outDir = await generateBackendProjectAsync(repoRoot, example, "node", tmpDir);
            await linkDependencies(outDir);
            // Type-check (tsup is build-only with `dts: false`).
            await sh("npx tsc --noEmit", { cwd: outDir, timeout: STEP_TIMEOUT });
            // Build the production bundle.
            await sh("npm run build", { cwd: outDir, timeout: STEP_TIMEOUT });
            // Bundle exists where the Dockerfile expects it.
            expect(fs.existsSync(path.join(outDir, "dist", "index.js"))).toBe(true);
          } finally {
            try {
              fs.rmSync(tmpDir, { recursive: true, force: true });
            } catch {
              /* ignore */
            }
          }
        }),
      CASE_TIMEOUT,
    );

    // M-T1.3 Phase 0: a query-time projection whose `select` is a WHOLE-TABLE
    // AGGREGATION (`count` / `sum` / `avg` / `min` / `max`) pushes down to SQL
    // instead of loading rows.  System-mode only (query-time projection routes
    // emit under `generate system`).  This is the FIRST compile coverage of the
    // `select` clause anywhere in the repo — no `.ddd` used one before, which is
    // how the surface came to emit a free identifier for the operator name.
    compileCase(
      "system whole-table aggregation (node) — SQL push-down type-checks + bundles",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-agg-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/projection-aggregation.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/projection-aggregation.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          const routes = readGen(proj, "host/query-projections.ts");
          const store = readGen(proj, "host/query-projections.store.ts");
          // The aggregation is a SQL query, not a fold over materialised rows —
          // the whole point of the shape.  Pin both halves: the push-down itself,
          // and that neither the route nor its store reads rows to rehydrate.
          expect(store).toContain(".select({ orders: count()");
          expect(store).toContain("sum(schema.orders.total)");
          expect(routes + store).not.toContain("new OrderRepository(");
          // One row out, so the response is the row — not an array of one.
          expect(routes).toContain("const SalesTotalsResponse = SalesTotalsRow.openapi(");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
          await sh("npm run build", { cwd: proj, timeout: STEP_TIMEOUT });
          expect(fs.existsSync(path.join(proj, "dist", "index.js"))).toBe(true);
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // Explicit-handler 200 typing (M-T5.10): a `commandHandler`/`queryHandler`
    // returning a domain aggregate types its 200 as `<Agg>Response`, IMPORTED
    // from the aggregate's own routes file (the `http/views.ts` cross-file
    // pattern).  System-mode only (explicit routers emit under `generate
    // system`).  The gate proves that cross-file response-schema import resolves
    // + type-checks under strict tsc — the previously-untyped `z.unknown()` 200
    // exercised no such import, so nothing else compiles it.
    compileCase(
      "system explicit-handler return typing (node) — imported <Agg>Response 200 type-checks + bundles",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-eh-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/explicit-handler-return.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/explicit-handler-return.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          // Sanity: the explicit router imports the response schema cross-file.
          const router = readGen(proj, "sales-api/routes.ts");
          expect(router).toMatch(
            /import \{[^}]*\bOrderResponse\b[^}]*\} from "\.\/order\.schemas";/,
          );
          expect(router).toContain("schema: OrderResponse");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
          await sh("npm run build", { cwd: proj, timeout: STEP_TIMEOUT });
          expect(fs.existsSync(path.join(proj, "dist", "index.js"))).toBe(true);
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // Natural-key reads (D-REPO-KEY-LOOKUP): `Repo.getBy(sku: s)` /
    // `Repo.findBy(…)` emit one repository method per used tuple
    // (`getBySku`, `findByRegionAndName`, `getBySkuIgnoringAll`) and call it
    // from a workflow, both handler kinds and a domain service.
    compileCase(
      "system natural-key reads (node) — getBy/findBy methods type-check + bundle",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-kl-"));
        const model = modelOnBackend(
          "test/e2e/fixtures/elixir-vanilla-build/key-lookup.ddd",
          "node",
        );
        try {
          await sh(
            `node ${cli} scaffold ${model} -o ${outDir} && node ${cli} generate system ${model} -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          const repo = readGen(proj, "product.repository.ts");
          expect(repo).toContain("async getBySku(sku: string): Promise<LoadedProduct>");
          expect(repo).toContain("async findByRegionAndName(region: string, name: string)");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
          await sh("npm run build", { cwd: proj, timeout: STEP_TIMEOUT });
          expect(fs.existsSync(path.join(proj, "dist", "index.js"))).toBe(true);
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // OIDC turnkey auth (D-AUTH-OIDC, Phase 1): a system with an
    // `auth { oidc { … } }` block emits the generated jose-backed verifier
    // (platform/auth/oidc.ts) + the /auth/* handshake (platform/auth/handshake.ts) + the
    // host/boot.ts registerOidcVerifier wiring + the `jose` dep.  Generated via
    // `generate system` (auth files are system-mode only) and type-checked
    // against the real `jose` types — the gate that proves the emitted
    // verifier + handshake compile (content tests can't see a type error).
    // DEBT-02: a capability `filter` on NON-relational aggregates — `document`
    // (in-app over the rehydrated doc) + `embedded` (SQL where on the root
    // column).  System-mode only (the filter + shape live on a deployable), so it
    // type-checks the node project to prove both emitted read paths compile.
    compileCase(
      "system non-relational capability filter (document + embedded) — generated project type-checks + bundles",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-docfilter-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/document-filter.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/document-filter.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
          await sh("npm run build", { cwd: proj, timeout: STEP_TIMEOUT });
          expect(fs.existsSync(path.join(proj, "dist", "index.js"))).toBe(true);
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // Lifecycle stamping (capabilities.md) — `is auditable` on an
    // `auth: required` node deployable.  node-persist-time-auditing relocated
    // stamping into the drizzle `save()` (db/audit-stamp.ts): the upsert wraps
    // its insert values in `stampInsert` and conflict `set` in `stampUpdate`,
    // reading the principal from the ambient request context — so the domain
    // entity is pure (no `_stampOn*`) and the handler never stamps.  System-mode
    // only (the user block + auth/middleware.ts are system-level), so this gate
    // compiles the emitted helper + the stamped repository end-to-end.
    compileCase(
      "system lifecycle stamps (auditable + auth) — generated project type-checks + bundles",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-stamps-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/auditable-stamps.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/auditable-stamps.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          // Sanity: auth middleware was emitted (the principal source the persist
          // hook reads), the persist-time stamp helper was emitted, and the
          // domain entity is pure (no `_stampOn*` method).
          expect(hasGen(proj, "platform/auth/middleware.ts")).toBe(true);
          expect(hasGen(proj, "platform/audit-stamp.ts")).toBe(true);
          expect(readGen(proj, "order.ts")).not.toContain("_stampOnCreate");
          // Default-on versioning (M-T3.4) turns the audited save into the guarded
          // write: the create branch stamps via `stampInsertOrder({... version: 1})` and
          // the version-CAS update branch via `stampUpdateOrder({... version: expected + 1})`.
          {
            const repoSrc = readGen(proj, "order.repository.ts");
            expect(repoSrc).toContain("stampInsertOrder({");
            expect(repoSrc).toContain("stampUpdateOrder({");
          }
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
          await sh("npm run build", { cwd: proj, timeout: STEP_TIMEOUT });
          expect(fs.existsSync(path.join(proj, "dist", "index.js"))).toBe(true);
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // File primitive (M-T1.2 / M-T4.6 §5.3) — a `File` field on a node
    // deployable bound to a `localDisk` object store.  System-mode only
    // (storage / objectStore resource / endpoints are system-level).  Gates:
    // the `File` field serialises as the fixed FileRef object in the aggregate
    // Request/Response zod, stores as a JSONB column, hydrates back through the
    // FileRef cast, and the app-level `POST /files` + `GET /files/:key` routes
    // plus the emitted `localDisk` resource adapter type-check + bundle.
    compileCase(
      "system File field (localDisk objectStore) — upload/download routes type-check + bundle",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-file-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/file-field.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/file-field.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          // The localDisk resource adapter module was emitted with its bytes verbs.
          const adapterSrc = readGen(proj, "resources/localDisk.ts");
          expect(adapterSrc).toContain("docsFiles$putBytes");
          expect(adapterSrc).toContain("docsFiles$getBytes");
          // The global upload/download routes were mounted in createApp.
          const indexSrc = fs.readFileSync(path.join(proj, "host", "app.ts"), "utf8");
          expect(indexSrc).toContain('app.post("/api/files"');
          expect(indexSrc).toContain('app.get("/api/files/:key"');
          // The File field serialises as the fixed FileRef object in the aggregate
          // Response schema, and stores as a JSONB column.
          const routesSrc = readGen(proj, "attachment.schemas.ts");
          expect(routesSrc).toContain(
            "z.object({ url: z.string(), key: z.string(), contentType: z.string(), size: z.number().int(), name: z.string().optional() })",
          );
          expect(readGen(proj, "schema.ts")).toContain('jsonb("blob")');
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
          await sh("npm run build", { cwd: proj, timeout: STEP_TIMEOUT });
          expect(fs.existsSync(path.join(proj, "dist", "index.js"))).toBe(true);
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // M-T5.10 handler-param rewrite — the SCAFFOLDED explicit handlers take a
    // single `command`/`query` record param (`cmd.<field>`/`query.<field>`) and
    // reads declare a `<Agg>Response` return.  A Money-typed operation param
    // stresses the value-object wire-schema closure on the request-record path.
    // No corpus `.ddd` compiled a scaffolded record-param handler before, so
    // this closes a real tsc blind spot.
    compileCase(
      "system scaffolded explicit handlers (command/query record params) — type-checks + bundles",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-handlers-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/scaffold-handlers.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/scaffold-handlers.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          const router = readGen(proj, "sales-api/routes.ts");
          // Every scaffolded handler takes one record: the create handler's
          // command record binds from the body, and the get-by-id handler's query
          // record binds its `id` from the path.
          expect(router).toContain("const cmd = {");
          expect(router).toContain("const query = { id: Ids.OrderId(params.id) };");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
          await sh("npm run build", { cwd: proj, timeout: STEP_TIMEOUT });
          expect(fs.existsSync(path.join(proj, "dist", "index.js"))).toBe(true);
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // The "tech showcase" system (`examples/showcase.ddd`) exercises the whole
    // language surface; its `hono-api` deployable is the reference backend.
    // Mirrors the dotnet gate's showcase cell — this is what catches a
    // lowering-/renderer-level break (e.g. the union-find variant-match) that
    // the narrower fixtures never exercise (S3 of
    // https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/generated-code-ddd-review-2026-07.md).
    compileCase(
      "system showcase (hono) — multi-context backend type-checks + bundles",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-showcase-"));
        try {
          await sh(
            `node ${cli} scaffold examples/showcase.ddd -o ${outDir} && node ${cli} generate system examples/showcase.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
          await sh("npm run build", { cwd: proj, timeout: STEP_TIMEOUT });
          expect(fs.existsSync(path.join(proj, "dist", "index.js"))).toBe(true);
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    compileCase(
      "system OIDC auth (verifier + /auth/* handshake) — generated project type-checks + bundles",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-oidc-"));
        try {
          // Generated from the shared corpus fixture (one canonical auth-oidc across all backends).
          const src = materializeCorpusFixture("auth-oidc", "node", outDir);
          await sh(
            `node ${cli} scaffold ${src} -o ${outDir} && node ${cli} generate system ${src} -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, CORPUS_DEPLOYABLE);
          // Sanity: the OIDC files were actually emitted into this project.
          expect(hasGen(proj, "platform/auth/oidc.ts")).toBe(true);
          expect(hasGen(proj, "platform/auth/handshake.ts")).toBe(true);
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
          await sh("npm run build", { cwd: proj, timeout: STEP_TIMEOUT });
          expect(fs.existsSync(path.join(proj, "dist", "index.js"))).toBe(true);
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // React `auth: ui` guard (D-AUTH-OIDC, Phase 6): a react deployable with
    // `auth: ui` (target backend `auth: required`) emits the pack-agnostic
    // session client (src/auth/session.ts) + route guard
    // (src/auth/AuthGate.tsx), wraps <App/> in <AuthGate>, and sends
    // credentials.  Generated via `generate system` and the emitted `web/`
    // React project is type-checked against the real React / shadcn types.
    // DEBT-01: a principal-referencing (tenancy) capability filter
    // (`filter this.tenantId == currentUser.tenantId`) AND-ed into every root
    // read for the caller of the repository's `work`.  Generated via
    // `generate system` (the user block + auth/middleware.ts are system-level);
    // this gate compiles the emitted repository and its scope helper.
    compileCase(
      "system tenancy filter (principal capability filter) — generated project type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-tenancy-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/tenancy-filter.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/tenancy-filter.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          expect(hasGen(proj, "platform/auth/middleware.ts")).toBe(true);
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // A `tenantOwned` event-sourced aggregate (`stream-tenancy.ts`): the event
    // log's tenant metadata columns, the `<agg>StreamScope` helpers (the flat
    // floor), the stamped append and the stream-origin
    // dispatch all have to type-check against the drizzle schema.
    compileCase(
      "system tenantOwned event-sourced stream — generated project type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-es-tenant-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/es-tenant-owned.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/es-tenant-owned.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          expect(readGen(proj, "read-scopes.ts")).toContain("ledgerStreamScope");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // DEBT-24: a PRINCIPAL-referencing `criterion` reified into the
    // find/retrieval query-face.  The reified `<name>Criterion` fn is
    // module-scoped, so it takes the caller of the repository's `work` and reads
    // `currentUser.<field>` off it (`userOf(caller)`) — otherwise the fn names an
    // unbound `currentUser` and the repository fails `tsc`.  This cell is the
    // regression guard for that bug.
    compileCase(
      "system principal `criterion` in a find/retrieval — generated project type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-tenancy-retrieval-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/tenancy-retrieval.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/tenancy-retrieval.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          const repo = readGen(proj, "account.repository.ts");
          // The criterion fn compares with the caller it is given, and the read
          // hands it its own — no unbound `currentUser`.
          expect(repo).toContain("eq(schema.accounts.tenantId, userOf(caller).tenantId)");
          expect(repo).toContain("myTenantCriterion(this.#work.caller)");
          expect(repo).not.toMatch(/eq\(schema\.accounts\.tenantId, currentUser\./);
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // DEBT-02 Slice A: a PRINCIPAL-referencing capability filter on a
    // `shape: embedded` aggregate.  The embedded aggregate's root scalars are
    // real columns, so it reuses the relational-principal path — the embedded
    // repository reads every embedded root through `orderScope({ by: this.#work.caller })`,
    // whose `<context>/read-scopes.ts` helper compares the row's tenant with that
    // caller's.
    // Previously gated by `loom.context-filter-no-principal`.  Generated via
    // `generate system` (the user block + auth/middleware.ts are system-level);
    // this gate compiles the emitted embedded repository + the import.
    compileCase(
      "system embedded tenancy filter (principal filter on shape: embedded) — generated project type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-embtenancy-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/embedded-tenancy.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/embedded-tenancy.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          expect(hasGen(proj, "platform/auth/middleware.ts")).toBe(true);
          const repo = readGen(proj, "order.repository.ts");
          // The embedded repository reads through the scope helper, and the
          // helper carries the principal weave.
          expect(repo).toContain('import { orderScope } from "./read-scopes"');
          // Every read of an order carries the scope, for the repository's own caller.
          const reads = repo.split("\n").filter((l) => l.includes(".select().from(schema.orders)"));
          expect(reads.length).toBeGreaterThan(0);
          expect(reads.filter((l) => !l.includes("orderScope({ by: this.#work.caller })"))).toEqual(
            [],
          );
          const scopes = readGen(proj, "read-scopes.ts");
          expect(scopes).toContain("eq(schema.orders.tenantId, whose(use).tenantId)");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // DEBT-02 Slice B: a PRINCIPAL-referencing capability filter on a
    // `shape: document` aggregate.  The whole aggregate is one jsonb column, so
    // the principal can't be a static SQL predicate — each in-app document read
    // binds `const currentUser = userOf(this.#work.caller);` (fail-closed) and AND-s
    // the principal predicate over the rehydrated aggregate.  Previously gated by
    // `loom.context-filter-no-principal`.  Generated via `generate system` (the
    // user block + auth/middleware.ts are system-level); this gate compiles the
    // emitted document repository + the import.
    compileCase(
      "system document tenancy filter (principal filter on shape: document) — generated project type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-doctenancy-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/document-tenancy.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/document-tenancy.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          expect(hasGen(proj, "platform/auth/middleware.ts")).toBe(true);
          const repo = readGen(proj, "order.repository.ts");
          // The fail-closed principal weave is present in the document repository.
          expect(repo).toContain("const currentUser = userOf(this.#work.caller);");
          expect(repo).toContain("rec.tenantId === currentUser.tenantId");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    compileCase(
      "system react auth: ui guard — generated web project type-checks + builds",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-authui-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/auth-ui.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/auth-ui.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          // The react deployable is named `web` → its project lands under `web/`.
          const proj = path.join(outDir, "web");
          expect(fs.existsSync(path.join(proj, "src", "auth", "AuthGate.tsx"))).toBe(true);
          expect(fs.existsSync(path.join(proj, "src", "auth", "session.ts"))).toBe(true);
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    compileCase("a server with a sign-in and nothing else type-checks", async () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-sign-in-only-"));
      const fixture = "test/e2e/fixtures/ts-build/sign-in-only.ddd";
      try {
        await sh(`node ${cli} generate system ${fixture} -o ${outDir}`, { cwd: repoRoot });
        const proj = path.join(outDir, "ticker");
        await linkDependencies(proj);
        await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
      } finally {
        fs.rmSync(outDir, { recursive: true, force: true });
      }
    });

    // `currentUser` is null for a visitor on a public page, in every shell, frame,
    // form and handler: the emitted types say so, so an untested read fails here.
    compileCase("system with public pages under auth: ui — web and api type-check", async () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-public-pages-"));
      const fixture = "test/e2e/fixtures/ts-build/public-pages.ddd";
      try {
        await sh(
          `node ${cli} scaffold ${fixture} -o ${outDir} && node ${cli} generate system ${fixture} -o ${outDir}`,
          { cwd: repoRoot },
        );
        for (const name of ["web", "api"]) {
          const proj = path.join(outDir, name);
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        }
      } finally {
        fs.rmSync(outDir, { recursive: true, force: true });
      }
    });

    // Two backends each own the built-in `DeadLetter`; the frontend reads one of
    // them, and its dead-letter client must declare that backend's surface once.
    compileCase(
      "system react over one of two backends that both own DeadLetter — web project type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-deadletter-"));
        try {
          await sh(
            `node ${cli} generate system test/e2e/fixtures/ts-build/dead-letters-two-backends.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "web");
          expect(fs.existsSync(path.join(proj, "src", "api", "deadLetter.ts"))).toBe(true);
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          fs.rmSync(outDir, { recursive: true, force: true });
        }
      },
    );

    compileCase(
      "system react with a value object nested in a form row — web project type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-nested-rows-"));
        try {
          await sh(
            `node ${cli} generate system test/e2e/fixtures/ts-build/form-nested-rows.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "web");
          expect(fs.existsSync(path.join(proj, "src", "pages", "quotes", "detail.tsx"))).toBe(true);
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          fs.rmSync(outDir, { recursive: true, force: true });
        }
      },
    );

    compileCase(
      "system node with a typed client over another deployable's types — caller type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-api-types-"));
        try {
          await sh(
            `node ${cli} generate system test/e2e/fixtures/ts-build/api-client-callee-types.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "shipping-svc");
          expect(fs.existsSync(path.join(proj, "platform", "resources", "api-clients.ts"))).toBe(
            true,
          );
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          fs.rmSync(outDir, { recursive: true, force: true });
        }
      },
    );

    compileCase(
      "system react reading list projections by operation id — web project type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-projrows-"));
        try {
          await sh(
            `node ${cli} generate system test/e2e/fixtures/ts-build/projection-route-reads.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "web");
          expect(fs.existsSync(path.join(proj, "src", "api", "routes.ts"))).toBe(true);
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          fs.rmSync(outDir, { recursive: true, force: true });
        }
      },
    );

    compileCase(
      "system react with a store read in a frame region — web project type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-framestore-"));
        try {
          await sh(
            `node ${cli} generate system test/e2e/fixtures/ts-build/frame-store-read.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "web");
          expect(fs.existsSync(path.join(proj, "src", "stores", "cart.ts"))).toBe(true);
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          fs.rmSync(outDir, { recursive: true, force: true });
        }
      },
    );

    compileCase(
      "system react with optional ids off a workflow row and a value object — web project type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-optid-"));
        try {
          await sh(
            `node ${cli} generate system test/e2e/fixtures/ts-build/optional-id-links.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "web");
          expect(fs.existsSync(path.join(proj, "src", "pages", "holders", "detail.tsx"))).toBe(
            true,
          );
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          fs.rmSync(outDir, { recursive: true, force: true });
        }
      },
    );

    // One service on a redis, a rabbitmq and a kafka channel: the transports'
    // literal types differ per binding, which no single-broker model shows.
    compileCase("a deployable on three brokers — generated project type-checks", async () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-brokers-"));
      try {
        await sh(
          `node ${cli} generate system web/src/examples/broker-channels-system.ddd -o ${outDir}`,
          { cwd: repoRoot },
        );
        const proj = path.join(outDir, "admin");
        await linkDependencies(proj);
        await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
      } finally {
        fs.rmSync(outDir, { recursive: true, force: true });
      }
    });

    // Event sourcing (appliers A2): a `persistedAs: eventLog` aggregate emits
    // the `<agg>_events` stream table, the `_apply`/`_fromEvents` fold, the
    // record-and-fold `emit`, the shell-+emit-body `create` factory, and the
    // append/fold repository.  Generated via `generate system` (the ES storage
    // validator requires a Hono host).  The discriminated-union push/apply is
    // the type-sensitive part this gate compiles.
    compileCase(
      "system event sourcing (eventLog + appliers + create) — generated project type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-es-"));
        try {
          await sh(
            `node ${cli} scaffold examples/event-sourcing.ddd -o ${outDir} && node ${cli} generate system examples/event-sourcing.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          // Sanity: the per-context event-log table + the fold rehydrator made it
          // out (context `Accounts` → the shared `accounts_events` stream).
          expect(readGen(proj, "schema.ts")).toContain("accounts_events");
          expect(readGen(proj, "account.ts")).toContain("_fromEvents");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // Event-sourced WORKFLOW (workflow-and-applier.md A2-S5b): the saga folds
    // its own emitted events into state via apply(...) and persists as an
    // append-only `<wf>_events` stream — no mutable correlation-state row.
    // Compiles the fold helpers (state type / fold / apply / load / append) and
    // the fold-load / append-own-events dispatch handlers.  `generate system`
    // (channels + the ES-workflow storage validator require a Hono host).
    compileCase(
      "system event-sourced workflow (stream + fold + apply dispatch) — generated project type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-eswf-"));
        try {
          // Generated from the shared corpus fixture.
          const src = materializeCorpusFixture("eventsourced-workflow", "node", outDir);
          await sh(
            `node ${cli} scaffold ${src} -o ${outDir} && node ${cli} generate system ${src} -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, CORPUS_DEPLOYABLE);
          // Sanity: the workflow event stream + the fold made it out (not a state
          // table).  The ES workflow shares the per-context `<ctx>_events` log
          // (context `Fulfillment` → `fulfillment_events`), discriminated by
          // stream_type.
          const schema = readGen(proj, "schema.ts");
          expect(schema).toContain("fulfillment_events");
          const wf = readGen(proj, "host/workflows.store.ts");
          expect(wf).toContain("function foldOrderFulfillment");
          expect(wf).toContain("appendOrderFulfillmentEvents");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // Multi-context Acme ERP bundle (web/src/examples/erp): a single Hono
    // deployable (`core-api`) hosts five bounded contexts that share an ambient
    // kernel (root-level value objects + enums in sibling files), a TPH
    // aggregate hierarchy, `money` events, server-managed datetimes, a
    // declarative seed and per-aggregate domain `test` blocks.  This is the
    // real workspace whose generated project failed `tsc` with 76 errors; the
    // gate now type-checks AND bundles AND *runs* the generated domain tests so
    // a generator regression that breaks the emitted suite is caught here, not
    // only at hand-inspection time.
    compileCase(
      "system Acme ERP (multi-context Hono) — generated core-api type-checks, bundles, and its domain tests pass",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-erp-"));
        try {
          await sh(
            `node ${cli} scaffold web/src/examples/erp/main.ddd -o ${outDir} && node ${cli} generate system web/src/examples/erp/main.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          // The lone Hono deployable in the bundle is `core-api`.
          const proj = path.join(outDir, "core-api");
          expect(fs.existsSync(path.join(proj, "package.json")), "core-api project emitted").toBe(
            true,
          );
          // Sanity: it hosts the cross-file ambient Money VO + a generated test.
          expect(hasGen(proj, "salesOrder.test.ts")).toBe(true);
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
          await sh("npm run build", { cwd: proj, timeout: STEP_TIMEOUT });
          expect(fs.existsSync(path.join(proj, "dist", "index.js"))).toBe(true);
          // Run the generated per-aggregate domain `test` blocks (pure domain
          // logic — no DB).  These exercise the create-factory + value-object +
          // branded-id construction the emitter coerces.
          await sh("npx vitest run", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // D-REALIZATION-AXES Phase 5d: `persistence: mikroorm` is a SYSTEM-MODE
    // selection (the second node persistence backend alongside the default
    // drizzle).  Generate the SYSTEM and type-check + bundle the mikroorm
    // deployable's project — proving the generated MikroORM EntitySchema model /
    // repositories / config / connection wiring compile against @mikro-orm/*.
    compileCase(
      "system `persistence: mikroorm` (node) — entities + repositories type-check + bundle",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-mikro-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/mikroorm.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/mikroorm.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          // Sanity: mikroorm replaced the drizzle schema with the EntitySchema model.
          expect(hasGen(proj, "entities.ts")).toBe(true);
          expect(fs.existsSync(path.join(proj, "mikro-orm.config.ts"))).toBe(true);
          expect(hasGen(proj, "schema.ts")).toBe(false);
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
          await sh("npm run build", { cwd: proj, timeout: STEP_TIMEOUT });
          expect(fs.existsSync(path.join(proj, "dist", "index.js"))).toBe(true);
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // MikroORM event sourcing (appliers, MikroORM edition): a `persistence:
    // mikroorm` deployable hosting a `persistedAs: eventLog` aggregate emits the
    // EntityManager event store (read stream → fold, append on save) + the
    // `<agg>_events` EntitySchema, reusing the persistence-agnostic domain fold
    // + CQRS create chain.  Type-checks under tsc.
    compileCase(
      "system `persistence: mikroorm` + event sourcing — mikroorm event store type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-mikro-es-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/mikroorm-es.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/mikroorm-es.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          expect(readGen(proj, "entities.ts")).toContain("AccountsEventRow");
          expect(readGen(proj, "account.repository.ts")).toContain("_fromEvents");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // MikroORM ES + `Id[]` reference collections: an event-sourced aggregate
    // whose `apply(...)` bodies fold a reference collection in-memory from the
    // stream (no pivot table — ES has no state table).  Type-checks under tsc.
    compileCase(
      "system `persistence: mikroorm` + event sourcing + Id[] reference collection — folds in-memory, type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-mikro-es-assoc-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/mikroorm-es-assoc.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/mikroorm-es-assoc.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          const entities = readGen(proj, "entities.ts");
          // No pivot Row entity for the folded reference collection.
          expect(entities).not.toContain("SquadRosterRow");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // MikroORM ES + nested contained parts: an event-sourced aggregate whose
    // `apply(...)` bodies rebuild a nested containment tree in-memory from the
    // stream (no child tables — ES has no state table).  Type-checks under tsc.
    compileCase(
      "system `persistence: mikroorm` + event sourcing + nested parts — folds in-memory, type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-mikro-es-parts-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/mikroorm-es-parts.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/mikroorm-es-parts.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          const entities = readGen(proj, "entities.ts");
          // No relational child tables for the folded containment tree.
          expect(entities).not.toContain("BoxRow");
          expect(entities).not.toContain("ItemRow");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // MikroORM shape: embedded + `Id[]` reference collections: the reference
    // collection folds onto the root as a jsonb id-string array (no pivot
    // table), containments fold to their own jsonb columns, the queryable root
    // stays real columns, and the versioned (crud) save is the guarded CAS
    // write.  Type-checks under tsc.
    compileCase(
      "system `persistence: mikroorm` + shape: embedded + Id[] reference collection — folds, type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-mikro-emb-assoc-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/mikroorm-embedded-assoc.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/mikroorm-embedded-assoc.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          const entities = readGen(proj, "entities.ts");
          // No pivot Row entity — the reference collection folds onto the root.
          expect(entities).not.toContain("TeamRosterRow");
          expect(entities).toContain("roster!: string[];");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // MikroORM aggregate-inheritance (TPH sharedTable) + nested contained parts:
    // a concrete subtype whose contained part tree FKs the SHARED base row.  The
    // repository composes the inheritance `kind` scope with the containment
    // hydrate/diff-sync pass.  Type-checks under tsc.
    compileCase(
      "system `persistence: mikroorm` + aggregate inheritance + nested parts — composes, type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-mikro-inh-parts-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/mikroorm-inheritance-parts.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/mikroorm-inheritance-parts.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "api");
          const entities = readGen(proj, "entities.ts");
          // The concrete's contained parts get child tables even though it owns no
          // Row of its own under TPH (they FK the shared base row).
          expect(entities).toContain("export class ChargeRow");
          expect(entities).toContain("export class SplitRow");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );

    // Models whose node app no other compile tier builds.  They run without a type check
    // (`tsx`, `tsup`), so only `tsc` sees a route whose answer does not fit its schema, or
    // a stream typed after an event the model does not have.
    for (const model of [
      "test/language-corpus/surface/frame.ddd",
      "test/e2e/fixtures/ts-build/notices-only.ddd",
      "test/behavioral/browser-backplane.ddd",
      "test/behavioral/leaks/answer-records.ddd",
    ]) {
      compileCase(`node: the app of ${path.basename(model)} type-checks`, async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-node-app-"));
        try {
          await sh(
            `node ${cli} scaffold ${model} -o ${outDir} && node ${cli} generate system ${model} -o ${outDir}`,
            { cwd: repoRoot },
          );
          const apps = fs
            .readdirSync(outDir)
            .map((dir) => path.join(outDir, dir))
            .filter((dir) => fs.existsSync(path.join(dir, "host", "app.ts")));
          expect(apps.length).toBeGreaterThan(0);
          for (const app of apps) {
            await linkDependencies(app);
            await sh("npx tsc --noEmit -p .", { cwd: app, timeout: STEP_TIMEOUT });
          }
        } finally {
          fs.rmSync(outDir, { recursive: true, force: true });
        }
      });
    }

    // The browser suite beside a React app: its page objects and the spec that drives
    // them.  Playwright strips types, so only `tsc` sees a page object that asks for a
    // `Decimal` where the test types text.
    compileCase("react: the emitted browser suite type-checks", async () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-browser-suite-"));
      try {
        await sh(
          `node ${cli} generate system test/e2e/fixtures/ts-build/browser-suite.ddd -o ${outDir}`,
          { cwd: repoRoot },
        );
        const suite = path.join(outDir, "web", "e2e");
        expect(fs.readFileSync(path.join(suite, "BrowserSuite.ui.spec.ts"), "utf8")).toContain(
          'total: "12.50"',
        );
        await linkDependencies(path.join(outDir, "web"));
        await linkDependencies(suite);
        await sh("npx tsc --noEmit -p .", { cwd: suite, timeout: STEP_TIMEOUT });
      } finally {
        fs.rmSync(outDir, { recursive: true, force: true });
      }
    });

    // The emitted `e2e/` PROJECT — the vitest suite a `test e2e "…" against
    // <backend>` block lowers to, plus the `e2e/package.json` +
    // `e2e/tsconfig.json` emitted beside it by `src/system/index.ts`.  Every
    // other case in this file compiles a *deployable's* project; nothing
    // compiled this one, and it did not type-check for ANY system:
    //
    //   - the tsconfig declared `types: ["node", …]` while the manifest
    //     installed no `@types/node` → `TS2688: Cannot find type definition
    //     file for 'node'`;
    //   - `__post`/`__get` returned `Promise<unknown>`, so every emitted
    //     assertion that read a wire field off a response was a `TS18046:
    //     'x' is of type 'unknown'`.
    //
    // Runs the real `npx tsc --noEmit -p .` inside the emitted directory —
    // asserting on the constants' TEXT would not have caught the second half.
    compileCase(
      "system `test e2e` — the emitted e2e/ project installs and type-checks",
      async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tsc-e2eproj-"));
        try {
          await sh(
            `node ${cli} scaffold test/e2e/fixtures/ts-build/e2e-project.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/ts-build/e2e-project.ddd -o ${outDir}`,
            { cwd: repoRoot },
          );
          const proj = path.join(outDir, "e2e");
          // Sanity: the suite really does reach for the node globals its tsconfig
          // declares — which is why the manifest has to install their types.
          const suite = fs.readFileSync(path.join(proj, "E2EProject.e2e.test.ts"), "utf8");
          expect(suite).toContain("process.env.E2E_API_BASE");
          await linkDependencies(proj);
          await sh("npx tsc --noEmit -p .", { cwd: proj, timeout: STEP_TIMEOUT });
        } finally {
          try {
            fs.rmSync(outDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      },
    );
  },
);
