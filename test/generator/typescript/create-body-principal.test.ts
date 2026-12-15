import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// A `create` body that reads `currentUser` outside a hoisted `requires` takes
// the principal as a trailing factory argument, exactly as an operation method
// does, and every caller of the factory supplies it: the create route, a
// workflow body (and an `as tenant` block inside it), the seed, the unit test.
// These are wiring assertions: nothing boots the unbound-identifier shape, which
// only the corpus fixture `tenant-membership` observes at runtime.

const SRC = `
system S {
  user { id: string  tenantId: string }
  tenancy by user.tenantId of Org
  subdomain Core {
    context C with scaffoldHandlers {
      aggregate Org {
        name: string
        create(name: string) {
          name := name
          emit OrgNamed { by: currentUser.id }
        }
      }
      event OrgNamed { by: string }
      aggregate Kick crossTenant {
        org: Org id
        create(org: Org id) { org := org  emit Kicked { org: org } }
      }
      event Kicked crossTenant { org: Org id }
      repository Orgs for Org { }
      aggregate Plain with tenantOwned {
        label: string
        create(label: string) { label := label }
      }
      aggregate Stamp with tenantOwned {
        label: string
        create(label: string) { label := label  emit Stamped { by: currentUser.id } }
      }
      event Stamped { by: string }
      workflow Founding {
        org: Org id
        create(e: Kicked) by e.org {
          let os = Orgs.all(OrgWithId(e.org)) ignoring *
          for o in os {
            as tenant o { let s = Stamp.create(label: "first") }
          }
        }
      }
      criterion OrgWithId(i: Org id) of Org = this.id == i
      policy { write Org requires currentUser.tenantId == "root" }
      seed default { Org { name: "Root" } }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  api SApi with scaffoldApi(of: Core)
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, auth: required, serves: SApi }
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

  it("binds the principal in the create route and passes it", async () => {
    const files = await generateSystemFiles(SRC);
    const routes = file(files, "-api/routes.ts") + file(files, "/dispatch.ts");
    expect(routes).toContain('.get("currentUser")');
    expect(routes).toMatch(/Org\.create\(\{[^}]*\}, currentUser\)/);
  });

  it("hands a workflow create inside `as tenant` the block's system principal", async () => {
    const files = await generateSystemFiles(SRC);
    const wf = file(files, "host/workflows.ts");
    expect(wf).toMatch(/runAsEventOrigin\([^\n]*\n\s*const currentUser = systemPrincipal\(\);/);
    expect(wf).toMatch(/Stamp\.create\(\{[^}]*\}, currentUser\)/);
  });

  it("seeds the aggregate as the system principal", async () => {
    const files = await generateSystemFiles(SRC);
    const seed = file(files, "host/seed.ts");
    expect(seed).toMatch(/Org\.create\(\{[^}]*\}, systemPrincipalFor\(null\)\)/);
    expect(seed).toMatch(/import \{[^}]*systemPrincipalFor[^}]*\} from "[^"]*auth\/middleware";/);
  });

  it("leaves a create that does not read the principal unchanged", async () => {
    const files = await generateSystemFiles(SRC);
    const plain = file(files, "/plain.ts");
    expect(plain).not.toContain("currentUser");
    expect(file(files, "/plain.routes.ts")).toMatch(/Plain\.create\(\{[^}]*\}\);/);
  });
});
