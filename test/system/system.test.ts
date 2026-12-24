import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../src/language/ddd-module.js";
import { dotnetFile } from "../_helpers/dotnet-layout.js";
import {
  generateSystemFiles,
  generateSystemFilesFromProject,
  generateSystemFilesOnBackends,
} from "../_helpers/generate.js";
import { pyFile } from "../_helpers/python-layout.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");

const filesFor = (file: string): Promise<Map<string, string>> =>
  generateSystemFilesFromProject(path.join(repoRoot, file));

const ACME = readFileSync(path.join(repoRoot, "examples/acme.ddd"), "utf8");

/** Acme's one backend `api` is .NET; its Hono twin is the same model with that
 *  backend on node, emitted under `catalog_web/`. */
const acmeOnNode = (): Promise<Map<string, string>> =>
  generateSystemFilesOnBackends(ACME, "api", { node: "catalogWeb" });

/** Three backends on one storage, each hosting its own context (a context
 *  belongs to exactly one deployable), plus a web frontend with no database. */
const SPLIT = `
system Split {
  subdomain Catalog { context Products has handlers { aggregate Product is optimisticallyConcurrent, has crud { sku: string } } }
  subdomain Sales { context Orders has handlers { aggregate Order is optimisticallyConcurrent, has crud { code: string } } }
  subdomain Pricing { context Prices has handlers { aggregate PriceList is optimisticallyConcurrent, has crud { name: string } } }
  api CatalogApi has routes(of: Catalog)
  api SalesApi has routes(of: Sales)
  api PricingApi has routes(of: Pricing)
  storage primarySql { type: postgres }
  resource productsState { for: Products, kind: state, use: primarySql }
  resource ordersState { for: Orders, kind: state, use: primarySql }
  resource pricesState { for: Prices, kind: state, use: primarySql }
  ui WebApp has scaffold(subdomains: [Sales], api: [SalesApi]) { api Sales: SalesApi }
  deployable api        { platform: dotnet contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }
  deployable catalogApi { platform: dotnet contexts: [Prices] dataSources: [pricesState] serves: PricingApi port: 8081 }
  deployable catalogWeb { platform: node contexts: [Products] dataSources: [productsState] serves: CatalogApi port: 3000 }
  deployable webApp     { platform: web design: mantine targets: api ui: WebApp { Sales: api } port: 3001 }
}
`;

