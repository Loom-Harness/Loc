// ---------------------------------------------------------------------------
// Project-shell emitters for the Java backend: build.gradle.kts +
// settings.gradle.kts, Application.java, application.yml, the /health +
// /ready endpoints, Dockerfile.
//
// Gradle (Kotlin DSL) is the build — the right default for the Java
// ecosystem and for future multi-module emission (composite builds).
// The Spring Boot plugin's dependency management pins every version we
// don't set explicitly (Hibernate, Jackson, the Postgres driver, Flyway),
// so the generated build file stays small and upgrade-friendly.  No
// gradle-wrapper.jar is committed: the generator emits text files only,
// and every environment the toolchain controls provides Gradle itself
// (the Dockerfile's `gradle` base image, CI's runner toolchain, local
// dev with Gradle ≥ 9.1 — Java 25 toolchains need it — or run
// `gradle wrapper` once to add one).
// ---------------------------------------------------------------------------

import { FROZEN_SYSTEM_TABLES } from "../../../ir/plan/system-tables.js";
import { MISSING_FILE_PART_DETAIL, wireStatus } from "../../../ir/util/wire-policy.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { RUNTIME_ENV } from "../../../util/runtime-wire-names.js";
import {
  resetTableDiscoverySql,
  TEST_RESET_ENV,
  TEST_RESET_HEADER,
  TEST_RESET_PATH,
  TEST_RESET_TOKEN_ENV,
} from "../../../util/test-reset.js";
import type { BootRequiredSetting } from "../../_auth/boot-required.js";
import {
  DEBIAN_CERTS_LINES,
  NODE_CERTS_LINES,
  NPM_INSTALL_LINES,
} from "../../_docker/node-stage.js";
import { bootDbRetryBudgetMs } from "../../_obs/boot-db-retry.js";
import { javaLogEvent } from "../../_obs/render-java.js";
import { JAVA_RUNTIME } from "../../_symbols/plan.js";
import { configPkg, hostPkg, kernelPkg, resourcesPkg, webPkg } from "../layout.js";
import { javaSentence } from "../wire-policy-java.js";

/** Spring Boot release the generated projects build against.  Bumping it
 *  is a single-constant change validated by `LOOM_JAVA_BUILD=1`. */
export const SPRING_BOOT_VERSION = "4.1.0";

/** Spring's Gradle dependency-management plugin (BOM import). */
export const DEPENDENCY_MANAGEMENT_VERSION = "1.1.7";

/** Java language level for the generated projects.  25 is the current LTS
 *  (GA Sep 2025).  Spring Boot 4.1 supports Java 17–26, so 25 is squarely
 *  in range; the toolchain bump pulls Gradle 9 (`gradle:9-jdk25` image) and
 *  ASM 9.8+ (class-file v69) along with it — see GRADLE_IMAGE_MAJOR / ASM_VERSION. */
export const JAVA_VERSION = "25";

/** Gradle major for the build/runtime docker image (`gradle:<M>-jdk<JAVA>`).
 *  Java 25 toolchains/bytecode require Gradle 9.1+, so this is decoupled from
 *  JAVA_VERSION: an LTS bump moves the JDK, but the Gradle major moves on its
 *  own cadence. */
export const GRADLE_IMAGE_MAJOR = "9";

/** jMolecules DDD/event annotation libraries — metadata-only deps that
 *  make the generated domain idiomatically DDD (@AggregateRoot /
 *  @ValueObject / @DomainEvent) and enable ArchUnit verification.  2.x
 *  baselines Java 17 and adds the stereotype metamodel; the core
 *  annotations Loom emits (@AggregateRoot / @Entity / @ValueObject /
 *  @Repository / @DomainEvent) are unchanged. */
export const JMOLECULES_VERSION = "2.0.1";

/** springdoc serves the OpenAPI document (`/openapi.json`) the
 *  cross-backend conformance harness diffs. */
export const SPRINGDOC_VERSION = "3.0.3";

/** logstash-logback-encoder — the JSON encoder for the observability catalog
 *  channel (`logback.xml`).  It serialises the SLF4J key/value pairs + MDC +
 *  timestamp into the cross-backend `{ts,level,event,…}` envelope, so the JSON
 *  writing and escaping are the logging stack's job (correct by construction)
 *  rather than a hand-rolled StringBuilder writer.  NOT BOM-managed — pinned
 *  here; requires logback 1.5+ (which Spring Boot 4.x brings). */
export const LOGSTASH_ENCODER_VERSION = "8.1";

/** OpenTelemetry Java BOM (M-T7.1) — aligns opentelemetry-api / -sdk /
 *  -exporter-otlp so the request seam opens a SERVER span per request,
 *  exported via OTLP/HTTP only when a collector endpoint is set.  Pinned via
 *  platform() (not the Spring Boot BOM, which doesn't manage OTel). */
export const OTEL_VERSION = "1.59.0";

/** Nimbus JOSE+JWT — the JWKS/JWT library the generated OIDC verifier uses
 *  (D-AUTH-OIDC).  Pinned explicitly: unlike Flyway / Spring Security, the
 *  Spring Boot BOM does NOT manage `nimbus-jose-jwt` on its own (only when
 *  spring-security-oauth2-jose is on the classpath, which the generated
 *  backend doesn't pull), so a version-less coordinate fails to resolve. */
export const NIMBUS_JOSE_JWT_VERSION = "10.9.1";

