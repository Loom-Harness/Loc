import { execSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { asRoot } from "../_helpers/versioned.js";
import { platformSource } from "../fixtures/corpus/backends.js";
import {
  assertHierarchyIsolation,
  freePort,
  startPostgres,
  waitForReady,
} from "./support/tenancy-isolation-harness.js";

// ---------------------------------------------------------------------------
// The registry tree beside flat data visibility, booted on the Java/Spring Boot
// backend. Boots the `tenancy-hierarchy.ddd` corpus fixture (a registry
// `implements tenantRegistry` + `tenantOwned` aggregates under the default
// floor, `allow local` and `deny write`) against a throwaway postgres and runs
// the shared `assertHierarchyIsolation` sequence: every tenant reads exactly its
// own rows — a parent never its child's — no `data_key` column exists, and the
// write scope is the same floor. Opt-in: LOOM_TENANCY_E2E_JAVA=1. Needs
// `gradle` + JDK 21 on PATH + docker (postgres sidecar) or LOOM_TENANCY_PG_URL,
// and `psql`.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");

const ENABLED = process.env.LOOM_TENANCY_E2E_JAVA === "1";

function hasGradle(): boolean {
  try {
    execSync("gradle --version", { stdio: "pipe", timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!ENABLED)(
  "registry-tree isolation over the generated java backend (LOOM_TENANCY_E2E_JAVA=1)",
  () => {
    it("each tenant reads only its own rows, whatever the registry tree — over the wire", async () => {
      if (!hasGradle()) throw new Error("LOOM_TENANCY_E2E_JAVA=1 set but `gradle` is not on PATH.");
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tenancy-hier-java-"));
      let child: ReturnType<typeof spawn> | undefined;
      let pg: Awaited<ReturnType<typeof startPostgres>> | undefined;
      try {
        const fixture = fs.readFileSync(
          path.join(repoRoot, "test", "fixtures", "corpus", "tenancy-hierarchy.ddd"),
          "utf8",
        );
        const dddPath = path.join(outDir, "tenancy-hierarchy-java.ddd");
        fs.writeFileSync(dddPath, asRoot(fixture.replace("__PLATFORM__", platformSource("java"))));
        execSync(
          `node ${cli} scaffold ${dddPath} -o ${outDir} && node ${cli} generate system ${dddPath} -o ${outDir}`,
          {
            stdio: "pipe",
            cwd: repoRoot,
          },
        );
        const appDir = path.join(outDir, "d"); // deployable `d`

        execSync("gradle --no-daemon -q bootJar", {
          cwd: appDir,
          stdio: "pipe",
          timeout: 600_000,
        });
        const jar = fs
          .readdirSync(path.join(appDir, "build", "libs"))
          .find((f) => f.endsWith(".jar") && !f.endsWith("-plain.jar"));
        if (!jar) throw new Error("bootJar produced no runnable jar");

        pg = await startPostgres("hier-java");
        const jdbc = `jdbc:postgresql://${pg.host}:${pg.port}/${pg.db}`;

        const port = await freePort();
        // Boot with the toolchain JDK (Java 25 → class-file v69); a stale PATH
        // `java` on the runner throws UnsupportedClassVersionError. JAVA_HOME is
        // the setup-java JDK; fall back to PATH `java` locally.
        const javaBin = process.env.JAVA_HOME
          ? path.join(process.env.JAVA_HOME, "bin", "java")
          : "java";
        child = spawn(javaBin, ["-jar", path.join("build", "libs", jar)], {
          cwd: appDir,
          env: {
            ...process.env,
            SPRING_DATASOURCE_URL: jdbc,
            SPRING_DATASOURCE_USERNAME: pg.user,
            SPRING_DATASOURCE_PASSWORD: pg.password,
            SERVER_PORT: String(port),
          },
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
        });
        let bootLog = "";
        child.stdout?.on("data", (c: Buffer) => {
          bootLog += c.toString("utf8");
        });
        child.stderr?.on("data", (c: Buffer) => {
          bootLog += c.toString("utf8");
        });
        const base = `http://127.0.0.1:${port}`;
        await waitForReady(base, () => bootLog, 120_000);

        await assertHierarchyIsolation(base, pg);
      } finally {
        if (child?.pid) {
          try {
            process.kill(-child.pid, "SIGTERM");
          } catch {
            child.kill("SIGTERM");
          }
        }
        pg?.stop();
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* best-effort */
        }
      }
    }, 900_000);
  },
);