describe("system / module / deployable", () => {
  it("parses examples/acme.ddd without errors", async () => {
    const services = createDddServices(NodeFileSystem);
    const doc = await services.shared.workspace.LangiumDocuments.getOrCreateDocument(
      URI.file(path.join(repoRoot, "examples/acme.ddd")),
    );
    await services.shared.workspace.DocumentBuilder.build([doc], {
      validation: true,
    });
    const errors = (doc.diagnostics ?? []).filter((d) => d.severity === 1);
    expect(errors).toEqual([]);
  });

  it("emits one project per deployable + docker-compose at the system root", async () => {
    const files = await generateSystemFilesOnBackends(ACME, "api", {
      dotnet: "api",
      node: "catalogWeb",
    });
    const keys = [...files.keys()];
    // Compose at the root.
    expect(keys).toContain("docker-compose.yml");
    // .NET deployable under api/, slug folder name: the solution, the host
    // project and its entry point.
    expect(keys).toContain("api/Api.slnx");
    expect(keys).toContain("api/Host/Host.csproj");
    expect(keys).toContain("api/Host/Program.cs");
    expect(keys).toContain("api/Dockerfile");
    // Hono deployable under catalog_web/ (camelCase deployable name
    // slugged for docker / filesystem use).
    expect(keys).toContain("catalog_web/package.json");
    expect(keys).toContain("catalog_web/host/index.ts");
    expect(keys).toContain("catalog_web/Dockerfile");
  });

  it("scopes each deployable to its declared modules", async () => {
    const split = await generateSystemFiles(SPLIT);
    // catalog_web (Hono, contexts: [Products]) sees Product but NOT Order.
    expect(split.has("catalog_web/products/product.ts")).toBe(true);
    expect(split.has("catalog_web/orders/order.ts")).toBe(false);
    // Acme's api (.NET, contexts: [Products, Orders, Customers]) sees both.
    const files = await filesFor("examples/acme.ddd");
    const apiFiles = [...files.keys()].filter((k) => k.startsWith("api/"));
    expect(apiFiles.some((k) => /Domain\/Products\/Product\.cs$/.test(k))).toBe(true);
    expect(apiFiles.some((k) => /Domain\/Orders\/Order\.cs$/.test(k))).toBe(true);
  });

  it("docker-compose.yml wires postgres + a healthcheck per deployable", async () => {
    const files = await generateSystemFiles(SPLIT);
    const compose = files.get("docker-compose.yml")!;
    expect(compose).toMatch(/image: postgres:18-alpine/);
    expect(compose).toMatch(/api:\s*\n\s*build: \.\/api/);
    expect(compose).toMatch(/catalog_web:\s*\n\s*build: \.\/catalog_web/);
    expect(compose).toMatch(/8080:8080/);
    expect(compose).toMatch(/3000:3000/);
    // Backend deployables hit /ready (DB-aware) so the service is
    // only `healthy` once the schema bootstrap can reach the DB —
    // dependents + smoke tests don't race the bootstrap.
    expect(compose).toMatch(/wget -qO- http:\/\/localhost:8080\/ready/);
    expect(compose).toMatch(/wget -qO- http:\/\/localhost:3000\/ready/);
  });

  // Wiring nothing in the fast tier boots.
  it("provisions one postgres database per backend deployable, even on one storage", async () => {
    const files = await generateSystemFiles(SPLIT);
    // Init script runs on first boot of an empty pgdata volume — and, being
    // idempotent, again on every `up` via the db-bootstrap one-shot (B-26).
    const init = files.get("db-init/00-create-databases.sql")!;
    for (const db of ["api", "catalog_api", "catalog_web"]) {
      expect(init).toContain(
        `SELECT 'CREATE DATABASE "${db}"' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${db}')\\gexec`,
      );
    }
    // The storage names the server, not a database; the frontend has none.
    for (const db of ["primary_sql", "web_app"]) {
      expect(init).not.toContain(`CREATE DATABASE "${db}"`);
    }
    // No bare (non-idempotent) CREATE DATABASE statement survives.
    expect(init).not.toMatch(/^CREATE DATABASE/m);
    const compose = files.get("docker-compose.yml")!;
    // Postgres mounts the init script.
    expect(compose).toMatch(/\.\/db-init:\/docker-entrypoint-initdb\.d:ro/);
    // Every deployable connects to its own database, and none waits on
    // another to migrate: each migrates its own at boot.
    expect(compose).toMatch(/Database=api;/);
    expect(compose).toMatch(/Database=catalog_api;/);
    expect(compose).toMatch(/postgres:postgres@db:5432\/catalog_web"/);
    const block = (svc: string): string =>
      compose.match(new RegExp(`\\n  ${svc}:\\n(?: {4}.*\\n)+`))![0];
    expect(block("catalog_api")).not.toMatch(/\n {4}depends_on:\n(?: {6}.*\n)*? {6}api:\n/);
    expect(block("catalog_web")).not.toMatch(/\n {4}depends_on:\n(?: {6}.*\n)*? {6}api:\n/);
  });

  it("re-provisions every deployable's database on each `up` via the db-bootstrap one-shot (B-26)", async () => {
    const files = await generateSystemFiles(SPLIT);
    const compose = files.get("docker-compose.yml")!;
    // A one-shot that re-applies the idempotent init script over TCP once the
    // server accepts connections there (i.e. after any first-boot initdb run).
    const boot = compose.match(/\n {2}db-bootstrap:\n(?: {4}.*\n)+/)?.[0];
    expect(boot, "db-bootstrap service emitted").toBeDefined();
    expect(boot).toContain("./db-init:/db-init:ro");
    expect(boot).toContain("PGHOST: db");
    expect(boot).toContain(
      "until pg_isready -q; do sleep 1; done; psql -v ON_ERROR_STOP=1 -d postgres -f /db-init/00-create-databases.sql",
    );
    expect(boot).toMatch(/depends_on:\n {6}db:\n {8}condition: service_healthy/);
    // Every database-backed service waits for it to COMPLETE; the frontend
    // (no database) does not.
    const block = (svc: string): string =>
      compose.match(new RegExp(`\\n  ${svc}:\\n(?: {4}.*\\n)+`))![0];
    for (const svc of ["api", "catalog_api", "catalog_web"]) {
      expect(block(svc)).toMatch(/db-bootstrap:\n {8}condition: service_completed_successfully/);
    }
    expect(block("web_app")).not.toContain("db-bootstrap");
  });

  it("wires the runtime LOG_LEVEL knob (default info) into each backend service env", async () => {
    const files = await filesFor("examples/acme.ddd");
    const compose = files.get("docker-compose.yml")!;
    // Overridable per backend service; the runtime default is "info".
    expect(compose).toMatch(/LOG_LEVEL: "info"/);
  });

  it("emits a /health endpoint on each deployable", async () => {
    const files = await filesFor("examples/acme.ddd");
    const honoIndex = (await acmeOnNode()).get("catalog_web/host/app.ts")!;
    expect(honoIndex).toMatch(/app\.get\("\/health"/);
    const dotnetProgram = dotnetFile(files, "api/Program.cs")!;
    expect(dotnetProgram).toMatch(/app\.MapGet\("\/health"/);
  });

  describe("container basics (/ready, SIGTERM, fail-fast)", () => {
    it("Hono backend gets a /ready route that pings the DB", async () => {
      const files = await acmeOnNode();
      const honoIndex = files.get("catalog_web/host/app.ts")!;
      expect(honoIndex).toMatch(/app\.get\("\/ready"/);
      // Drizzle DB ping using sql`select 1`.
      expect(honoIndex).toMatch(/db\.execute\(sql`select 1`\)/);
      // 503 on failure with a one-line cause.
      expect(honoIndex).toMatch(/status: "not_ready"/);
      expect(honoIndex).toMatch(/, 503\)/);
    });

    it(".NET backend gets a /ready route that pings the DB", async () => {
      const files = await filesFor("examples/acme.ddd");
      const program = dotnetFile(files, "api/Program.cs")!;
      expect(program).toMatch(/app\.MapGet\("\/ready"/);
      expect(program).toMatch(/db\.Database\.CanConnectAsync/);
      expect(program).toMatch(/statusCode: 503/);
    });

    it("Hono root index.ts captures the server handle and listens for SIGTERM/SIGINT", async () => {
      const files = await acmeOnNode();
      const idx = files.get("catalog_web/host/index.ts")!;
      // Captured `const server = serve(...)` so shutdown can close it.
      expect(idx).toMatch(/const server = serve\(/);
      // Both signals registered.
      expect(idx).toMatch(/process\.on\("SIGTERM"/);
      expect(idx).toMatch(/process\.on\("SIGINT"/);
      // Shutdown closes server + ends the pg pool.
      expect(idx).toMatch(/server\.close/);
      expect(idx).toMatch(/pool\.end\(\)/);
    });

    it("Hono root index.ts fails fast on missing DATABASE_URL", async () => {
      const files = await acmeOnNode();
      const idx = files.get("catalog_web/host/index.ts")!;
      expect(idx).toMatch(/if \(!process\.env\.DATABASE_URL\)/);
      expect(idx).toMatch(/DATABASE_URL is required/);
    });

    it(".NET Program.cs fails fast on missing connection string", async () => {
      const files = await filesFor("examples/acme.ddd");
      const program = dotnetFile(files, "api/Program.cs")!;
      expect(program).toMatch(/Missing connection string 'Default'/);
      expect(program).toMatch(/ConnectionStrings__Default/);
    });

    it(".NET Program.cs emits the catalog server-shutdown event on SIGTERM", async () => {
      // The bare "Shutting down" breadcrumb was superseded by catalog
      // identity (see Bite 5a) — server_shutdown / server_drained now
      // land on the structured stream with the cross-backend event
      // names Hono and Phoenix also use.
      const files = await filesFor("examples/acme.ddd");
      const program = dotnetFile(files, "api/Program.cs")!;
      expect(program).toMatch(/ApplicationStopping\.Register/);
      expect(program).toMatch(/"server_shutdown", "SIGTERM"/);
    });
  });

  describe("boot migration lifecycle events (observability.md)", () => {
    it("Hono root index.ts brackets the drizzle boot migrate with catalog events", async () => {
      // quickstart's node `api` is the first deployable on its storage, so it
      // is the database's migrator.
      const files = await filesFor("examples/quickstart.ddd");
      const idx = files.get("api/host/index.ts")!;
      // drizzle's migrate() runs the whole batch in one opaque call, so
      // starting/complete bracket it and failed sits in the catch — no
      // per-migration migration_applied seam (Python/.NET emit that).
      expect(idx).toMatch(/baseLogger\.info\(\{ event: "migrations_starting" \}\)/);
      expect(idx).toMatch(/migrate\(owner, \{ migrationsFolder: "\.\/migrations" \}\)/);
      expect(idx).toMatch(/baseLogger\.info\(\{ event: "migrations_complete" \}\)/);
      expect(idx).toMatch(
        /baseLogger\.error\(\{ event: "migration_failed", error: bootMigrationError\(err\) \}\)/,
      );
    });

    it(".NET Program.cs brackets the EF boot migrate with catalog events (per-id applied)", async () => {
      const files = await filesFor("examples/acme.ddd");
      const program = dotnetFile(files, "api/Program.cs")!;
      // EF exposes the pending ids before applying, so migration_applied
      // fires per id (no cheap per-migration duration → duration_ms omitted).
      // Across every chain's DbContext, each migrated against its own history.
      expect(program).toMatch(
        /var pendingMigrations = migrationChains\.SelectMany\(chain => chain\.Database\.GetPendingMigrations\(\)\)\.ToList\(\)/,
      );
      expect(program).toMatch(
        /migrationLog\.LogInformation\("\{Event\} count=\{Count\}", "migrations_starting", pendingMigrations\.Count\)/,
      );
      expect(program).toMatch(
        /migrationLog\.LogInformation\("\{Event\} id=\{Id\} name=\{Name\}", "migration_applied", migrationId, migrationId\)/,
      );
      expect(program).toMatch(
        /migrationLog\.LogInformation\("\{Event\} applied=\{Applied\}", "migrations_complete", pendingMigrations\.Count\)/,
      );
      // Failure carries the exception so the stack trace rides the record,
      // and the error field spells out the Postgres SQLSTATE / constraint.
      expect(program).toContain(
        'migrationLog.LogError(migrationError, "{Event} error={Error}", "migration_failed", (migrationError as Npgsql.PostgresException ?? migrationError.InnerException as Npgsql.PostgresException) is { } pgError ? $"{pgError.SqlState}: {pgError.MessageText} detail: {pgError.Detail} constraint: {pgError.ConstraintName}" : migrationError.Message)',
      );
    });

    it("Python boot migrate runner emits the catalog migration-lifecycle events", async () => {
      const files = await filesFor("test/e2e/fixtures/python-build/shell.ddd");
      const migrate = pyFile(files, "api/app/db/migrate.py")!;
      expect(migrate).toContain("from app.platform.obs.log import log");
      expect(migrate).toContain(
        'log("info", "migrations_starting", count=sum(len(p) for _, p in pending))',
      );
      // per-file applied (id/name/duration_ms) inside the loop
      expect(migrate).toContain('"migration_applied",');
      expect(migrate).toContain("duration_ms=round((time.monotonic() - started) * 1000, 3),");
      expect(migrate).toContain(
        'log("error", "migration_failed", id=tag, name=tag, error=str(exc))',
      );
      expect(migrate).toContain(
        'log("info", "migrations_complete", applied=sum(len(p) for _, p in pending))',
      );
    });
  });

  it("emits nothing for a source with contexts but no system", async () => {
    // Code is emitted per deployable; the CLI turns the empty map into its
    // "add a system" hint (test/cli/cli.test.ts).
    const files = await generateSystemFiles(
      "context Orders {\n  aggregate Order { total: int }\n}\n",
    );
    expect(files.size).toBe(0);
  });

  it("lowers `test e2e` blocks to a vitest file with typed fetch calls", async () => {
    const files = await filesFor("examples/acme.ddd");
    const e2e = files.get("e2e/Acme.e2e.test.ts")!;
    expect(e2e).toMatch(/import \{ describe, it, expect \} from "vitest"/);
    // Endpoint table per deployable — keyed by the targeted backend's slug.
    expect(e2e).toMatch(/api: process\.env\.E2E_API_BASE/);
    const onNode = (await acmeOnNode()).get("e2e/Acme.e2e.test.ts")!;
    expect(onNode).toMatch(/catalog_web: process\.env\.E2E_CATALOG_WEB_BASE/);
    // POST /products with a JSON body for `api.products.create({...})`.
    expect(e2e).toMatch(/__post\(`\$\{base\}\/api\/products`, \(\{ sku: "WIDGET-1"/);
    // GET /api/products/{id} for `api.products.getById(p)` (auto-`.id`).
    expect(e2e).toMatch(/__get\(`\$\{base\}\/api\/products\/\$\{p\.id\}`\)/);
    // POST /api/orders/{id}/add_line for the operation call with body.
    expect(e2e).toMatch(/__post\(`\$\{base\}\/api\/orders\/\$\{ord\.id\}\/add_line`,/);
    // GET /api/orders/by_customer/{customerId} — the routed queryHandler, its
    // param substituted into the path token.
    expect(e2e).toMatch(
      /__route\("GET", `\$\{base\}\/api\/orders\/by_customer\/\$\{encodeURIComponent/,
    );
  });

  it("lowers `test e2e ... against <react>` to a Playwright spec via page objects", async () => {
    const files = await filesFor("examples/acme.ddd");
    // UI specs land inside the targeted react deployable's e2e/
    // folder, next to the auto-generated page objects.
    const ui = files.get("web_app/e2e/Acme.ui.spec.ts")!;
    // Specs import test/expect from the generated `./fixtures` (which
    // re-exports Playwright's, adding auto console-capture on failure).
    expect(ui).toMatch(/from "\.\/fixtures"/);
    expect(files.has("web_app/e2e/fixtures.ts")).toBe(true);
    expect(ui).toMatch(/from "\.\/pages\/product"/);
    expect(ui).toMatch(/from "\.\/pages\/order"/);
    // `ui.products.create({...})` lowers via ProductListPage.
    expect(ui).toMatch(/new ProductListPage\(page\)\.goto\(\)/);
    // `ui.orders.addLine(ord, {...})` opens the detail page and
    // calls the typed addLine method.
    expect(ui).toMatch(/new OrderDetailPage\(page, ord\.id\)\.goto\(\).+addLine/);
    // `ui.orders.confirm(ord)` (no body) calls confirm().
    expect(ui).toMatch(/new OrderDetailPage\(page, ord\.id\)\.goto\(\).+confirm/);
    // getById binds the detail handle; explicit, typed matchers
    // (`expect(read.status).toHaveText(...)`, resolved in the IR as
    // intrinsic matchers) lower to Playwright's web-first matchers
    // (auto-retrying against the DOM) — driven by the author's matcher
    // choice, not inferred from the expression's shape.
    expect(ui).toMatch(/await expect\(read\.field\("status"\)\)\.toHaveText\("Confirmed"\)/);
    expect(ui).toMatch(/await expect\(read\.linesRows\(\)\)\.toHaveCount\(1\)/);

    // The vitest api file does NOT include the UI test (it routes
    // through ui-e2e-render instead).
    const api = files.get("e2e/Acme.e2e.test.ts")!;
    expect(api).not.toMatch(/create then confirm an order via UI/);
  });

  it("UI tests live in the targeted react deployable's e2e folder", async () => {
    // Negative: react deployables that aren't targeted by any UI
    // test shouldn't get a spec file.
    const files = await filesFor("examples/acme.ddd");
    expect(files.has("web_app/e2e/Acme.ui.spec.ts")).toBe(true);
    // Backends never get UI specs.
    expect(files.has("api/e2e/Acme.ui.spec.ts")).toBe(false);
  });
});