/** java-uuid-generator — supplies UUIDv7 (time-ordered epoch UUIDs) via
 *  `Generators.timeBasedEpochGenerator()`; the JDK's `UUID` has no v7 factory
 *  through 25.  Used by the aggregate/part id factories (`XId.newId()`). */
export const JAVA_UUID_GENERATOR_VERSION = "5.2.0";

/** JobRunr — durable `timerSource … cron:` scheduling (scheduling.md).
 *  We pull the CORE (`org.jobrunr:jobrunr`), not the Spring-Boot starter: the
 *  starter has no Spring-Boot-4 support yet (its autoconfig only partially
 *  activates), so `JobRunrConfig` wires the core directly.  Shipped only when a
 *  deployable owns a cron timer. */
export const JOBRUNR_VERSION = "7.5.1";

/** ASM — the bytecode library the emitted `injectSmap` Gradle task (below)
 *  uses to attach a `.smap` sidecar as a compiled class's
 *  `SourceDebugExtension` attribute (JSR-45).  Only pulled
 *  onto the BUILDSCRIPT classpath — the build script itself imports
 *  `org.objectweb.asm.*` to define the task — never onto the generated
 *  app's own runtime classpath.  9.8+ is required to read Java 25 class
 *  files (major version 69); 9.10.1 is the current stable. */
export const ASM_VERSION = "9.10.1";

/** Marker comments fencing the `--sourcemap` additions to `build.gradle.kts`
 *  so the byte-identical gate (test/system/sourcemap.test.ts)
 *  can strip them cleanly with one regex, leaving the flag-off file exactly
 *  as if they were never there. */
const SOURCEMAP_FENCE_BEGIN = "// loom:sourcemap-begin";
const SOURCEMAP_FENCE_END = "// loom:sourcemap-end";

/** `buildscript {}` block supplying ASM's classpath to the build SCRIPT
 *  ITSELF (the task below imports `org.objectweb.asm.*` directly).  In
 *  Gradle's Kotlin DSL, `plugins {}` is extracted and applied before the
 *  rest of the script compiles, so nothing but a leading `buildscript {}`
 *  may sit above it — this is why the block is emitted at the very TOP of
 *  the file rather than alongside `dependencies {}` further down (that
 *  block only affects the generated APP's classpath, not the script's
 *  own). */
const SOURCEMAP_BUILDSCRIPT_BLOCK: string[] = [
  SOURCEMAP_FENCE_BEGIN,
  `buildscript {`,
  `    repositories {`,
  `        mavenCentral()`,
  `    }`,
  `    dependencies {`,
  `        classpath("org.ow2.asm:asm:${ASM_VERSION}")`,
  `    }`,
  `}`,
  SOURCEMAP_FENCE_END,
  ``,
];

/** The `injectSmap` task registration + task-graph wiring.  Walks every
 *  `src/main/java/**\/*.smap` sidecar `compileJava` leaves behind (the java
 *  backend co-emits each `.smap` next to its `.java` source — see
 *  `src/system/index.ts`'s `--sourcemap` loop), locates the matching
 *  compiled class(es) (`X.class` and any inner/lambda `X$*.class`) under
 *  `build/classes/java/main/<same package dir>/`, and re-writes each via
 *  ASM `ClassReader`/`ClassWriter` with a `visitSource` override supplying
 *  the SMAP text as the `debug` argument — ASM attaches that as the
 *  class's `SourceDebugExtension` attribute (the same mechanism the
 *  JSP/Kotlin compilers use).  A class that already carries one (its
 *  `debug` argument arrives non-null, parsed off the existing attribute by
 *  `ClassReader` itself) is passed through unchanged rather than
 *  double-injected.
 *
 *  Wiring: `compileJava` `finalizedBy` `injectSmap` schedules it right
 *  after compilation; `jar` / `bootJar` / `testClasses` each `dependsOn`
 *  it so packaging always sees the patched classes regardless of which
 *  entry point invoked the build. */
const SOURCEMAP_TASK_BLOCK: string[] = [
  SOURCEMAP_FENCE_BEGIN,
  `tasks.register("injectSmap") {`,
  `    group = "build"`,
  `    description = "Attaches emitted .smap sidecars (JSR-45) to their compiled classes' SourceDebugExtension attribute."`,
  `    doLast {`,
  `        val srcRoot = file("src/main/java")`,
  `        val classesRoot = file("build/classes/java/main")`,
  `        fileTree(srcRoot) { include("**/*.smap") }.forEach { smapFile ->`,
  `            val smapText = smapFile.readText()`,
  `            val relDir = smapFile.parentFile.relativeTo(srcRoot)`,
  `            val classesDir = classesRoot.resolve(relDir)`,
  `            if (!classesDir.isDirectory) return@forEach`,
  `            val baseName = smapFile.name.removeSuffix(".smap").removeSuffix(".java")`,
  `            val classFiles = classesDir.listFiles { f ->`,
  `                f.name == "$baseName.class" || f.name.startsWith("$baseName$")`,
  `            } ?: emptyArray()`,
  `            classFiles.forEach { classFile ->`,
  `                val reader = org.objectweb.asm.ClassReader(classFile.readBytes())`,
  `                val writer = org.objectweb.asm.ClassWriter(0)`,
  `                val visitor = object : org.objectweb.asm.ClassVisitor(org.objectweb.asm.Opcodes.ASM9, writer) {`,
  `                    override fun visitSource(source: String?, debug: String?) {`,
  `                        // Already-patched classes surface their existing`,
  `                        // SourceDebugExtension as \`debug\` here (ASM parses`,
  `                        // it off the class file) — pass it through`,
  `                        // unchanged rather than double-inject.`,
  `                        super.visitSource(source, debug ?: smapText)`,
  `                    }`,
  `                }`,
  `                reader.accept(visitor, 0)`,
  `                classFile.writeBytes(writer.toByteArray())`,
  `            }`,
  `        }`,
  `    }`,
  `}`,
  ``,
  `tasks.named("compileJava") { finalizedBy("injectSmap") }`,
  `tasks.named("jar") { dependsOn("injectSmap") }`,
  `tasks.named("bootJar") { dependsOn("injectSmap") }`,
  `tasks.named("testClasses") { dependsOn("injectSmap") }`,
  SOURCEMAP_FENCE_END,
  ``,
];

