import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { workflowText } from "../../_helpers/node-layout.js";

// A `create` body that reads `currentUser` outside a hoisted `requires` takes
// the principal as a trailing factory argument, exactly as an operation method
// does, and every caller of the factory supplies it: the create route, a
// workflow body (and an `as tenant` block inside it), the seed, the unit test.
// These are wiring assertions: nothing boots the unbound-identifier shape, which
// only the corpus fixture `tenant-membership` observes at runtime.

const SRC = `
system S {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context C has handlers {
      aggregate Org is optimisticallyConcurrent {
        name: string
        create(name: string) {
          name := name
          emit OrgNamed { by: currentUser.id }
        }
      }
      event OrgNamed is tenantOwned { by: string }
      aggregate Kick is optimisticallyConcurrent {
        org: Org id
        create(org: Org id) { org := org  emit Kicked { org: org } }
      }
      event Kicked { org: Org id }
      aggregate Plain is tenantOwned, optimisticallyConcurrent {
        label: string
        create(label: string) { label := label }
      }
      aggregate Stamp is tenantOwned, optimisticallyConcurrent {
        label: string
        create(label: string) { label := label  emit Stamped { by: currentUser.id } }
      }
      event Stamped is tenantOwned { by: string }
      workflow Founding {
        org: Org id
        create(e: Kicked) by e.org {
          let os = Org.all(OrgWithId(e.org)) ignoring *
          for o in os {
            with currentTenant = e.org { send CreateStamp { label: "first" } }
          }
        }
      }
      criterion OrgWithId(i: Org id) of Org = this.id == i
      policy { write Org requires currentUser.isSystem || currentUser.tenantId == "00000000-0000-4000-8000-000000000129" }
      seed default { Org { name: "Root" } }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  api SApi has routes(of: Core)
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, auth: required, serves: SApi tenant: user.tenantId }
}
`;

function file(files: Map<string, string>, suffix: string): string {
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix));
  if (!hit) throw new Error(`no emitted file ends with '${suffix}'`);
  return hit[1];
}

describe("create body that reads currentUser (node)", () => {
  it("declares the principal on the factory and its body method", async () => {
    const files = await generateSystemFiles(SRC);
    const org = file(files, "/org.ts");
    expect(org).toMatch(/static create\(input: \{[^}]*\}, currentUser: User\): Org/);
    expect(org).toMatch(/private _createBody\(currentUser: User\): void/);
    expect(org).toContain("inst._createBody(currentUser);");
  });

  it("passes the work's principal to the factory", async () => {
    const files = await generateSystemFiles(SRC);
    expect(file(files, "/c/dispatch.ts")).toMatch(/newOrg\(work, \{/);
    expect(file(files, "/org.gates.ts")).toContain("Org.create(input, work.caller.user)");
  });

  it("runs a workflow's send inside `with` as the block's principal", async () => {
    const files = await generateSystemFiles(SRC);
    const wf = workflowText(files);
    expect(wf).toMatch(/inTenant\(work, [^\n]*async \(work\) => \{\n\s+await dispatch\w+\(work, /);
    expect(file(files, "/stamp.gates.ts")).toContain("Stamp.create(input, work.caller.user)");
  });

  it("seeds the aggregate as the system principal", async () => {
    const files = await generateSystemFiles(SRC);
    const seed = file(files, "host/seed.ts");
    expect(seed).toMatch(/orgRepo\.insert\(await newOrg\(work, \{[^}]*\}\)\)/);
    expect(seed).toContain('reactionTo(null, "seed C/default")');
  });

  it("leaves a create that does not read the principal unchanged", async () => {
    const files = await generateSystemFiles(SRC);
    const plain = file(files, "/plain.ts");
    expect(plain).not.toContain("currentUser");
    expect(file(files, "/plain.gates.ts")).toContain("Plain.create(input)");
  });
});
