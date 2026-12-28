import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { LoomDiagnostic } from "../../src/ir/validate/checks/diagnostic.js";
import { validateFrozenTargets } from "../../src/ir/validate/checks/frozen-target-checks.js";
import { backendPlatformNames, factsFor } from "../../src/platform/metadata.js";
import { parseValid } from "../_helpers/index.js";
import { systemsOf } from "../_helpers/system-view.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// A hand-written handler in a context with write rules is supported on the
// live backend only: every frozen one refuses it.

const RULE = "allow write own on Crate";
const HANDLER = "command Touch { id: Crate id }  commandHandler Touch(cmd: Touch): int extern;";

const system = (platform: string, opts: { rule?: string; handler?: string; is?: string } = {}) => `
system Post {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Directory has handlers {
      aggregate Org { name: string  create(name: string) requires false { name := name } }
    }
    context Yard has handlers, multitenancy {
      aggregate Crate is attributed ${opts.is ?? ""} {
        label: string
        create(label: string) { label := label }
        operation relabel() { label := "again" }
      }
      ${opts.handler ?? HANDLER}
      policy { ${opts.rule ?? RULE} }
    }
  }
  api YardApi has routes(of: Core) { route POST "/touch" send Yard.Touch }
  storage pg { type: postgres }
  resource directoryState { for: Directory, kind: state, use: pg }
  resource yardState { for: Yard, kind: state, use: pg }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Directory, Yard]
    dataSources: [directoryState, yardState]
    serves: YardApi
    port: 4000
    auth: required
    tenant: user.tenantId
  }
}
language Domain { term Org { plural: Orgs }  term Crate { plural: Crates } }`;

async function refused(src: string): Promise<LoomDiagnostic[]> {
  const loom = enrichLoomModel(lowerModel(await parseValid(src)));
  const diags: LoomDiagnostic[] = [];
  for (const sys of systemsOf(loom)) {
    validateFrozenTargets(sys, diags, ["policy:writeRule@externHandler"]);
  }
  return diags;
}

const backends = backendPlatformNames();
const frozen = backends.filter((p) => factsFor(p)!.frozen);
const live = backends.filter((p) => !factsFor(p)!.frozen);

describe("a hand-written handler beside write rules", () => {
  it.each(frozen)("is refused on %s, naming the handler and the rule", async (platform) => {
    const diags = await refused(system(platform));
    expect(diags.map((d) => d.code)).toEqual(["loom.target-frozen-unsupported"]);
    expect(diags[0]!.message).toContain(`extern handler 'Yard.Touch' (\`${RULE}\`)`);
  });

  it.each(live)("is accepted on %s", async (platform) => {
    expect(await refused(system(platform))).toEqual([]);
  });

  it.each([
    [
      "a rule for some callers",
      { rule: "allow write local on Crate when currentUser.role == admin" },
    ],
    ["a gate on every write", { rule: "write Crate requires currentUser.role == admin" }],
    ["a denied write", { rule: "deny write on Crate" }],
    ["a share", { rule: "allow share on Crate when currentUser.role == admin", is: "has sharing" }],
    [
      "a query handler",
      { handler: "query Touch { id: Crate id }  queryHandler Touch(q: Touch): int extern;" },
    ],
  ])("is refused for %s", async (_, opts) => {
    expect(await refused(system(frozen[0]!, opts))).toHaveLength(1);
  });

  it.each([
    ["no rule on a write", { rule: "allow own on Crate" }],
    [
      "a generated body",
      {
        handler:
          "command Touch { id: Crate id }  commandHandler Touch(cmd: Touch): int { return 1 }",
      },
    ],
  ])("is accepted with %s", async (_, opts) => {
    expect(await refused(system(frozen[0]!, opts))).toEqual([]);
  });
});