export function renderGradleBuild(
  options: {
    flyway?: boolean;
    oidc?: boolean;
    /** Durable cron timerSources (scheduling.md) pull the JobRunr core
     *  dependency.  Off ⇒ byte-identical (no dep). */
    jobrunr?: boolean;
    extraDeps?: Record<string, string>;
    /** `--sourcemap` — gated on the SourceMapRecorder's PRESENCE alone (the
     *  java generator never threads `sourceTexts` — see
     *  `generateJavaForContexts`).  Appends the `injectSmap` task (M10
     *  phase 6b); flag-off output stays byte-identical (no fenced block
     *  emitted at all). */
    sourcemap?: boolean;
  } = {},
): string {
  return lines(
    options.sourcemap ? SOURCEMAP_BUILDSCRIPT_BLOCK : null,
    `plugins {`,
    `    java`,
    `    id("org.springframework.boot") version "${SPRING_BOOT_VERSION}"`,
    `    id("io.spring.dependency-management") version "${DEPENDENCY_MANAGEMENT_VERSION}"`,
    `}`,
    ``,
    `group = "com.loom"`,
    `version = "0.1.0"`,
    `description = "Generated by Loom - do not edit by hand."`,
    ``,
    `java {`,
    `    toolchain {`,
    `        languageVersion = JavaLanguageVersion.of(${JAVA_VERSION})`,
    `    }`,
    `}`,
    ``,
    `repositories {`,
    `    mavenCentral()`,
    `}`,
    ``,
    `dependencies {`,
    `    implementation("org.springframework.boot:spring-boot-starter-web")`,
    `    implementation("org.springframework.boot:spring-boot-starter-data-jpa")`,
    // spring-boot-starter-validation — enables the `@Valid` controller seam +
    // MethodArgumentNotValidException machinery that runs the per-command Spring
    // Validators (the .NET FluentValidation analog: one validator, all rules).
    `    implementation("org.springframework.boot:spring-boot-starter-validation")`,
    `    runtimeOnly("org.postgresql:postgresql")`,
    `    implementation("org.jmolecules:jmolecules-ddd:${JMOLECULES_VERSION}")`,
    `    implementation("org.jmolecules:jmolecules-events:${JMOLECULES_VERSION}")`,
    `    implementation("org.springdoc:springdoc-openapi-starter-webmvc-ui:${SPRINGDOC_VERSION}")`,
    // Prometheus metrics at /metrics.  Actuator auto-binds the JVM/process
    // meters + a PrometheusMeterRegistry; micrometer-registry-prometheus is
    // the Prometheus exposition backend (both versions BOM-managed).  Only
    // the `prometheus` endpoint is exposed, remapped to /metrics in
    // application.yml — Actuator's own /health is NOT exposed, so it never
    // collides with the hand-emitted HealthController.
    `    implementation("org.springframework.boot:spring-boot-starter-actuator")`,
    `    implementation("io.micrometer:micrometer-registry-prometheus")`,
    // Structured-log JSON encoder for the observability catalog channel
    // (config/logback.xml).  Renders the SLF4J key/value pairs + MDC carrier
    // ids + timestamp into the cross-backend `{ts,level,event,…}` envelope, so
    // StructuredLog logs through SLF4J instead of hand-serialising JSON.
    `    implementation("net.logstash.logback:logstash-logback-encoder:${LOGSTASH_ENCODER_VERSION}")`,
    // OpenTelemetry tracing (M-T7.1): the ExecutionContextFilter opens a SERVER
    // span per request; exported via OTLP/HTTP only when a collector endpoint
    // is set (Tracing.java).  BOM-aligned via platform() so api/sdk/exporter
    // stay version-consistent.
    `    implementation(platform("io.opentelemetry:opentelemetry-bom:${OTEL_VERSION}"))`,
    `    implementation("io.opentelemetry:opentelemetry-api")`,
    `    implementation("io.opentelemetry:opentelemetry-sdk")`,
    `    implementation("io.opentelemetry:opentelemetry-exporter-otlp")`,
    // UUIDv7 (time-ordered) id generation — the JDK has no v7 factory.
    `    implementation("com.fasterxml.uuid:java-uuid-generator:${JAVA_UUID_GENERATOR_VERSION}")`,
    // Flyway runs the emitted db/migration/V*.sql on boot.  Spring Boot 4.x
    // does not auto-configure Flyway from `flyway-core` alone — the
    // `spring-boot-starter-flyway` starter is what wires the
    // FlywayAutoConfiguration, so migrations silently skip without it.
    // (versions managed by the imported BOM).  Only shipped when the
    // deployable owns migrations.
    options.flyway
      ? `    implementation("org.springframework.boot:spring-boot-starter-flyway")`
      : null,
    options.flyway ? `    implementation("org.flywaydb:flyway-database-postgresql")` : null,
    // OIDC turnkey auth (D-AUTH-OIDC): Nimbus JOSE+JWT — the lightweight
    // JWKS/JWT library Spring Security itself uses, for the generated
    // OidcUserVerifier.  Version pinned (NOT BOM-managed — see the const).
    // Shipped only when an `auth { oidc }` block targets this deployable.
    options.oidc
      ? `    implementation("com.nimbusds:nimbus-jose-jwt:${NIMBUS_JOSE_JWT_VERSION}")`
      : null,
    // JobRunr core — durable cron timerSource scheduling (scheduling.md).
    // Core (not the Spring-Boot starter, which lacks Spring-Boot-4 support);
    // JobRunrConfig wires it manually.  Shipped only when an owned timer is cron.
    options.jobrunr ? `    implementation("org.jobrunr:jobrunr:${JOBRUNR_VERSION}")` : null,
    // Resource-client deps (objectStore / queue adapters) — empty for
    // deployables wiring no consumable resources.
    ...Object.entries(options.extraDeps ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([coord, version]) => `    implementation("${coord}:${version}")`),
    `    testImplementation("org.springframework.boot:spring-boot-starter-test")`,
    `    testRuntimeOnly("org.junit.platform:junit-platform-launcher")`,
    `}`,
    ``,
    `tasks.withType<Test> {`,
    `    useJUnitPlatform()`,
    `}`,
    ``,
    options.sourcemap ? SOURCEMAP_TASK_BLOCK : null,
  );
}

