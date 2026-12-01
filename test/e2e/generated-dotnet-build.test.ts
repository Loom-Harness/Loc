import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CORPUS_DEPLOYABLE, materializeCorpusFixture } from "../fixtures/corpus/harness.js";
import { generateBackendProject } from "./support/backend-project.js";

// ---------------------------------------------------------------------------
// Generator regression test: emit each example as a dotnet deployable via
// `ddd generate system`, run `dotnet restore`, then `dotnet build /warnaserror`.  Catches
// generator drift that breaks the generated C# (missing usings, bad
// EF Core configuration, signature mismatches against Mediator /
// FluentValidation / Swashbuckle) without running the full docker
// stack.
//
// Mirrors `generated-build.test.ts` (the TS-build regression).  Slow
// (~90s cold per fixture, dominated by `dotnet restore`; warm runs
// reuse the NuGet cache).  Opt-in via LOOM_DOTNET_BUILD=1 so the
// default `npm test` stays fast.  CI's
// `.github/workflows/dotnet-build.yml` runs the same check on every
// PR that touches the .NET generator.
//
// Requires the .NET SDK on PATH (10.0 — matches the generated
// `<TargetFramework>` in `templates/program.tpl.ts`).
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");

/** The Dapper deployable's DDL as the schema assertions read it: every
 *  `Migrations/*.cs` statement (Dapper applies the shared migration chain —
 *  M-T2.17), C# verbatim-string escaping undone, identifiers unquoted and
 *  schema-unqualified, lowercased. */
function dapperDdl(proj: string): string {
  const dir = path.join(proj, "Migrations");
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".cs"))
    .sort()
    .map((f) => {
      const c = fs.readFileSync(path.join(dir, f), "utf8");
      return [...c.matchAll(/^ {12}@"((?:[^"]|"")*)",$/gm)].map((m) => m[1]).join("\n");
    })
    .join("\n")
    .replace(/""/g, '"')
    .replace(/"[a-z_0-9]+"\./g, "")
    .replace(/"/g, "")
    .toLowerCase();
}

const ENABLED = process.env.LOOM_DOTNET_BUILD === "1";

interface UnitTestCounts {
  total: number;
  passed: number;
  failed: number;
}

/** Build (`/warnaserror`) and RUN the xUnit project a .NET backend emits under
 *  `<proj>/Tests/<Ns>.Tests/`, and return its TRX counters.  Returns `null`
 *  when the project emitted no Tests csproj (no `test` blocks).
 *
 *  The root `dotnet build` every case runs never compiles the tests:
 *  `<Ns>.csproj` carries `<Compile Remove="Tests/**" />`, so without this a test
 *  project that does not compile leaves the gate green.  A run with zero tests
 *  also fails here: an empty
 *  `dotnet test` exits 0, and that is a false green.  The restore needs xunit /
 *  AwesomeAssertions from NuGet, which the behavioural .NET leg already pulls
 *  in CI. */
function runEmittedUnitTests(proj: string): UnitTestCounts | null {
  const testsDir = path.join(proj, "Tests");
  if (!fs.existsSync(testsDir)) return null;
  const csprojs = fs
    .readdirSync(testsDir)
    .map((d) => path.join(testsDir, d, `${d}.csproj`))
    .filter((p) => fs.existsSync(p));
  if (csprojs.length === 0) return null;
  const counts: UnitTestCounts = { total: 0, passed: 0, failed: 0 };
  for (const csproj of csprojs) {
    execSync(`dotnet build "${csproj}" --nologo /warnaserror`, {
      cwd: proj,
      stdio: "inherit",
      timeout: 300_000,
    });
    const trxDir = path.join(path.dirname(csproj), ".loom-trx");
    fs.rmSync(trxDir, { recursive: true, force: true });
    let runError: unknown = null;
    try {
      // Unit tests only: a context `test` lowers to a `<Ctx>IntegrationTests`
      // class that needs a live Postgres, which this compile leg does not
      // start. Those classes still COMPILE above under /warnaserror; they RUN
      // against a database in `context-integration-e2e.yml`.
      execSync(
        `dotnet test "${csproj}" --no-build --nologo --filter "FullyQualifiedName!~IntegrationTests" --logger "trx;LogFileName=unit.trx" --results-directory "${trxDir}"`,
        { cwd: proj, stdio: "inherit", timeout: 300_000 },
      );
    } catch (e) {
      runError = e;
    }
    const trx = path.join(trxDir, "unit.trx");
    expect(fs.existsSync(trx), `${csproj}: dotnet test wrote no TRX (${String(runError)})`).toBe(
      true,
    );
    const counters = /<Counters\b[^>]*>/.exec(fs.readFileSync(trx, "utf8"))?.[0] ?? "";
    const n = (attr: string) => Number(new RegExp(`\\b${attr}="(\\d+)"`).exec(counters)?.[1] ?? 0);
    counts.total += n("total");
    counts.passed += n("passed");
    counts.failed += n("failed");
  }
  expect(counts.total, `${proj}: the emitted xUnit project ran no tests`).toBeGreaterThan(0);
  expect(counts.failed, `${proj}: emitted xUnit tests failed (see the output above)`).toBe(0);
  return counts;
}

