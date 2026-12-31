// TS/Hono integration test for field-access modifiers — exercises
// the `forApiRead` / `forCreateInput` filters through the actual
// Hono route emitter and the aggregate's serializer.
// Companion to the IR-level unit tests in `test/ir/wire-projection.test.ts`.

import { describe, expect, it } from "vitest";
import { generateBackendFiles } from "../../_helpers/index.js";
import { nodeFile } from "../../_helpers/node-layout.js";

async function gen(src: string): Promise<Map<string, string>> {
  return generateBackendFiles(src, "node");
}

const FIXTURE = `
context Accounts {
  aggregate Account {
    handle: string
    immutable slug: string
    secret passwordHash: string
    protected loginCount: int
    token version: int
    internal adminNotes: string
    create(handle: string, passwordHash: string, slug: string) { handle := handle }
  }
}
`;

describe("TS/Hono generator — field access modifiers", () => {
  it("the serializer excludes `internal` and `secret` from response", async () => {
    const files = await gen(FIXTURE);
    const serializer = [...files].find(([p]) => p.endsWith("/account.wire.ts"))?.[1];
    expect(serializer, "account.wire.ts should be emitted").toBeDefined();
    expect(serializer, "handle (editable) projected").toMatch(/handle/);
    expect(serializer, "slug (immutable) projected").toMatch(/slug/);
    expect(serializer, "passwordHash (secret) must NOT be in response").not.toMatch(/passwordHash/);
    expect(serializer, "adminNotes (internal) must NOT be in response").not.toMatch(/adminNotes/);
  });

  it("CreateAccountRequest Zod schema includes immutable/secret, excludes protected/token/internal", async () => {
    const files = await gen(FIXTURE);
    const routes = nodeFile(files, "http/account.schemas.ts");
    expect(routes, "account.schemas.ts should be emitted").toBeDefined();
    // Locate the CreateAccountRequest schema block specifically —
    // ends at the closing call to .openapi("CreateAccountRequest").
    const createReq =
      (routes ?? "").match(
        /const CreateAccountRequest[\s\S]*?\.openapi\("CreateAccountRequest"\)/,
      )?.[0] ?? "";
    expect(createReq, "block must be located").not.toEqual("");
    // Required client input remains:
    expect(createReq, "handle in Create request").toMatch(/handle/);
    expect(createReq, "slug (immutable) in Create request").toMatch(/slug/);
    expect(createReq, "passwordHash (secret) in Create request").toMatch(/passwordHash/);
    // Server-controlled fields removed:
    expect(createReq, "loginCount (protected) NOT in Create request").not.toMatch(/loginCount/);
    expect(createReq, "version (token) NOT in Create request").not.toMatch(/version/);
    expect(createReq, "adminNotes (internal) NOT in Create request").not.toMatch(/adminNotes/);
  });

  it("create factory seeds server-managed non-optional fields with a type-correct value, not null", async () => {
    // A `protected` datetime (server-owned, non-optional) field must not be
    // initialised to `null` in the all-fields ctor state literal — `null`
    // against a non-nullable `Date` is a tsc error.  It seeds `new Date()`;
    // a protected `int` seeds `0`.  (An *optional* protected field stays null.)
    const files = await gen(`
      context Orders {
        aggregate Order {
          reference: string
          protected placedAt: datetime
          protected loginCount: int
          protected closedAt: datetime?
          create(reference: string) { reference := reference }
        }
      }
    `);
    const domain = nodeFile(files, "domain/order.ts") ?? "";
    const create = domain.match(/static create\([\s\S]*?\n {2}\}/)?.[0] ?? "";
    expect(create, "create factory block must be located").not.toEqual("");
    expect(create, "protected datetime seeds new Date()").toMatch(/placedAt:\s*new Date\(\)/);
    expect(create, "protected int seeds 0").toMatch(/loginCount:\s*0/);
    expect(create, "optional protected datetime stays null").toMatch(/closedAt:\s*null/);
    expect(create, "protected datetime must NOT seed null").not.toMatch(/placedAt:\s*null/);
  });
});