export function renderGradleSettings(artifactId: string): string {
  return lines(`rootProject.name = "${artifactId}"`, ``);
}

export function renderApplication(
  basePkg: string,
  bootRequired: readonly BootRequiredSetting[] = [],
): string {
  return lines(
    `package ${basePkg};`,
    ``,
    `import org.springframework.boot.SpringApplication;`,
    `import org.springframework.boot.autoconfigure.SpringBootApplication;`,
    ``,
    `import ${configPkg(basePkg)}.StructuredLog;`,
    ``,
    `@SpringBootApplication`,
    `public class Application {`,
    `    public static void main(String[] args) {`,
    ...(bootRequired.length > 0
      ? [
          `        // The model binds these auth settings to env(…), so there is no`,
          `        // fallback: refuse to boot without them rather than answer every`,
          `        // request with a 401.`,
          `        String[][] requiredAuthEnv = {`,
          ...bootRequired.map(
            (r) =>
              `            {${[r.setting, ...r.vars].map((v) => JSON.stringify(v)).join(", ")}},`,
          ),
          `        };`,
          `        for (String[] required : requiredAuthEnv) {`,
          `            var vars = java.util.Arrays.copyOfRange(required, 1, required.length);`,
          `            if (java.util.Arrays.stream(vars).allMatch(v -> System.getenv(v) == null || System.getenv(v).isEmpty())) {`,
          `                StructuredLog.event(${javaLogEvent("configMissing")}, "setting", required[0], "vars", String.join(", ", vars));`,
          `                System.exit(1);`,
          `            }`,
          `        }`,
        ]
      : []),
    `        StructuredLog.event(${javaLogEvent("serverStarting")});`,
    `        SpringApplication.run(Application.class, args);`,
    `    }`,
    `}`,
    ``,
  );
}

/** `nativePort` is the deployable's declared port: what `gradle bootRun` and
 *  a bare `java -jar` listen on.  The image overrides it with SERVER_PORT. */
export function renderApplicationYml(slug: string, nativePort = 8080): string {
  return lines(
    `server:`,
    `  port: ${nativePort}`,
    `spring:`,
    `  application:`,
    `    name: ${slug}`,
    `  datasource:`,
    `    url: \${SPRING_DATASOURCE_URL:jdbc:postgresql://localhost:5432/${slug}}`,
    `    username: \${SPRING_DATASOURCE_USERNAME:postgres}`,
    `    password: \${SPRING_DATASOURCE_PASSWORD:postgres}`,
    // Boot-time DB-connect retry (`BOOT_DB_RETRY`, eval item #24): Hikari
    // keeps retrying the pool's first connection for this long (1 s apart)
    // instead of failing fast, so the boot Flyway run / JPA bootstrap survive
    // a database that is not reachable YET.  Same wall-clock budget as the
    // other four backends' capped-backoff loops; past it boot still fails.
    `    hikari:`,
    `      initialization-fail-timeout: ${bootDbRetryBudgetMs()}`,
    `  jpa:`,
    `    hibernate:`,
    `      ddl-auto: none`,
    `    open-in-view: false`,
    // Flyway's PostgreSQL lock is transactional by default: it holds an open
    // transaction on a second connection for the whole run, and
    // `CREATE INDEX CONCURRENTLY` (a non-transactional `…Concurrent.sql`
    // unit) waits for every open transaction, so it would wait forever.  The
    // session-level advisory lock still serialises concurrent boots.
    `  flyway:`,
    `    postgresql:`,
    `      transactional-lock: false`,
    // Prometheus scrape target at /metrics (M-T7.1).  Actuator's base-path is
    // moved to "/" and only the `prometheus` endpoint is exposed, remapped
    // from its default id to `metrics` — so the exposition lands at exactly
    // /metrics (parity with the other backends) and no other actuator
    // endpoint (health/info/env) is web-reachable.
    `management:`,
    `  endpoints:`,
    `    web:`,
    `      base-path: /`,
    `      exposure:`,
    `        include: prometheus`,
    `      path-mapping:`,
    `        prometheus: metrics`,
    `springdoc:`,
    // Success bodies publish under application/json (springdoc's default for a
    // bare return type is `*/*`); errors declare application/problem+json on
    // each method's `@ApiResponse`.
    `  default-produces-media-type: application/json`,
    `  api-docs:`,
    `    path: /openapi.json`,
    `  swagger-ui:`,
    // Interactive Swagger UI (/swagger-ui.html) is gated OFF in production via
    // OPENAPI_UI=false (the k8s chart sets it); the /openapi.json spec
    // (api-docs) stays available.  Default on for dev / compose / conformance.
    `    enabled: \${${RUNTIME_ENV.openapiUi}:true}`,
    ``,
  );
}

