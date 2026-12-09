// ---------------------------------------------------------------------------
// Java backend — walking-skeleton emission (slice S1 of
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/java-backend-implementation.md).  A system with a
// `platform: java` deployable produces a bootable Maven/Spring Boot
// project shell: pom.xml (Boot parent), Application.java, health/ready
// probes, application.yml reading the compose-provided datasource env,
// a multi-stage Dockerfile, and a docker-compose service stanza.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { javaFile } from "../../_helpers/java-layout.js";

const SRC = `
system Shop {
  subdomain Sales {
    context Orders {
      aggregate Order { code: string }
      repository Orders for Order { }
    }
  }
  api OrdersApi from Sales
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  deployable shopApi {
    platform: java
    contexts: [Orders]
    dataSources: [ordersState]
    serves: OrdersApi
    port: 8081
  }
}
`;

async function files(): Promise<Map<string, string>> {
  return generateSystemFiles(SRC);
}

describe("java generator — project shell (S1)", () => {
  it("emits a Gradle (Kotlin DSL) build with the Boot plugin and JPA/Web/Postgres deps", async () => {
    const f = await files();
    const build = f.get("shop_api/build.gradle.kts")!;
    expect(build).toContain('id("org.springframework.boot") version');
    expect(build).toContain('implementation("org.springframework.boot:spring-boot-starter-web")');
    expect(build).toContain(
      'implementation("org.springframework.boot:spring-boot-starter-data-jpa")',
    );
    expect(build).toContain('runtimeOnly("org.postgresql:postgresql")');
    expect(build).toContain("JavaLanguageVersion.of(25)");
    expect(f.get("shop_api/settings.gradle.kts")).toContain('rootProject.name = "shopapi"');
  });

  it("emits Application.java under the base package", async () => {
    const app = javaFile(
      await files(),
      "shop_api/src/main/java/com/loom/shopapi/Application.java",
    )!;
    expect(app).toContain("package com.loom.shopapi;");
    expect(app).toContain("@SpringBootApplication");
    expect(app).toContain("SpringApplication.run(Application.class, args);");
  });

  it("emits /health (static) and /ready (DB-aware) probes", async () => {
    const health = javaFile(
      await files(),
      "shop_api/src/main/java/com/loom/shopapi/api/HealthController.java",
    )!;
    expect(health).toContain('@GetMapping("/health")');
    expect(health).toContain('@GetMapping("/ready")');
    expect(health).toContain("dataSource.getConnection()");
    expect(health).toContain("ResponseEntity.status(503)");
  });

  it("application.yml reads the compose-provided datasource env with local fallbacks", async () => {
    const yml = (await files()).get("shop_api/src/main/resources/application.yml")!;
    expect(yml).toContain("url: ${SPRING_DATASOURCE_URL:jdbc:postgresql://localhost:5432/shopapi}");
    expect(yml).toContain("ddl-auto: none");
    expect(yml).toContain("open-in-view: false");
  });

  it("application.yml turns off Flyway's transactional lock, which would block CREATE INDEX CONCURRENTLY", async () => {
    const yml = (await files()).get("shop_api/src/main/resources/application.yml")!;
    expect(yml).toMatch(/flyway:\n {4}postgresql:\n {6}transactional-lock: false/);
  });

  it("emits a multi-stage Gradle Dockerfile", async () => {
    const docker = (await files()).get("shop_api/Dockerfile")!;
    expect(docker).toContain("FROM gradle:9-jdk25 AS build");
    expect(docker).toContain("RUN gradle --no-daemon -q bootJar");
    expect(docker).toContain("FROM eclipse-temurin:25-jre");
    expect(docker).toContain('ENTRYPOINT ["java", "-jar", "app.jar"]');
  });

  it("runtime stage installs wget for the compose healthcheck", async () => {
    const docker = (await files()).get("shop_api/Dockerfile")!;
    const runtime = docker.slice(docker.indexOf("FROM eclipse-temurin:25-jre"));
    expect(runtime).toMatch(/apt-get install -y --no-install-recommends wget/);
    expect((await files()).get("docker-compose.yml")!).toContain("wget -qO-");
  });

  it("compose stanza wires the Spring datasource env + /ready healthcheck", async () => {
    const compose = (await files()).get("docker-compose.yml")!;
    expect(compose).toContain('SPRING_DATASOURCE_URL: "jdbc:postgresql://db:5432/shop_api"');
    expect(compose).toMatch(/shop_api:/);
    expect(compose).toContain("/ready");
  });
});
