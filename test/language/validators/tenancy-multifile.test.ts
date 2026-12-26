// A tenancy spans the import graph.  The `tenancy using` block lives in the
// subdomain that declares the registry, and the claim on the deployable that
// serves it — usually the entry file.  A `tenantOwned` aggregate in an
// IMPORTED file must validate against both, exactly like `user` / `theme`.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";
import { loadProject } from "../../../src/language/project-loader.js";
import { asRoots } from "../../_helpers/versioned.js";

function writeProject(rootDir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(asRoots(files))) {
    const full = path.join(rootDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
}

/** Every error-severity AST diagnostic across the whole import closure. */
async function projectErrors(entryDdd: string): Promise<string[]> {
  const services = createDddServices(NodeFileSystem);
  const { all } = await loadProject(URI.file(entryDdd), services.shared);
  return all.flatMap((d) =>
    (d.diagnostics ?? [])
      .filter((x) => x.severity === 1)
      // `Diagnostic.message` is `string | MarkupContent` in this LSP types
      // version, so it needs narrowing to land in a `string[]`.
      .map((x) => (typeof x.message === "string" ? x.message : x.message.value)),
  );
}

/** The tenant-owned domain, always in an IMPORTED file. */
const DOMAIN = `
subdomain S {
  tenancy using Org
  context C has handlers {
    aggregate Org is optimisticallyConcurrent, has crud {
      name: string
      derived display: string = name
    }
    aggregate Doc is tenantOwned, optimisticallyConcurrent has crud { title: string }
  }
}
`;

const main = (tenantClause: string): string => `
import "./model/dom.ddd"
system T {
  user { id: guid, role: string, orgId: string }
  auth { provider: keycloak  enforcement: opt }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable api {
    platform: node
    contexts: [C]
    dataSources: [st]
    port: 3000
    auth: required
${tenantClause}
  serves: none
  }
}
`;

describe("a tenancy resolves across the import graph", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-tenancy-mf-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("a tenantOwned aggregate in an imported file sees the entry file's tenant claim", async () => {
    writeProject(tmp, {
      "model/dom.ddd": DOMAIN,
      "main.ddd": main("    tenant: user.orgId"),
    });
    const errors = await projectErrors(path.join(tmp, "main.ddd"));
    expect(
      errors,
      "the claim is declared in main.ddd, one import away from the block and the aggregate",
    ).toEqual([]);
  });
});