describe.skipIf(!ENABLED)(
  "generated .NET project compiles under `dotnet build /warnaserror` (LOOM_DOTNET_BUILD=1)",
  () => {
    it.each([
      "examples/sales.ddd",
      "examples/banking.ddd",
      "examples/inventory.ddd",
      "examples/roster.ddd",
      // crudish lifecycle — the only example that emits a canonical
      // destroy, so this cell is what compiles the .NET [HttpDelete] +
      // Destroy<Agg>Command + repo DeleteAsync paths.
      "examples/lifecycle.ddd",
      // Document-persistence path (`normalised(false)`): exercises the
      // STJ round-trip emit — `<Agg>Document` record, snapshot DTOs,
      // `ToSnapshot()`/`FromSnapshot(...)`, jsonb column.
      "examples/document.ddd",
      // First-boot seeding (database-seeding.md): compiles
      // Infrastructure/Persistence/Seed.cs + the Program.cs RunSeeds wiring.
      "examples/seeding.ddd",
      // Value-object array (`Money[]`): compiles the EF `OwnsMany` mapping
      // to the id-less child table (`invoice_line_items`) — the owned
      // collection's ToTable / WithOwner FK / shadow `ordinal` key path.
      "examples/value-collections.ddd",
      // Carrier-bounded generics (payload-transport-layer.md, P3b): compiles
      // the `Paged<T>` record, the CountAsync + Skip/Take repository methods,
      // the paged CQRS query/handler, and the controller page/pageSize action.
      "examples/paged-dotnet.ddd",
      // Exception-less operation return (exception-less.md, A3): compiles the
      // pure Domain union, the `ICommand<Union>` command + handler returning the
      // tagged value, and the controller action that switch-translates an error
      // variant to a ProblemDetails (stdlib status) and a success to the wire DTO.
      "examples/operation-return-dotnet.ddd",
      // A3 math intrinsics (stdlib): all 18 numeric catalogue rows in derived
      // properties + an operation (Math.Abs/Min/Max/Round-with-AwayFromZero/
      // Floor/Ceiling) AND in `find … where` positions (the EF LINQ path,
      // incl. the round query override that drops MidpointRounding).
      "test/e2e/fixtures/dotnet-build/math-intrinsics.ddd",
      // Part-in-part nesting (Order → Shipment[] → Label[]): a nested part's
      // owned-type config is nested inside its direct parent's OwnsMany, with
      // the shadow FK column named for the direct parent (labels.shipment_id)
      // and the domain ParentId branded ShipmentId (nested-parts Phase 4 — .NET).
      "test/e2e/fixtures/dotnet-build/nested-parts.ddd",
      // A `valueobject` with an ENUM-typed field.  The VO emitter derived its
      // `using` header only from the namespaces its rendered EXPRESSIONS reach
      // into, never from the FIELD types it declares — so an enum-typed field
      // rendered a bare `Country` into a file that never imported
      // `<Ns>.Domain.Enums` (CS0246 ×3).  No corpus fixture declared the shape,
      // which is how the ERP example's two .NET services shipped uncompilable.
      // Also pins the negative: a VO with no enum/id field must NOT grow an
      // unused using (CS8019 is fatal here under /warnaserror).
      "test/e2e/fixtures/dotnet-build/vo-enum-field.ddd",
      // An aggregate with a VO-typed field and NO canonical create.  The
      // `Create<Agg>Request` RECORD is gated on `emitsRestCreate(agg)`; its
      // VALIDATOR used to be gated on the unrelated `persistedAs !== eventLog`,
      // so a non-constructible aggregate emitted
      // `AbstractValidator<CreateXRequest>` against a record nobody emits
      // (CS0246).  Needs the VO field: without one no validators FILE is
      // emitted at all, which is why every existing create-less fixture escaped.
      "test/e2e/fixtures/dotnet-build/no-create-vo-field.ddd",
      // shape: document + part-in-part (Cart → Box → Slip/Item): the snapshot
      // fold recurses the part tree into the JSONB blob, and each nested part's
      // snapshot ParentId brands to its DIRECT parent's id class (Slip/Item →
      // BoxId), matching the entity State.ParentId so the ToSnapshot/FromSnapshot
      // field copies compile (regresses the nested-ParentId mistyping).
      "test/e2e/fixtures/dotnet-build/document-nested-parts.ddd",
      // The LEGAL NEIGHBOURS of the `loom.dotnet-name-collision` gate (F11):
      // `operation addComment` beside `entity Comment`, plus the two C#
      // "Color Color" shapes (`kind: Kind` beside `enum Kind`, `money: Money`
      // beside the value object) that the gate must NOT refuse — used as
      // simple-name EXPRESSIONS in operation bodies, which is where a hidden
      // type surfaces as CS0119/CS1061.  Seeding the collision back in
      // (`addComment` -> `comment`) makes this cell fail with
      // `CS0119: 'Issue.Comment(string, string)' is a method` — verified.
      "test/e2e/fixtures/dotnet-build/name-collision-neighbours.ddd",
    ])("%s — the dotnet deployable restores + builds", (example) => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-"));
      try {
        const outDir = generateBackendProject(repoRoot, example, "dotnet", tmpDir);
        execSync(`dotnet restore --nologo`, {
          cwd: outDir,
          stdio: "inherit",
          timeout: 240_000,
        });
        // `/warnaserror` keeps the gate honest about both real errors
        // and warnings (analyzer rules, nullable, EF Core warnings).
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: outDir,
          stdio: "inherit",
          timeout: 180_000,
        });
        // A `.dll` lands in `bin/Debug/net10.0/` on a successful build —
        // assert one exists so a silent no-op build can't pass.
        const binDir = path.join(outDir, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
        // The emitted xUnit project, when the example declares `test` blocks
        // (`examples/sales.ddd` does): the build above never compiles it.
        runEmittedUnitTests(outDir);
      } finally {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // The emitted xUnit project — `Tests/<Ns>.Tests/`, its OWN csproj — must
    // compile under /warnaserror AND pass.  The root build every other case
    // runs cannot reach it (`<Compile Remove="Tests/**" />`).  The fixture pins
    // three ways it breaks: a unit test omitting a plain-optional `create({…})`
    // input (CS7036), `expect(<VO literal>).toThrow()` asserting the wrong
    // exception type (fails only at run time), and a MailKit advisory the test
    // csproj does not suppress (NU1902).  The exact count pins that the tests
    // RAN: `dotnet test` on a project with no tests exits 0.
    it("system emitted xUnit project — `create({…})` omissions, VO `toThrow()`, mailer audit — compile and pass", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-unit-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/unit-test-create-omission.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/unit-test-create-omission.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        // 5 Ticket tests + 3 Window tests.
        expect(runEmittedUnitTests(proj)).toEqual({ total: 8, passed: 8, failed: 0 });
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // Natural-key reads (D-REPO-KEY-LOOKUP): `GetBySku` / `FindByRegionAndName`
    // repository methods (`GetBySkuIgnoringAll` over `IgnoreQueryFilters()`),
    // called from a workflow, both handler kinds and a domain service.
    it("system natural-key reads — getBy/findBy methods build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-kl-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/elixir-vanilla-build/key-lookup.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/elixir-vanilla-build/key-lookup.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "dotnet_api");
        const repo = fs.readFileSync(
          path.join(proj, "Infrastructure", "Repositories", "ProductRepository.cs"),
          "utf8",
        );
        expect(repo).toContain("public async Task<Product> GetBySku(string sku");
        expect(repo).toContain("public async Task<Product?> FindByRegionAndName(string region");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // Fullstack embed — Angular arm.  A `platform: dotnet` deployable hosting a
    // `framework: angular` ui embeds the Angular SPA under ClientApp/ (parity
    // with the react/vue/svelte arms).
    // Angular's `ng build` nests the browser bundle under `dist/browser/`, so
    // the multi-stage Dockerfile COPY differs from the vite `dist/` (react/vue)
    // and SvelteKit `build/` arms.  We assert the embed shape, then build the
    // .NET api project under /warnaserror (the Angular SPA compile is gated by
    // the generated-angular-build workflow, not here).
    it("system fullstack `ui: framework: angular` — dotnet api builds; ClientApp/ + dist/browser embed emitted", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-angular-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/hosts-angular.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/hosts-angular.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "app");
        // Angular SPA embedded under ClientApp/, dist/browser bundle copied into
        // wwwroot/ by the multi-stage Dockerfile.
        expect(fs.existsSync(path.join(proj, "ClientApp", "angular.json"))).toBe(true);
        expect(fs.existsSync(path.join(proj, "ClientApp", "package.json"))).toBe(true);
        expect(fs.existsSync(path.join(proj, "ClientApp", "Dockerfile"))).toBe(false);
        const dockerfile = fs.readFileSync(path.join(proj, "Dockerfile"), "utf8");
        expect(dockerfile).toContain("COPY --from=spa-build /spa/dist/browser ./wwwroot");
        // The .NET side compiles under /warnaserror.
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // Fullstack embed — Feliz arm.  A `platform: dotnet` deployable hosting a
    // `framework: feliz` ui embeds the Feliz (Fable/F#) SPA under ClientApp/
    // (parity with the react/vue/svelte/angular arms).  Feliz builds via
    // `dotnet fable` + `vite build`, so the multi-stage Dockerfile's spa-build
    // stage runs on the .NET-SDK+Node image (not node:*-alpine) — but the build
    // gate here only builds the BACKEND .NET project (no dotnet-fable cost);
    // the Feliz SPA compile is gated by generated-feliz-build.yml.  We assert
    // the embed shape + the Dockerfile stage, then build the api under
    // /warnaserror.  Vite output is flat dist/ (like react/vue).
    it("system fullstack `ui: framework: feliz` — dotnet api builds; ClientApp/ Feliz embed + SDK spa-build stage emitted", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-feliz-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/hosts-feliz.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/hosts-feliz.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "app");
        // Feliz SPA embedded under ClientApp/ — App.fsproj + the Fable tool
        // manifest; the multi-stage Dockerfile copies the flat dist/ into wwwroot/.
        expect(fs.existsSync(path.join(proj, "ClientApp", "App.fsproj"))).toBe(true);
        expect(fs.existsSync(path.join(proj, "ClientApp", ".config", "dotnet-tools.json"))).toBe(
          true,
        );
        expect(fs.existsSync(path.join(proj, "ClientApp", "Dockerfile"))).toBe(false);
        const dockerfile = fs.readFileSync(path.join(proj, "Dockerfile"), "utf8");
        expect(dockerfile).toContain("mcr.microsoft.com/dotnet/sdk:8.0 AS spa-build");
        expect(dockerfile).toContain("dotnet tool restore");
        expect(dockerfile).not.toMatch(/FROM node:\d+-alpine AS spa-build/);
        expect(dockerfile).toContain("COPY --from=spa-build /spa/dist ./wwwroot");
        // The .NET side compiles under /warnaserror.
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // D-REALIZATION-AXES Phase 5c: `persistence: dapper` is a SYSTEM-MODE
    // selection, so the default-adapter cells above never see it.  Generate the SYSTEM
    // and build the dapper deployable's project under /warnaserror — proving the
    // generated Dapper repositories / DbSchema / Npgsql wiring compile.
    it("system `persistence: dapper` (dotnet) — repositories + schema build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        // Sanity: dapper replaced the EF DbContext with the self-applied schema.
        expect(fs.existsSync(path.join(proj, "Infrastructure", "Persistence", "DbSchema.cs"))).toBe(
          true,
        );
        expect(
          fs.existsSync(path.join(proj, "Infrastructure", "Persistence", "AppDbContext.cs")),
        ).toBe(false);
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T6.9 wave 1: the Dapper adapter's PRINCIPAL surface — principal-
    // referencing lifecycle stamps (`createdBy := currentUser`,
    // `tenantId := currentUser.tenantId`) + a principal `filter`
    // (`this.tenantId == currentUser.tenantId`) on an auth deployable.  These
    // had never build-compiled on Dapper (no stamp/principal-filter dapper
    // fixture existed); this cell proves the ambient-RequestContext accessor +
    // `@__cu_<claim>` param binding compile under /warnaserror, and that no EF
    // SaveChangesInterceptor leaks onto the Dapper deployable.
    it("system `persistence: dapper` (dotnet) — principal stamps + filters build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-tenancy-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-tenancy.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-tenancy.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        // No EF interceptor on the Dapper deployable (it would reference
        // Microsoft.EntityFrameworkCore, absent here).
        expect(
          fs.existsSync(
            path.join(proj, "Infrastructure", "Persistence", "AuditableInterceptor.cs"),
          ),
        ).toBe(false);
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T6.9 wave 1: the Dapper adapter's PROVENANCE surface — a `provenanced`
    // field's co-located `<field>_provenance` jsonb column + the
    // `provenance_records` history flush (raw Npgsql, DbSchema DDL).  Proves the
    // shared ProvLineage SDK + the co-located round-trip + the flush compile
    // under /warnaserror, and that no EF ProvenanceRecord POCO/config leaks.
    it("system `persistence: dapper` (dotnet) — provenance columns + history flush build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-prov-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-provenance.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-provenance.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "d");
        // Shared lineage SDK present; EF history POCO absent on the Dapper path.
        expect(fs.existsSync(path.join(proj, "Domain", "Common", "ProvLineage.cs"))).toBe(true);
        expect(
          fs.existsSync(path.join(proj, "Infrastructure", "Persistence", "ProvenanceRecord.cs")),
        ).toBe(false);
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T6.9 (the last drained Dapper gate): workflow event subscriptions /
    // outbox on `persistence: dapper`.  The saga handlers depend on the
    // persistence-neutral Domain.Common ports, whose raw-Npgsql adapters
    // (DapperPersistencePorts.cs) replace the EF ones; the outbox
    // dispatcher/relay + workflow-instances read controller + the saga /
    // event-store / view handlers all read/write through NpgsqlDataSource +
    // DbSchema.  This cell exercises a state saga over a DURABLE channel (outbox
    // + relay + consumer inbox), an event-sourced workflow (per-context
    // Dapper event store over `<ctx>_events`), and a workflow-sourced view, and
    // proves the whole path compiles with no EF AppDbContext under /warnaserror.
    it("system `persistence: dapper` (dotnet) — workflow outbox / event-subscriptions build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-outbox-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-outbox.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-outbox.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        // The Dapper port adapters replace the EF PersistencePorts + AppDbContext.
        expect(
          fs.existsSync(
            path.join(proj, "Infrastructure", "Persistence", "DapperPersistencePorts.cs"),
          ),
        ).toBe(true);
        expect(
          fs.existsSync(path.join(proj, "Infrastructure", "Persistence", "PersistencePorts.cs")),
        ).toBe(false);
        expect(
          fs.existsSync(path.join(proj, "Infrastructure", "Persistence", "AppDbContext.cs")),
        ).toBe(false);
        // The Dapper outbox relay is emitted; the EF OutboxMessage POCO is not.
        expect(
          fs.existsSync(path.join(proj, "Infrastructure", "Events", "OutboxRelayService.cs")),
        ).toBe(true);
        expect(
          fs.existsSync(path.join(proj, "Infrastructure", "Persistence", "OutboxMessage.cs")),
        ).toBe(false);
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // OIDC turnkey auth (D-AUTH-OIDC): an `auth { oidc }` block emits the
    // generated OidcUserVerifier (JWKS validation + claims→User) + its NuGet
    // refs + the Program.cs registration.  This cell compiles the verifier
    // against the real Microsoft.IdentityModel.* packages under the
    // AnalysisLevel CA gate — auth files are system-mode only.
    it("system `auth { oidc }` (dotnet) — generated OIDC verifier builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-oidc-"));
      try {
        // Generated from the shared corpus fixture (one canonical auth-oidc across all backends).
        const src = materializeCorpusFixture("auth-oidc", "dotnet", outDir);
        execSync(
          `node ${cli} scaffold ${src} -o ${outDir} && node ${cli} generate system ${src} -o ${outDir}`,
          {
            stdio: "inherit",
            cwd: repoRoot,
          },
        );
        const proj = path.join(outDir, CORPUS_DEPLOYABLE);
        expect(fs.existsSync(path.join(proj, "Auth", "OidcUserVerifier.cs"))).toBe(true);
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // Lifecycle stamps (audit) on .NET: the EF Core AuditableInterceptor stamps
    // `createdAt := now()` (→ DateTime.UtcNow) and `createdBy := currentUser`
    // (→ the request principal's id from the ambient RequestContext) before
    // SaveChanges; stamped fields are widened to `internal set` so the
    // same-assembly interceptor can write them.  This is the .NET analogue of
    // the java-build `stamps-principal.ddd` cell — principal stamping had never
    // been compiled on .NET before.
    it("system `stamp onCreate/onUpdate` (dotnet) — AuditableInterceptor builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-stamps-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/stamps-principal.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/stamps-principal.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        expect(
          fs.existsSync(
            path.join(proj, "Infrastructure", "Persistence", "AuditableInterceptor.cs"),
          ),
        ).toBe(true);
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // `with auditable` (built-in capability) — the audit-columns + stamp
    // bundle.  Its `createdBy/updatedBy: User id` names the PRINCIPAL (no
    // `aggregate User`), so it must lower to the principal's declared id scalar
    // (`user { id: guid }` → Guid), never a dangling `UserId` strong-id class.
    // Before the principal-id lowering fix this emitted an undefined `UserId`
    // (field, EF HasConversion, response DTO) and no build matrix compiled it.
    it("`with auditable` (dotnet) — audit columns + stamps build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-auditable-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/auditable.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/auditable.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // File field (M-T1.2 slice 2b): the FileRef record + the EF value-converter
    // jsonb column + the localDisk bytes adapter + the root POST /files /
    // GET /files/{key} endpoints.  The first File-bearing .NET project to
    // compile — domain/EF/DTO never type-checked with a File field before
    // (FileRef undefined, the column was a plain scalar).
    it("File field (dotnet) — FileRef + jsonb column + /files endpoints build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-file-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/file-upload.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/file-upload.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // `ignoring` filter-bypass (named-filter-bypass.md §11) — the only honoring
    // backend this slice.  Compiles all three read sites (`find ignoring <Cap>`,
    // `find ignoring *`, view bypass, inline `Repo.findAll(...) ignoring …`) so
    // the emitted `.IgnoreQueryFilters([...])` / parameterless overload + the
    // shared retrieval method's `ignoreAllFilters`/`ignoreFilters` params are
    // exercised under /warnaserror (EF Core 10's named-filter API).
    it("`ignoring` filter-bypass (dotnet) — IgnoreQueryFilters reads build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-bypass-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/filter-bypass.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/filter-bypass.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // DEBT-24 — a principal-referencing `criterion` used in a reified
    // `retrieval` query-face.  The retrieval's `Specification<T>` ctor is a
    // static position with no `currentUser` local, so `currentUser.<field>`
    // must resolve through the ambient accessor (`RequestContext.Current!.
    // CurrentUser!`) the capability filters already use — without it the
    // generated `MineRichSpec` names an unbound `currentUser` and fails to
    // compile (CS0103).  This cell is the regression guard for that bug.
    it("system principal `criterion` in a `retrieval` (dotnet) — spec binds the ambient principal under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-tenancy-retrieval-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/tenancy-retrieval.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/tenancy-retrieval.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        // The spec binds the ambient principal (not an unbound `currentUser`).
        const spec = fs.readFileSync(
          path.join(proj, "Domain", "Accounts", "MineRichSpec.cs"),
          "utf8",
        );
        expect(spec).toContain("RequestContext.Current!.CurrentUser!.TenantId");
        expect(spec).not.toMatch(/Where\(x => x\.TenantId == currentUser\./);
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // `shape: document` × capability filters × the `policy` read/write ladder.
    // The crossing that had NO .NET fixture (`dapper-document.ddd` had the
    // shape, `dapper-tenancy.ddd` the filter, nothing crossed them on the EF
    // adapter), which is how a SILENT cross-tenant read lived here: a document
    // aggregate's columns are inside its jsonb blob, so EF has nothing to hang
    // a `HasQueryFilter` on and .NET emitted no filter AT ALL (#2527's
    // follow-up 1).  The filter now runs in-app over the rehydrated aggregate.
    //
    // Two failure modes here are invisible to any string-level pin and only a
    // real build sees them — both actually failed while developing the fix:
    //   - CS0535: a narrowed write scope (`deny write`) × document makes the
    //     interface declare `GetByIdForWriteAsync`, which the document
    //     repository must implement.
    it("system `shape: document` × tenancy + policy (dotnet) — in-app read filter builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dn-doc-tenancy-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/document-tenancy.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/document-tenancy.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        const docRepo = fs.readFileSync(
          path.join(proj, "Infrastructure", "Repositories", "NoteRepository.cs"),
          "utf8",
        );
        // The document twin enforces IN-APP…
        expect(docRepo).toContain("_CapabilityVisible");
        expect(docRepo).toContain("GetByIdForWriteAsync");
        // …while the RELATIONAL control keeps its EF query filter.  Asserted
        // here as well as in the fast tier because this build is the only place
        // both halves are proven to co-exist in one compiled assembly.
        const ctx = fs.readFileSync(
          path.join(proj, "Infrastructure", "Persistence", "AppDbContext.cs"),
          "utf8",
        );
        expect(ctx).toContain("Entity<Ledger>().HasQueryFilter");
        expect(ctx).not.toContain("Entity<Note>().HasQueryFilter");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T5.10 handler-param rewrite — the SCAFFOLDED explicit handlers take a
    // single `command`/`query` record param; on .NET the Mediator record flattens
    // the request record's fields (`command.<Field>`) and a read declares
    // `<Agg>Response` (projected at the boundary).
    // A Money-typed operation param exercises the value-object arg.  No corpus
    // `.ddd` compiled a scaffolded record-param handler on .NET before.
    it("system scaffolded explicit handlers (command/query record params, dotnet) — builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dn-handlers-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/scaffold-handlers.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/scaffold-handlers.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        const controller = fs.readFileSync(
          path.join(proj, "Api", "SalesApiRoutesController.cs"),
          "utf8",
        );
        // A route whose handler record is the derived create slot binds the
        // derived request DTO (named component, its validator), not an inline body.
        expect(controller).toContain("[FromBody] CreateOrderRequest request");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // The "tech showcase" system (`examples/showcase.ddd`) exercises the whole
    // language surface across multiple contexts, but it's multi-context — the
    // single-context cells above can't reach it, and no other
    // gate compiles its .NET backend.  Generate the SYSTEM and build the
    // `dotnet_api` deployable's project under /warnaserror so the showcase's
    // generated .NET code is actually compiled (the blind spot that hid the
    // value-object persistence bugs).
    it("system showcase (dotnet) — multi-context backend builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-showcase-dn-"));
      try {
        execSync(
          `node ${cli} scaffold examples/showcase.ddd -o ${outDir} && node ${cli} generate system examples/showcase.ddd -o ${outDir}`,
          {
            stdio: "inherit",
            cwd: repoRoot,
          },
        );
        const proj = path.join(outDir, "dotnet_api");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
        // The generated xUnit `Tests/` project is a SEPARATE csproj that the
        // build above never compiles, so build it and run it here.
        const testProj = path.join(proj, "Tests", "DotnetApi.Tests", "DotnetApi.Tests.csproj");
        expect(fs.existsSync(testProj), "generated Tests project").toBe(true);
        runEmittedUnitTests(proj);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // D-REALIZATION-AXES Phase 5a/5b/5e: `directoryLayout: byFeature` is a
    // SYSTEM-MODE selection, so the default-layout cells above never see it.  Generate
    // the SYSTEM and build the byFeature deployable's project under /warnaserror
    // — proving the Features/<Plural>/ relocation + the namespace-by-feature
    // rewrite (namespace decls, usings, DI/DbContext qualified references)
    // produce a COMPILING project.  The fixture deliberately packs the
    // name-resolution hot spots: TPH inheritance (cross-feature `: Party`),
    // an extern handler (FQN startup verification), a join-table association,
    // an event-sourced aggregate, and a view that imports a relocated type.
    it("system `directoryLayout: byFeature` (dotnet) — relocated + renamespaced project builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-byfeature-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/byfeature.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/byfeature.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        // Sanity: the slice moved AND its namespace mirrors the folder.
        const entity = fs.readFileSync(
          path.join(proj, "Features", "Customers", "Customer.cs"),
          "utf8",
        );
        expect(entity).toContain("namespace Api.Features.Customers;");
        expect(entity).toContain("using Api.Features.Parties;");
        expect(fs.existsSync(path.join(proj, "Domain", "Customers"))).toBe(false);
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // TPH (sharedTable) inheritance on EF Core (aggregate-inheritance.md I2):
    // the whole hierarchy maps to one table via `HasDiscriminator`.  This is a
    // SYSTEM-mode feature (the deployable host gates it), so generate the system
    // and build the dotnet project — proving the abstract base entity (owns the
    // shared Id), the `HasDiscriminator` base config, the derived concrete
    // entities (`: Base`, no own Id) + own-fields-only configs, and the
    // `DbSet<Base>` all compile under /warnaserror.
    it("system TPH (`inheritanceUsing: sharedTable`, dotnet) — EF HasDiscriminator hierarchy builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tph-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/tph.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/tph.ddd -o ${outDir}`,
          {
            stdio: "inherit",
            cwd: repoRoot,
          },
        );
        const proj = path.join(outDir, "api");
        // Sanity: the base config maps the shared table + discriminator.
        const partyCfg = fs.readFileSync(
          path.join(
            proj,
            "Infrastructure",
            "Persistence",
            "Configurations",
            "PartyConfiguration.cs",
          ),
          "utf8",
        );
        expect(partyCfg).toContain('HasDiscriminator<string>("kind")');
        expect(partyCfg).toContain('.HasValue<Customer>("Customer")');
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T5.7 — a CROSS-AGGREGATE `X id` reference TO a TPH concrete.  `tph.ddd`
    // above covers the hierarchy's own emission; this covers the identity type
    // that leaves it.  EF-native TPH keys the hierarchy on the base's
    // `PartyId`, but every emitter renders a referenced id as `${targetName}Id`
    // independently, so `Invoice.customer` / the event record / the commands /
    // the EF converter said `CustomerId` while `ICustomerRepository
    // .GetByIdAsync` said `PartyId`.  The two only MEET where generated code
    // passes one to the other — the fixture's reactor `Customers.getById(
    // e.customer)` — which was `CS1503: cannot convert from 'CustomerId' to
    // 'PartyId'` with `ddd parse` reporting zero errors.
    it("system TPH cross-aggregate `X id` reference — `<Concrete>Id` aliases the root id under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tph-crossref-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/tph-crossref.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/tph-crossref.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        // The alias itself — a `global using`, so it holds in every emitted file
        // rather than only where an import list happens to mention it.
        expect(
          fs.readFileSync(path.join(proj, "Domain", "Ids", "CustomerId.cs"), "utf8"),
        ).toContain("global using CustomerId = Api.Domain.Ids.PartyId;");
        // …and the root's own id is still a real struct, not an alias to itself.
        expect(fs.readFileSync(path.join(proj, "Domain", "Ids", "PartyId.cs"), "utf8")).toContain(
          "public readonly record struct PartyId(Guid Value)",
        );
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // Dapper event sourcing (appliers, Dapper edition): a `persistence: dapper`
    // deployable hosting a `persistedAs: eventLog` aggregate emits the raw-Npgsql
    // event-store repository (read stream → fold, append on save) + the
    // `<agg>_events` table in DbSchema.cs, reusing the persistence-agnostic
    // domain fold + CQRS create chain.  Build under /warnaserror.
    it("system `persistence: dapper` + event sourcing — dapper event store builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-es-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-es.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-es.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        expect(dapperDdl(proj)).toContain("create table accounts_events");
        expect(
          fs.readFileSync(
            path.join(proj, "Infrastructure", "Repositories", "AccountRepository.cs"),
            "utf8",
          ),
        ).toContain("_FromEvents");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T6.9 wave 4: an event-sourced aggregate that ALSO declares `contains`
    // parts.  The parts fold in-memory from the event stream (the `apply(...)`
    // bodies), so the ES Dapper event store emits NO state / child tables for
    // them — only the `<ctx>_events` log.  Pins that the combination builds.
    it("system `persistence: dapper` + event sourcing + contains parts — builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-es-parts-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-es-parts.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-es-parts.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        const schema = dapperDdl(proj);
        // The contained part gets NO child table — it folds from the stream.
        expect(schema).not.toContain("create table ledger_lines (");
        expect(schema).toContain("create table accounts_events");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T6.9 wave 2: the Dapper adapter's NESTED ENTITY PARTS surface — a state
    // aggregate with a collection containment + a single optional containment.
    // Each persists as one flat child table (`id` PK + `<agg>_id` FK + the
    // part's own columns); reads reconstruct the root through `HydrateAsync`
    // (which loads each child table + slots them into `_Create(State)`), saves
    // full-list-replace, deletes cascade the children first.  Build under
    // /warnaserror — the part `_Create` State seam + VO/enum child columns are
    // the type-sensitive parts this gate compiles.
    it("system `persistence: dapper` + nested entity parts — child tables + hydrate build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-parts-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-parts.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-parts.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        const schema = dapperDdl(proj);
        expect(schema).toContain("create table line_items (");
        expect(schema).toContain("references orders on delete cascade");
        expect(
          fs.readFileSync(
            path.join(proj, "Infrastructure", "Repositories", "OrderRepository.cs"),
            "utf8",
          ),
        ).toContain("HydrateAsync");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T6.9 wave 5: PART-IN-PART (recursive containment).  A contained part
    // that itself declares `contains` — each nested part gets its own child
    // table FK'd to its DIRECT parent part (`labels.shipment_id`), not the root.
    // Reads recurse bottom-up (grandchildren grouped by parent-part id, threaded
    // into the parent's `Map(row, __childByOwner…)` signature); saves recurse the
    // object graph; deletes rely on the FK cascade.  The dictionary-threaded
    // `Map` params + nested `_Create(State)` seam are what /warnaserror compiles.
    it("system `persistence: dapper` + part-in-part (recursive containment) — grandchild tables build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-nested-parts-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-nested-parts.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-nested-parts.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        const schema = dapperDdl(proj);
        // Grandchild tables FK their DIRECT parent part, not the aggregate root.
        expect(schema).toContain("references shipments on delete cascade");
        expect(schema).toContain("create table labels (");
        expect(schema).toContain("create table stickers (");
        const repo = fs.readFileSync(
          path.join(proj, "Infrastructure", "Repositories", "OrderRepository.cs"),
          "utf8",
        );
        // The parent part's `Map` takes the grandchild dictionaries and slots them.
        expect(repo).toContain("MapShipment(__ShipmentRow r,");
        expect(repo).toContain("MapShipment(g.First(), __labelByOwner, __stickersByOwner)");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // A contained part carrying scalar / enum / value-object COLLECTION fields
    // (`tags: string[]`, `kinds: LineKind[]`, `charges: Money[]`).  A scalar or
    // enum list is a Postgres array column on the part's table; a value-object
    // list is its own `(line_item_id, ordinal)` child table — the shared
    // schema's layout.  The read and write arms are the type-sensitive parts
    // this gate compiles.
    it("system `persistence: dapper` + part collection fields — array columns and child tables build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-part-coll-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-part-collection.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-part-collection.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        const schema = dapperDdl(proj);
        expect(schema).toContain("tags text[] not null");
        expect(schema).toContain("notes text[] null"); // optional list
        expect(schema).toContain("create table line_item_charges (");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T6.9 wave 4: nested entity parts + a reference collection on the SAME
    // aggregate.  Every read hydrates the child tables through `_Create(State)`
    // first, then LoadRefsAsync post-sets the ref-collection list — the two
    // hydrate passes compose in sequence.  Build under /warnaserror.
    it("system `persistence: dapper` + parts AND reference collection — composed hydrate builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-parts-refs-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-parts-refs.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-parts-refs.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        const repo = fs.readFileSync(
          path.join(proj, "Infrastructure", "Repositories", "OrderRepository.cs"),
          "utf8",
        );
        expect(repo).toContain("await HydrateAsync(conn, rows.ToList(), cancellationToken)");
        expect(repo).toContain("await LoadRefsAsync(conn, __roots, cancellationToken)");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // Event sourcing (appliers A2.2b): a `persistedAs: eventLog` aggregate on a
    // dotnet deployable emits the EF `<Agg>EventRecord` entity + config, the
    // `_Apply`/`_FromEvents` fold on the aggregate, the record-and-apply `emit`,
    // the event-store repository (fold on load / append on save), and the
    // event-sourced `Create(...)` factory.  Build the dotnet deployable under
    // /warnaserror — the discriminated-union switch + STJ round-trip are the
    // type-sensitive parts this gate compiles.
    it("system event sourcing (eventLog + appliers + create) — dotnet project builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-es-"));
      try {
        execSync(
          `node ${cli} scaffold examples/event-sourcing.ddd -o ${outDir} && node ${cli} generate system examples/event-sourcing.ddd -o ${outDir}`,
          {
            stdio: "inherit",
            cwd: repoRoot,
          },
        );
        const proj = path.join(outDir, "dotnet_api");
        // Sanity: the per-context event-record entity + the fold
        // rehydrator made it out (per-context event log — event-log-architecture.md).
        // The entity is named for its OWNING context (Accounts), not a shared type.
        expect(
          fs.existsSync(
            path.join(proj, "Infrastructure", "Persistence", "Events", "AccountsEventRecord.cs"),
          ),
        ).toBe(true);
        expect(
          fs.readFileSync(path.join(proj, "Domain", "Accounts", "Account.cs"), "utf8"),
        ).toContain("_FromEvents");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // Event-sourced WORKFLOW (workflow-and-applier.md A2-S5b): the saga folds
    // its own emitted events into state via apply(...) and persists as an
    // append-only `<wf>_events` stream — no mutable correlation-state row.
    // Compiles the `<Wf>State` fold class, the `<Wf>EventRecord` EF entity +
    // config + DbSet registration, and the fold-load / append-own-events
    // dispatch handlers.
    it("system event-sourced workflow (stream + fold + apply dispatch) — dotnet project builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-eswf-"));
      try {
        // Generated from the shared corpus fixture.
        const src = materializeCorpusFixture("eventsourced-workflow", "dotnet", outDir);
        execSync(
          `node ${cli} scaffold ${src} -o ${outDir} && node ${cli} generate system ${src} -o ${outDir}`,
          {
            stdio: "inherit",
            cwd: repoRoot,
          },
        );
        const proj = path.join(outDir, CORPUS_DEPLOYABLE);
        // Sanity: the fold class + the event-record entity made it out (and no
        // mutable saga-state POCO for the event-sourced workflow).
        expect(
          fs.readFileSync(
            path.join(proj, "Application", "Workflows", "OrderFulfillmentState.cs"),
            "utf8",
          ),
        ).toContain("_FromEvents");
        // The workflow's event-record entity is named for its OWNING context
        // (Fulfillment), not a shared type.
        expect(
          fs.existsSync(
            path.join(proj, "Infrastructure", "Persistence", "Events", "FulfillmentEventRecord.cs"),
          ),
        ).toBe(true);
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // Multi-context event log (event-log-architecture.md follow-up): ONE dotnet
    // deployable hosting TWO event-sourced contexts (an ES aggregate in each +
    // an ES workflow).  EF maps one CLR type to one table, so the shared
    // `<ctx>_events` log needs a distinct `<Ctx>EventRecord` entity + `<Ctx>Events`
    // DbSet per context — a single shared `EventRecord` collapses to one table
    // under EF's last-wins mapping and the model build fails.  The merged
    // BoundedContextIR (ctx.name = Alpha) must not mis-route Beta's streams.
    it("multi-context event log (two ES contexts, per-context EventRecord) — dotnet project builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-mces-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/multi-context-eventlog.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/multi-context-eventlog.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        // A distinct per-context event-record entity — NOT one shared `EventRecord.cs`.
        const events = path.join(proj, "Infrastructure", "Persistence", "Events");
        expect(fs.existsSync(path.join(events, "AlphaEventRecord.cs"))).toBe(true);
        expect(fs.existsSync(path.join(events, "BetaEventRecord.cs"))).toBe(true);
        expect(fs.existsSync(path.join(events, "EventRecord.cs"))).toBe(false);
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T6.9 wave 3: the Dapper adapter's DOCUMENT SHAPE surface — a
    // `shape: document` aggregate persists as one JSONB `data` blob (a `(id,
    // data, version)` table); contained parts + `X id[]` refs fold into the blob
    // (no child/join tables), reusing the persistence-agnostic ToSnapshot/
    // FromSnapshot round-trip.  Build under /warnaserror — the snapshot DTOs +
    // the raw-Npgsql JSONB round-trip + in-memory finds are what this compiles.
    it("system `persistence: dapper` + shape: document — JSONB blob repository builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-doc-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-document.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-document.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        const schema = dapperDdl(proj);
        // Blob table, not a normalised per-field/child-table tree.
        expect(schema).toContain("data jsonb not null");
        expect(schema).not.toContain("create table cart_lines (");
        expect(
          fs.readFileSync(
            path.join(proj, "Infrastructure", "Repositories", "CartRepository.cs"),
            "utf8",
          ),
        ).toContain("FromSnapshot");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T6.9 wave 3: the Dapper adapter's EMBEDDED SHAPE surface — a
    // `shape: embedded` aggregate keeps its own fields as FLAT columns but folds
    // each containment into ONE JSONB column (serialised part snapshots), no
    // child tables.  Build under /warnaserror — the flat-column + JSONB-column
    // mix + the snapshot round-trip on the flat `Map` are what this compiles.
    it("system `persistence: dapper` + shape: embedded — containment JSONB columns build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-emb-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-embedded.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-embedded.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        const schema = dapperDdl(proj);
        // Flat root columns + jsonb containment columns; no child tables.
        expect(schema).toContain("lines jsonb"); // a JSONB column on the root row (the migration chain declares it nullable)
        expect(schema).not.toContain("create table cart_lines (");
        expect(
          fs.readFileSync(
            path.join(proj, "Infrastructure", "Repositories", "CartRepository.cs"),
            "utf8",
          ),
        ).toContain("CartLine.FromSnapshot");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T6.9 wave 6: shape: embedded + PART-IN-PART on Dapper.  Each root
    // containment folds into one JSONB column via `part.ToSnapshot()`; a nested
    // part (Box → Slip/Item) recurses through its `<Part>Snapshot` records, so
    // the whole subtree round-trips through the one column with NO child tables.
    // The nested-ParentId snapshot fix (BoxId, not CartId) is what /warnaserror
    // compiles here.
    it("system `persistence: dapper` + shape: embedded part-in-part — nested JSONB fold builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-emb-nested-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-embedded-nested-parts.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-embedded-nested-parts.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        const schema = dapperDdl(proj);
        // Root containment is a jsonb column; nested part has NO child table.
        expect(schema).toContain("boxes jsonb"); // a JSONB column on the root row (the migration chain declares it nullable)
        expect(schema).not.toContain("create table boxes (");
        expect(schema).not.toContain("create table items (");
        // Nested snapshot ParentId brands to its DIRECT parent (BoxId).
        const snaps = fs.readFileSync(
          path.join(proj, "Domain", "Carts", "CartSnapshots.cs"),
          "utf8",
        );
        expect(snaps).toMatch(/record ItemSnapshot[\s\S]*?BoxId ParentId/);
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T6.9 wave 3: the Dapper adapter's TPC (`ownTable`) INHERITANCE surface —
    // each concrete is a standalone table carrying the merged base + own fields
    // (a normal Dapper repository); the abstract base owns no table; the
    // polymorphic base reader delegates to each concrete's `All()`.  Build under
    // /warnaserror — the merged-field `_Create(State)` hydration + the
    // persistence-agnostic base reader on Dapper concretes are what this compiles.
    it("system `persistence: dapper` + TPC inheritance — merged-field concrete tables build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-tpc-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-tpc.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-tpc.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        const schema = dapperDdl(proj);
        // Concrete tables carry merged fields; no table for the abstract base.
        expect(schema).toContain("create table customers (");
        expect(schema).not.toContain("create table parties (");
        expect(
          fs.readFileSync(
            path.join(proj, "Infrastructure", "Repositories", "PartyRepository.cs"),
            "utf8",
          ),
        ).toContain("_customerRepo.All(cancellationToken)");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T6.9 wave 4: the Dapper adapter's TPH (`sharedTable`) inheritance
    // surface — one `kind`-discriminated shared table named for the abstract
    // base (id + kind + base columns + the nullable union of every concrete's
    // own columns); each concrete repo targets that table through its
    // `<Concrete>Scope` (`kind = '<Concrete>'`) + discriminator-literal INSERT, threading
    // the shared `<Base>Id`.  Build under /warnaserror.
    it("system `persistence: dapper` + TPH inheritance — shared kind-discriminated table builds under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-tph-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-tph.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-tph.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        const schema = dapperDdl(proj);
        // ONE shared table named for the base; concretes own none.
        expect(schema).toContain("create table parties (");
        expect(schema).toContain("kind text not null");
        expect(schema).not.toContain("create table customers (");
        const repo = fs.readFileSync(
          path.join(proj, "Infrastructure", "Repositories", "CustomerRepository.cs"),
          "utf8",
        );
        expect(repo).toContain(`public const string Where = "kind = 'Customer'";`);
        expect(repo).toContain('FROM parties WHERE id = @id AND " + CustomerScope.Where');
        expect(repo).toContain("INSERT INTO parties (id, kind,");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
        const binDir = path.join(proj, "bin", "Debug", "net10.0");
        const builtDlls = fs.existsSync(binDir)
          ? fs.readdirSync(binDir).filter((f) => f.endsWith(".dll"))
          : [];
        expect(builtDlls.length, "expected at least one built .dll").toBeGreaterThan(0);
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // M-T6.9 wave 5: TPH-WITH-CONTAINS — a `sharedTable` concrete carrying BOTH
    // nested entity parts (incl. a part-in-part) AND an `X id[]` reference
    // collection.  The concrete owns no table (rows live in the shared base
    // `parties`), so its containment child tables + association join table FK
    // the SHARED BASE row's id (EF's TPT-via-contains).  The shared `<Base>Id`
    // threaded through the recursive `_Create(State)` seam is what /warnaserror
    // compiles.
    it("system `persistence: dapper` + TPH-with-contains — child/join tables FK the base, build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dapper-tph-parts-"));
      try {
        execSync(
          `node ${cli} scaffold test/e2e/fixtures/dotnet-build/dapper-tph-parts.ddd -o ${outDir} && node ${cli} generate system test/e2e/fixtures/dotnet-build/dapper-tph-parts.ddd -o ${outDir}`,
          { stdio: "inherit", cwd: repoRoot },
        );
        const proj = path.join(outDir, "api");
        const schema = dapperDdl(proj);
        // Concrete owns no state table; its child + join tables FK the base row.
        expect(schema).not.toContain("create table customers (");
        expect(schema).toContain("create table notes (");
        expect(schema).toContain("foreign key (party_id) references parties on delete cascade");
        // Part-in-part under the TPH concrete: the grandchild FKs its sibling part.
        expect(schema).toContain("references notes on delete cascade");
        expect(schema).toContain("create table customer_tags (");
        const repo = fs.readFileSync(
          path.join(proj, "Infrastructure", "Repositories", "CustomerRepository.cs"),
          "utf8",
        );
        expect(repo).toContain("INSERT INTO notes (id, party_id,");
        expect(repo).toContain("ParentId = new CustomerId(r.party_id),");
        execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 240_000 });
        execSync(`dotnet build --no-restore --nologo /warnaserror`, {
          cwd: proj,
          stdio: "inherit",
          timeout: 180_000,
        });
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);

    // The flagship multi-file example (`web/src/examples/erp/`) — the repo's
    // most feature-dense model, and the ONLY place two .NET deployables are
    // composed out of one system alongside a Hono backend and a React app.  It
    // shipped for a long time generating two services that did not compile
    // (a value object with an enum field, and an orphan create validator),
    // because the corpus above is `examples/*.ddd` + this fixtures dir and
    // `web/src/examples/**` was in neither the corpus nor the trigger paths.
    // Both .NET deployables must build; the Hono / React halves are gated by
    // their own workflows.
    it("web/src/examples/erp — both .NET deployables build under /warnaserror", () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-erp-"));
      try {
        execSync(
          `node ${cli} scaffold web/src/examples/erp/main.ddd -o ${outDir} && node ${cli} generate system web/src/examples/erp/main.ddd -o ${outDir}`,
          {
            stdio: "inherit",
            cwd: repoRoot,
          },
        );
        for (const svc of ["finance_api", "people_api"]) {
          const proj = path.join(outDir, svc);
          expect(fs.existsSync(proj), `erp: .NET project '${svc}' emitted`).toBe(true);
          execSync(`dotnet restore --nologo`, { cwd: proj, stdio: "inherit", timeout: 300_000 });
          execSync(`dotnet build --no-restore --nologo /warnaserror`, {
            cwd: proj,
            stdio: "inherit",
            timeout: 300_000,
          });
        }
      } finally {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 900_000);
  },
);