/** Liveness (`/health`, static) + readiness (`/ready`, DB-aware) probes.
 *  Compose health-checks point at `/ready` so dependents never race the
 *  schema bootstrap; `/health` stays cheap for liveness probing.
 *  Mirrors the dotnet backend's pair. */
export function renderHealthController(basePkg: string): string {
  return lines(
    `package ${webPkg(basePkg)};`,
    ``,
    `import java.util.Map;`,
    `import javax.sql.DataSource;`,
    `import org.springframework.http.ResponseEntity;`,
    `import org.springframework.web.bind.annotation.GetMapping;`,
    `import org.springframework.web.bind.annotation.RestController;`,
    ``,
    `@RestController`,
    `public class HealthController {`,
    `    private final DataSource dataSource;`,
    ``,
    `    public HealthController(DataSource dataSource) {`,
    `        this.dataSource = dataSource;`,
    `    }`,
    ``,
    `    @GetMapping("/health")`,
    `    public Map<String, String> health() {`,
    `        return Map.of("status", "ok");`,
    `    }`,
    ``,
    `    @GetMapping("/ready")`,
    `    public ResponseEntity<Map<String, String>> ready() {`,
    `        try (var connection = dataSource.getConnection()) {`,
    `            if (connection.isValid(2)) {`,
    `                return ResponseEntity.ok(Map.of("status", "ready"));`,
    `            }`,
    `        } catch (Exception ignored) {`,
    `            // fall through to 503`,
    `        }`,
    `        return ResponseEntity.status(503).body(Map.of("status", "unavailable"));`,
    `    }`,
    `}`,
    ``,
  );
}

/**
 * The dev-only state reset (`src/util/test-reset.ts`), Spring flavour.
 *
 * Gated in the HANDLER rather than at registration, like the Phoenix backend
 * and unlike node / python / .NET.  Spring builds its request mappings from
 * the beans present at context refresh, so making the MAPPING conditional
 * means a `@ConditionalOnExpression` carrying this rule as a SpEL string — a
 * second, unreadable spelling of the same predicate, evaluated somewhere a
 * reader of this file would not think to look.  A plain `if` at the top of the
 * method answers the same 404 having touched nothing, and can be read.
 *
 * Opt-in only, never inferred (finding H-30): the handler answers 404 unless
 * an operator sets BOTH `TEST_RESET=1` and a `TEST_RESET_TOKEN`, and
 * 403 unless the request's `x-test-reset-token` header equals that token
 * (`MessageDigest.isEqual`, constant-time).  The generated compose file does
 * not opt in.
 */
