import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// ---------------------------------------------------------------------------
// Context integration tests run as a principal: under an `auth: required`
// deployable every backend binds the test principal (`testPrincipal`, the
// dev-stub identity with the test's `as { … }` claims set) through the same
// request-scoped seam its auth middleware binds, and rebinds it at an
// `as { … }` body line.
// The two-principal fixture is the tenant-isolation proof: a note written as
// `acme` is not readable as `beta`.
// ---------------------------------------------------------------------------

const src = (platform: string) => `
system P {
  user { id: guid  tenantId: string  roles: string[] }
  tenancy by user.tenantId of Org
  subdomain S {
    context C with scaffoldHandlers {
      aggregate Org with crudish { name: string }
      aggregate Note with tenantOwned, crudish { text: string }
      repository Notes for Note { }
      repository Orgs for Org { }
      test "a note reads back" {
        let n = Note.create(text: "hi")
        let r = Note.get(n.id)
        expect(r.text).toBe("hi")
      }
      test "beta cannot read acme's note" as { tenantId: "acme", roles: ["agent"] } {
        let n = Note.create(text: "acme only")
        as { tenantId: "beta" }
        let r = Note.find(n.id)
        expect(r).toBeNull()
      }
      policy { write Org requires currentUser.isSystem }
    }
  }
  api A with scaffoldApi(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}  contexts: [C]  dataSources: [st]  serves: A  port: 4000  auth: required }
}`;

const get = (files: Map<string, string>, suffix: string): string => {
  const hitPath = dotnetPaths(files, suffix)[0];
  const hit = hitPath === undefined ? undefined : ([hitPath, files.get(hitPath)!] as const);
  if (!hit) throw new Error(`no emitted file ends with ${suffix}`);
  return hit[1];
};

describe("context integration tests bind a principal", () => {
  it("node: runAsUser over the test principal; actAsUser at an `as` line", async () => {
    const files = await generateSystemFiles(src("node"));
    const t = get(files, "test/c.integration.test.ts");
    expect(t).toContain(
      `import {\n  actAsUser,\n  runAsUser,\n} from "../platform/auth/middleware";`,
    );
    expect(t).toContain(
      `runAsUser({ id: "00000000-0000-0000-0000-000000000001", tenantId: "tenantId", roles: ["roles"] }, async () => {`,
    );
    expect(t).toContain(
      `runAsUser({ id: "00000000-0000-0000-0000-000000000001", tenantId: "acme", roles: ["agent"] }, async () => {`,
    );
    expect(t).toContain(
      `await actAsUser({ id: "00000000-0000-0000-0000-000000000001", tenantId: "beta", roles: ["roles"] });`,
    );
    // The read asserted null is still a nullable read.
    expect(t).toContain(`const r = (await repos.note.findById(n.id))!;`);
    // The seam the test binds through is the one the middleware builds from.
    const mw = get(files, "auth/middleware.ts");
    expect(mw).toContain("export async function runAsUser<T>(claims: UserClaims");
    expect(mw).toContain("export async function actAsUser(claims: UserClaims)");
    expect(get(files, "auth/dev-stub.ts")).toContain(
      "export function devStubClaims(): UserClaims {",
    );
  });

  it("without auth no principal is bound (the test is unchanged)", async () => {
    const files = await generateSystemFiles(`
system P {
  subdomain S { context C with scaffoldHandlers {
    aggregate Note with crudish { text: string }
    repository Notes for Note { }
    test "a note reads back" {
      let n = Note.create(text: "hi")
      let r = Note.get(n.id)
      expect(r.text).toBe("hi")
    }
  } }
  api A with scaffoldApi(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node  contexts: [C]  dataSources: [st]  serves: A  port: 4000 }
}`);
    const t = get(files, "test/c.integration.test.ts");
    expect(t).not.toContain("runAsUser");
    expect(t).toContain(`it("a note reads back", () =>\n    isolated(async () => {`);
  });
});
