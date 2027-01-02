// `ddd test` on a model with `rowSecurity: on`: the app runs on a login the policies hold, so
// a read that forgot its tenant filter answers what it answers on a server.

import { afterAll, describe, expect, it } from "vitest";
import { loadMigratableSource } from "../../src/api/evolve.js";
import { createFastHost } from "../../src/cli/fast/host.js";
import { emissionFromLoom } from "../_helpers/generate.js";

const ACME = "00000000-0000-4000-8000-0000000000a1";
const GLOBEX = "00000000-0000-4000-8000-0000000000b2";

// The suite empties the database and seeds it again before its first test.
const MODEL = `system Desk {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Directory has handlers {
      aggregate Org is optimisticallyConcurrent { name: string }
      seed default raw { Org acme { id: "${ACME}", name: "Acme" } Org globex { id: "${GLOBEX}", name: "Globex" } }
    }
    context Work has handlers, multitenancy {
      aggregate Doc has crud { title: string }
    }
  }
  api CoreApi has routes(of: Core)
  storage primary { type: postgres }
  resource directoryState { for: Directory, kind: state, use: primary }
  resource workState { for: Work, kind: state, use: primary, rowSecurity: on }
  deployable d { platform: node contexts: [Directory, Work] resources: [directoryState, workState] serves: CoreApi port: 4000 auth: required tenant: user.tenantId }
  test e2e "each tenant lists its own" against d {
    as { id: "ann", tenantId: "${ACME}" }
    CoreApi.createDoc(title: "hers")
    as { id: "bob", tenantId: "${GLOBEX}" }
    CoreApi.createDoc(title: "his")
    expect(CoreApi.listDocs().total).toBe(1)
  }
}
language L { term Org { plural: Orgs } term Doc { plural: Docs } }`;

describe("the fast run of an app with row-level security", () => {
  const host = createFastHost();
  afterAll(() => host.close());

  /** The verdict of the test, with the emitted files changed by `edit`. */
  async function verdicts(edit: (files: Map<string, string>) => void): Promise<string[]> {
    const loaded = await loadMigratableSource(MODEL);
    if ("error" in loaded) throw new Error(JSON.stringify(loaded.error));
    const emission = await emissionFromLoom(loaded.loom);
    const files = new Map(emission.files);
    edit(files);
    const report = await host.run({ ...loaded, emission: { ...emission, files } });
    expect(report.error).toBeUndefined();
    return report.results.map((r) => r.error ?? r.status);
  }

  /** Takes the tenant filter out of every read. */
  const forgetFilters = (files: Map<string, string>): void => {
    const file = "d/work/read-scopes.ts";
    const source = files.get(file)!;
    const without = source.replace(
      /eq\(schema\.\w+\.\w+, whose\(use\)\.operatingTenant\)/g,
      "undefined",
    );
    expect(without).not.toBe(source);
    files.set(file, without);
  };

  it("passes as the model says", async () => {
    expect(await verdicts(() => {})).toEqual(["pass"]);
  }, 120_000);

  it("keeps the tenants apart where the app forgot to", async () => {
    expect(await verdicts(forgetFilters)).toEqual(["pass"]);
  }, 120_000);

  it("fails that app where no table is under a policy", async () => {
    const open = (files: Map<string, string>): void => {
      forgetFilters(files);
      files.set("d/migrations/row-security.json", JSON.stringify({ secured: [], open: [] }));
    };
    expect(await verdicts(open)).toEqual([expect.stringMatching(/expected 2 to be 1/)]);
  }, 120_000);
});