export function renderTestResetController(
  basePkg: string,
  seedRunners: readonly { fqn: string; cls: string }[],
): string {
  const field = (r: { cls: string }) => lowerFirst(r.cls);
  return lines(
    `package ${webPkg(basePkg)};`,
    ``,
    `import java.nio.charset.StandardCharsets;`,
    `import java.security.MessageDigest;`,
    `import java.util.ArrayList;`,
    `import java.util.Map;`,
    `import javax.sql.DataSource;`,
    `import org.springframework.http.ResponseEntity;`,
    `import io.swagger.v3.oas.annotations.Hidden;`,
    `import org.springframework.web.bind.annotation.PostMapping;`,
    `import org.springframework.web.bind.annotation.RequestHeader;`,
    `import org.springframework.web.bind.annotation.RestController;`,
    ...seedRunners.map((r) => `import ${r.fqn};`),
    ``,
    `/** Dev-only state reset for the generated e2e suite.`,
    ` *`,
    ` *  The suite calls this before every test so each block sees only the rows`,
    ` *  it creates; without it an exact count assertion is green on a fresh`,
    ` *  database and red on the second run of the same one.`,
    ` *`,
    ` *  Answers 404 unless ${TEST_RESET_ENV}=1, so it does nothing in a`,
    ` *  deployment.  The suite for its part only SENDS the request when its`,
    ` *  target is a loopback address. */`,
    // springdoc documents every @RestController it scans, and that document is
    // what the 5-way OpenAPI parity cross-check compares — so without @Hidden
    // the reset shows up as an operation only java has.  (Caught on .NET first,
    // which needed the same exclusion spelled ExcludeFromDescription().)
    `@Hidden`,
    `@RestController`,
    `public class TestResetController {`,
    `    private final DataSource dataSource;`,
    ...seedRunners.map((r) => `    private final ${r.cls} ${field(r)};`),
    ``,
    `    public TestResetController(DataSource dataSource${seedRunners
      .map((r) => `, ${r.cls} ${field(r)}`)
      .join("")}) {`,
    `        this.dataSource = dataSource;`,
    ...seedRunners.map((r) => `        this.${field(r)} = ${field(r)};`),
    `    }`,
    ``,
    `    @PostMapping("${TEST_RESET_PATH}")`,
    `    public ResponseEntity<Map<String, Object>> reset(`,
    `            @RequestHeader(value = "${TEST_RESET_HEADER}", required = false) String token)`,
    `            throws Exception {`,
    `        String expected = System.getenv("${TEST_RESET_TOKEN_ENV}");`,
    `        if (!"1".equals(System.getenv("${TEST_RESET_ENV}")) || expected == null || expected.isEmpty()) {`,
    `            return ResponseEntity.status(404).body(Map.of(`,
    `                "status", "not_found",`,
    `                "detail", "state reset is disabled; set ${TEST_RESET_ENV}=1 and ${TEST_RESET_TOKEN_ENV} to enable it"));`,
    `        }`,
    `        if (token == null || !MessageDigest.isEqual(`,
    `                token.getBytes(StandardCharsets.UTF_8), expected.getBytes(StandardCharsets.UTF_8))) {`,
    `            return ResponseEntity.status(403).body(Map.of(`,
    `                "status", "forbidden",`,
    `                "detail", "missing or wrong reset token"));`,
    `        }`,
    `        var targets = new ArrayList<String>();`,
    `        try (var connection = dataSource.getConnection()) {`,
    `            // Discovered at runtime, so this also reaches what the model does`,
    `            // not describe but the backend creates (the outbox, materialized`,
    `            // projections, the seed marker).  Every backend's migration ledger`,
    `            // is excluded — losing one replays the whole chain on the next boot.`,
    `            try (var find = connection.createStatement();`,
    `                 var rows = find.executeQuery(`,
    `                     ${JSON.stringify(resetTableDiscoverySql(FROZEN_SYSTEM_TABLES))})) {`,
    `                while (rows.next()) {`,
    `                    targets.add(quoteIdent(rows.getString(1))`,
    `                        + "." + quoteIdent(rows.getString(2)));`,
    `                }`,
    `            }`,
    `            if (!targets.isEmpty()) {`,
    `                // One statement for the whole set: CASCADE must see every table`,
    `                // at once or a foreign key makes the order significant, and`,
    `                // RESTART IDENTITY puts sequences back so a generated id is`,
    `                // stable across runs.`,
    `                try (var truncate = connection.createStatement()) {`,
    `                    truncate.execute("truncate table " + String.join(", ", targets)`,
    `                        + " restart identity cascade");`,
    `                }`,
    `            }`,
    `        }`,
    ...(seedRunners.length > 0
      ? [
          `        // The truncate took the seed marker with it, so this re-applies`,
          `        // the declared seed data: a reset restores the`,
          `        // just-migrated-AND-seeded state, not an empty database.`,
          `        // The emitted seed runners are ApplicationRunners whose bodies`,
          `        // ignore their arguments (they read the dataset marker, not the`,
          `        // command line), so the boot-time entry point is reusable here.`,
          ...seedRunners.map((r) => `        this.${field(r)}.run(null);`),
        ]
      : []),
    `        return ResponseEntity.ok(Map.of("status", "reset", "tables", targets.size()));`,
    `    }`,
    ``,
    `    /** Double-quote a Postgres identifier.  A char literal keeps this free`,
    `     *  of the nested string escaping the same expression would otherwise`,
    `     *  need — which is exactly where the first version of this emitter`,
    `     *  dropped its backslashes and emitted Java that did not compile. */`,
    `    private static String quoteIdent(String ident) {`,
    `        return '"' + ident + '"';`,
    `    }`,
    `}`,
    ``,
  );
}

/** Root-mounted `POST /files` + `GET /files/{key}` (M-T1.2) over the bound
 *  objectStore's raw-bytes adapter.  Mounted at the root (no `/api` prefix, no
 *  `@RequestMapping` on the class) to match the frontend api-client
 *  (`api.upload("/files")`, `FileRef.url = "/files/<key>"`) and the other
 *  backends.  `resourceClass` is the bound store's helper class (e.g.
 *  `LocalDiskResources`); `resourceName` its per-resource method prefix. */
export function renderFilesController(
  basePkg: string,
  resourceClass: string,
  resourceName: string,
): string {
  return lines(
    `package ${webPkg(basePkg)};`,
    ``,
    `import java.io.IOException;`,
    `import java.util.UUID;`,
    `import org.springframework.http.HttpStatus;`,
    `import org.springframework.http.MediaType;`,
    `import org.springframework.http.ResponseEntity;`,
    `import org.springframework.web.bind.annotation.GetMapping;`,
    `import org.springframework.web.bind.annotation.PathVariable;`,
    `import org.springframework.web.bind.annotation.PostMapping;`,
    `import org.springframework.web.bind.annotation.RequestParam;`,
    `import org.springframework.web.bind.annotation.RestController;`,
    `import org.springframework.web.multipart.MultipartFile;`,
    `import org.springframework.web.server.ResponseStatusException;`,
    `import ${kernelPkg(basePkg)}.AggregateNotFoundException;`,
    `import ${kernelPkg(basePkg)}.FileRef;`,
    `import ${resourcesPkg(basePkg)}.${resourceClass};`,
    ``,
    `@RestController`,
    `public class FilesController {`,
    `    @PostMapping("/files")`,
    `    public ResponseEntity<FileRef> upload(@RequestParam(value = "file", required = false) MultipartFile file) throws IOException {`,
    // A request with no \`file\` part is the malformed-request 400 every other
    // unreadable body earns: \`ResponseStatusException\` is an \`ErrorResponse\`, so
    // \`ApiExceptionAdvice\` renders it as problem+json carrying this detail.
    `        if (file == null) {`,
    `            throw new ResponseStatusException(HttpStatus.valueOf(${wireStatus("malformed-body")}), ${JSON.stringify(MISSING_FILE_PART_DETAIL)});`,
    `        }`,
    `        var key = UUID.randomUUID().toString();`,
    `        var bytes = file.getBytes();`,
    `        var contentType = file.getContentType() != null ? file.getContentType() : "application/octet-stream";`,
    `        ${resourceClass}.${resourceName}PutBytes(key, bytes, contentType);`,
    `        return ResponseEntity.status(201).body(new FileRef("/files/" + key, key, contentType, bytes.length));`,
    `    }`,
    ``,
    `    @GetMapping("/files/{key}")`,
    `    public ResponseEntity<byte[]> download(@PathVariable String key) {`,
    `        var obj = ${resourceClass}.${resourceName}GetBytes(key);`,
    `        if (obj == null) {`,
    // M-T6.39 — throw the app's ONE 404 carrier instead of the framework's
    // bodiless `notFound()`.  This is an ordinary `@RestController`, so
    // `ApiExceptionAdvice.onNotFound` (a global `@RestControllerAdvice`) renders
    // it as the same RFC 7807 envelope every other absent read answers with —
    // including the `httpStatus NotFound -> <Code>` override.
    `            throw new AggregateNotFoundException(${javaSentence("not-found", '"File " + key')});`,
    `        }`,
    `        return ResponseEntity.ok().contentType(MediaType.parseMediaType(obj.contentType())).body(obj.bytes());`,
    `    }`,
    `}`,
    ``,
  );
}

