import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerProject } from "../../../src/ir/lower/lower.js";
import { createDddServices } from "../../../src/language/ddd-module.js";
import type { Model } from "../../../src/language/generated/ast.js";
import { loadProject } from "../../../src/language/project-loader.js";
import { diagText, type LspDiagnostic } from "../../_helpers/diagnostics.js";
import { generateSystemFilesFromProject } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";
import { asRoots } from "../../_helpers/versioned.js";

// Tier 1 of implicit-system-composition.md: a `subdomain` declared at the
// top level of a sibling `.ddd` file folds into the project's single
// `system { }` block — including the system's `user {}` threading, so a
// cross-file subdomain may reference `currentUser`.

function writeProject(rootDir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(asRoots(files))) {
    const full = path.join(rootDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
}

function errorsOf(docs: { uri: URI; diagnostics?: LspDiagnostic[] }[]) {
  return docs.flatMap((d) =>
    (d.diagnostics ?? [])
      .filter((x) => x.severity === 1)
      .map((x) => `${path.basename(d.uri.fsPath)}: ${diagText(x)}`),
  );
}

describe("top-level subdomain composition", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-compose-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("folds sibling-file subdomains into the single system and hosts them", async () => {
    writeProject(tmp, {
      // The system block holds only name + singletons + deployment; the
      // domain lives in sibling files.
      "project.ddd": `
        import "./sales.ddd"
        import "./hr.ddd"
        system Acme {
          roles { hr }
          user { id: string  role: string }
          auth { provider: keycloak  enforcement: opt }
          storage primary { type: postgres }
          resource salesState  { for: Sales,  kind: state, use: primary }
          resource peopleState { for: People, kind: state, use: primary }
          deployable api {
            platform: node
            contexts: [Sales, People]
            dataSources: [salesState, peopleState]
            port: 3000
            auth: required
            serves: none
}
        }
      `,
      "sales.ddd": `
        subdomain Sales {
          context Sales has handlers {
            aggregate Customer is optimisticallyConcurrent, has crud {
              name: string
              invariant name.length > 0
              derived display: string = name
            }
          }
        }
      `,
      // A second subdomain that references the system's user block from a
      // different file — proves cross-file `currentUser` threading.
      "hr.ddd": `
        subdomain People {
          context People has handlers {
            enum EmployeeStatus { Active, Terminated }
            aggregate Employee is optimisticallyConcurrent, has crud {
              name: string
              status: EmployeeStatus = Active
              invariant name.length > 0
              derived display: string = name
              operation terminate() requires currentUser.role == hr {
                precondition status != Terminated
                status := Terminated
              }
            }
          }
        }
      `,
    });

    const services = createDddServices(NodeFileSystem);
    const { all } = await loadProject(URI.file(path.join(tmp, "project.ddd")), services.shared);

    // No parse / validation errors — in particular `currentUser.role` in
    // hr.ddd resolves against the user block in project.ddd.
    expect(errorsOf(all)).toEqual([]);

    const loom = enrichLoomModel(lowerProject(all.map((d) => d.parseResult.value as Model)));

    // Both top-level subdomains composed into the one system.
    expect(loom.systems).toHaveLength(1);
    const sub = loom.systems[0]!.subdomains.map((s) => s.name).sort();
    expect(sub).toEqual(["People", "Sales"]);

    // The deployable actually hosts both — their aggregate code is emitted.
    const files = await generateSystemFilesFromProject(path.join(tmp, "project.ddd"));
    const paths = [...files.keys()].join("\n");
    expect(paths).toMatch(/customer/i);
    expect(paths).toMatch(/employee/i);
  });

  it("folds top-level deployment (deployable/storage/resource/e2e) from its own file", async () => {
    // Tier 2: the deployment shape lives in deploy.ddd; main.ddd holds only
    // the system name + theme; the domain is in domain.ddd.
    writeProject(tmp, {
      "main.ddd": `
        import "./domain.ddd"
        import "./deploy.ddd"
        system Acme {
          theme { primary: "#2563eb" }
        }
      `,
      "domain.ddd": withPlurals(`
        subdomain Sales {
          context Sales has handlers {
            aggregate Customer is optimisticallyConcurrent, has crud {
              name: string
              invariant name.length > 0
              derived display: string = name
            }
          }
        }
      `),
      "deploy.ddd": `
        api SalesApi has routes(of: Sales)
        storage primary { type: postgres }
        resource salesState { for: Sales, kind: state, use: primary }
        deployable api {
          platform: node
          contexts: [Sales]
          dataSources: [salesState]
          port: 3000
        serves: SalesApi
        }
        test e2e "create a customer" against api {
          let c = SalesApi.createCustomer(name: "Buyer")
          let read = SalesApi.getCustomerById(id: c.id)
          expect(read.name).toBe("Buyer")
        }
      `,
    });

    const services = createDddServices(NodeFileSystem);
    const { all } = await loadProject(URI.file(path.join(tmp, "main.ddd")), services.shared);
    expect(errorsOf(all)).toEqual([]);

    const loom = enrichLoomModel(lowerProject(all.map((d) => d.parseResult.value as Model)));
    expect(loom.systems).toHaveLength(1);
    const sys = loom.systems[0]!;
    // The deployment members folded in from deploy.ddd.
    expect(sys.deployables.map((d) => d.name)).toContain("api");
    expect(sys.theme?.primary).toBe("#2563eb");

    // Generation hosts the cross-file context AND emits the cross-file e2e.
    const files = await generateSystemFilesFromProject(path.join(tmp, "main.ddd"));
    const paths = [...files.keys()].join("\n");
    expect(paths).toMatch(/customer/i);
    expect(files.has("docker-compose.yml")).toBe(true);
  });

  it("rejects a second user block across the composed project", async () => {
    // One `user` nested in the system, a second declared top-level in a
    // sibling file — a single-system project admits only one.
    writeProject(tmp, {
      "main.ddd": `
        import "./extra.ddd"
        system Acme {
          roles { hr }
          user { id: string }
          storage primary { type: postgres }
        }
      `,
      "extra.ddd": `
        user { id: string  role: string }
        auth { provider: keycloak  enforcement: opt }
      `,
    });
    const services = createDddServices(NodeFileSystem);
    const { all } = await loadProject(URI.file(path.join(tmp, "main.ddd")), services.shared);
    const msgs = errorsOf(all);
    expect(
      msgs.some((m) => /2 'user \{ \.\.\. \}' blocks, but a system admits at most one/.test(m)),
    ).toBe(true);
  });

  it("rejects a top-level subdomain when the project has no system", async () => {
    writeProject(tmp, {
      "project.ddd": `
        import "./sales.ddd"
        valueObject Cost { amount: decimal  currency: string }
      `,
      "sales.ddd": `
        subdomain Sales {
          context Sales has handlers {
            aggregate Customer is optimisticallyConcurrent, has crud { name: string  derived display: string = name }
          }
        }
      `,
    });
    const services = createDddServices(NodeFileSystem);
    const { all } = await loadProject(URI.file(path.join(tmp, "project.ddd")), services.shared);
    const msgs = errorsOf(all);
    expect(
      msgs.some((m) => /top-level 'subdomain' composes into the project's single 'system'/.test(m)),
    ).toBe(true);
  });
});