export function renderDockerfile(
  options: { embeddedSpa?: boolean; spaOutDir?: string; spaBuildKind?: "vite" | "feliz" } = {},
): string {
  // Fullstack: a build stage compiles the embedded SPA (ClientApp/) and the
  // runtime image serves the bundle from /app/ui on the same origin as the
  // /api/* controllers (SpaWebConfig).  Two build shapes:
  //  - "vite" (react / vue / svelte / angular): a node-only `npm install &&
  //    npm run build` stage.
  //  - "feliz" (F#/Fable): the bundle is compiled by `dotnet fable` + `vite
  //    build`, so the stage needs a .NET SDK image with Node layered on and a
  //    `dotnet tool restore` for the fable tool (mirrors the standalone feliz
  //    Dockerfile).
  //
  // Both open with the proxy-CA block (M-FT.13): the install below is the
  // stage's first network call, so certs have to be trusted before it.
  const spaStage = !options.embeddedSpa
    ? []
    : options.spaBuildKind === "feliz"
      ? [
          `FROM mcr.microsoft.com/dotnet/sdk:8.0 AS spa-build`,
          `WORKDIR /spa`,
          ...DEBIAN_CERTS_LINES,
          `RUN curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \\`,
          `  && apt-get install -y --no-install-recommends nodejs \\`,
          `  && rm -rf /var/lib/apt/lists/*`,
          `COPY ClientApp/ ./`,
          `RUN dotnet tool restore`,
          ...NPM_INSTALL_LINES,
          `RUN npm run build`,
          ``,
        ]
      : [
          `FROM node:24-alpine AS spa-build`,
          `WORKDIR /spa`,
          ...NODE_CERTS_LINES,
          `COPY ClientApp/package.json ./`,
          ...NPM_INSTALL_LINES,
          `COPY ClientApp/ ./`,
          `RUN npm run build`,
          ``,
        ];
  return lines(
    ...spaStage,
    `FROM gradle:${GRADLE_IMAGE_MAJOR}-jdk${JAVA_VERSION} AS build`,
    `WORKDIR /src`,
    `# Optional proxy CAs — drop *.crt files into ./certs/ to make Gradle`,
    `# trust them.  The directory always exists (with a .gitkeep), so the`,
    `# COPY is a no-op when no CAs are configured.  Gradle resolves over`,
    `# the JDK's own truststore (not the OS bundle), so import there.`,
    `COPY certs/ /tmp/extra-certs/`,
    `RUN for c in /tmp/extra-certs/*.crt; do [ -f "$c" ] && keytool -importcert -noprompt -trustcacerts -cacerts -storepass changeit -alias "extra-$(basename "$c" .crt)" -file "$c"; done || true`,
    `COPY build.gradle.kts settings.gradle.kts ./`,
    // Resolve the dependency graph in its own layer so source edits
    // don't re-download the world.
    `RUN gradle --no-daemon dependencies > /dev/null || true`,
    `COPY src ./src`,
    `RUN gradle --no-daemon -q bootJar`,
    ``,
    `FROM eclipse-temurin:${JAVA_VERSION}-jre`,
    `WORKDIR /app`,
    `# wget backs the compose healthcheck; installed explicitly rather than`,
    `# relying on what the base image happens to include.`,
    `RUN apt-get update -y && apt-get install -y --no-install-recommends wget \\`,
    `    && apt-get clean && rm -rf /var/lib/apt/lists/*`,
    `COPY --from=build /src/build/libs/*.jar app.jar`,
    options.embeddedSpa
      ? `COPY --from=spa-build /spa/${options.spaOutDir ?? "dist"} /app/ui`
      : null,
    `ENV SERVER_PORT=8080`,
    `# Run unprivileged, by number so a k8s \`runAsNonRoot\` check can verify it.`,
    `# The jar stays root-owned and read-only to it; data/ is the one directory`,
    `# the process writes (local object-store resources default there).`,
    `RUN groupadd --system --gid 10001 app \\`,
    `    && useradd --system --uid 10001 --gid 10001 --no-create-home --home-dir /app app \\`,
    `    && mkdir -p /app/data && chown 10001:10001 /app/data`,
    `USER 10001:10001`,
    `EXPOSE 8080`,
    `ENTRYPOINT ["java", "-jar", "app.jar"]`,
    ``,
  );
}

export function renderDockerignore(
  options: { embeddedSpa?: boolean; spaOutDir?: string; spaBuildKind?: "vite" | "feliz" } = {},
): string {
  return lines(
    `build/`,
    `.gradle/`,
    `.idea/`,
    `*.iml`,
    options.embeddedSpa ? `ClientApp/node_modules/` : null,
    options.embeddedSpa ? `ClientApp/${options.spaOutDir ?? "dist"}/` : null,
    options.embeddedSpa && options.spaOutDir === "build" ? `ClientApp/.svelte-kit/` : null,
    // Feliz compiles F# → JS into `ClientApp/out/` via Fable before vite bundles.
    options.embeddedSpa && options.spaBuildKind === "feliz" ? `ClientApp/out/` : null,
    ``,
  );
}

/** `shape: embedded` — Hibernate's default Jackson FormatMapper only
 *  sees getters; the generated part classes carry package-private
 *  fields with record-style accessors, so the JSON columns ride a
 *  field-visibility mapper installed via HibernatePropertiesCustomizer.
 *  Emitted once per project when any embedded aggregate exists. */
export function renderJsonFormatMapperConfig(basePkg: string): string {
  return lines(
    `package ${hostPkg(basePkg)};`,
    ``,
    `import com.fasterxml.jackson.annotation.JsonAutoDetect;`,
    `import com.fasterxml.jackson.annotation.PropertyAccessor;`,
    `import tools.jackson.databind.MapperFeature;`,
    `import tools.jackson.databind.json.JsonMapper;`,
    `import org.hibernate.cfg.AvailableSettings;`,
    `import org.hibernate.type.format.jackson.Jackson3JsonFormatMapper;`,
    `import org.springframework.boot.hibernate.autoconfigure.HibernatePropertiesCustomizer;`,
    `import org.springframework.context.annotation.Bean;`,
    `import org.springframework.context.annotation.Configuration;`,
    ``,
    `@Configuration`,
    `public class ${JAVA_RUNTIME.jsonFormatMapperConfig} {`,
    `    @Bean`,
    `    public HibernatePropertiesCustomizer ${JAVA_RUNTIME.jsonFormatMapperBean}() {`,
    `        var mapper = JsonMapper.builder()`,
    `            .findAndAddModules()`,
    `            .configure(MapperFeature.PROPAGATE_TRANSIENT_MARKER, true)`,
    `            .changeDefaultVisibility(vc -> vc`,
    `                .withVisibility(PropertyAccessor.FIELD, JsonAutoDetect.Visibility.ANY)`,
    `                .withVisibility(PropertyAccessor.GETTER, JsonAutoDetect.Visibility.NONE)`,
    `                .withVisibility(PropertyAccessor.IS_GETTER, JsonAutoDetect.Visibility.NONE)`,
    `                .withVisibility(PropertyAccessor.CREATOR, JsonAutoDetect.Visibility.ANY))`,
    `            .build();`,
    `        return props -> props.put(AvailableSettings.JSON_FORMAT_MAPPER, new Jackson3JsonFormatMapper(mapper));`,
    `    }`,
    `}`,
    ``,
  );
}

/** Fullstack mode — serve the embedded SPA bundle (UI_DIR, default
 *  /app/ui) on the same origin as the /api/* controllers, with the
 *  index.html fallback client-side routers need.  Controller mappings
 *  take precedence over resource handlers, so /api, /health, /ready
 *  and /openapi.json are unaffected. */
export function renderSpaWebConfig(basePkg: string): string {
  return lines(
    `package ${hostPkg(basePkg)};`,
    ``,
    `import java.io.IOException;`,
    ``,
    `import org.springframework.context.annotation.Configuration;`,
    `import org.springframework.core.io.Resource;`,
    `import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;`,
    `import org.springframework.web.servlet.config.annotation.ViewControllerRegistry;`,
    `import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;`,
    `import org.springframework.web.servlet.resource.PathResourceResolver;`,
    ``,
    `@Configuration`,
    `public class SpaWebConfig implements WebMvcConfigurer {`,
    `    @Override`,
    `    public void addViewControllers(ViewControllerRegistry registry) {`,
    `        // "/" never reaches the resource resolver (empty path) — forward it.`,
    `        registry.addViewController("/").setViewName("forward:/index.html");`,
    `    }`,
    ``,
    `    @Override`,
    `    public void addResourceHandlers(ResourceHandlerRegistry registry) {`,
    `        var uiDir = System.getenv().getOrDefault("UI_DIR", "/app/ui");`,
    `        registry.addResourceHandler("/**")`,
    `            .addResourceLocations("file:" + uiDir + "/")`,
    `            .resourceChain(true)`,
    `            .addResolver(new PathResourceResolver() {`,
    `                @Override`,
    `                protected Resource getResource(String resourcePath, Resource location) throws IOException {`,
    `                    if (!resourcePath.isEmpty()) {`,
    `                        var requested = location.createRelative(resourcePath);`,
    `                        if (requested.isFile() && requested.exists() && requested.isReadable()) {`,
    `                            return requested;`,
    `                        }`,
    `                    }`,
    `                    // "/" and client-side routes → the SPA entry point.`,
    `                    return location.createRelative("index.html");`,
    `                }`,
    `            });`,
    `    }`,
    `}`,
    ``,
  );
}
