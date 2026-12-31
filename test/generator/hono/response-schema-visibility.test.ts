// The `<Agg>Response` Zod schema must decide field visibility exactly like
// the aggregate's serializer (both project through `forApiRead`): an `internal` field
// (softDeletable's `isDeleted`) or a `secret` one never reaches a read
// response, so the OpenAPI schema must not declare it either — declaring it
// drifts the spec from the wire AND from the other backends (caught live by
// conformance-parity as `SquadResponse: only-node=[isDeleted]`).
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `system S {
  subdomain Core {
    context C has handlers {
      aggregate Squad is softDeletable, optimisticallyConcurrent has crud {
        name: string
        secret apiKey: string
      }
    }
  }
  api A has routes(of: Core)
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] serves: A resources: [cState] port: 3000 }
}`;

async function routesFile(): Promise<string> {
  const files = await generateSystemFiles(SRC);
  return files.get("api/a/squad.schemas.ts") ?? "";
}

describe("Hono response schema visibility (forApiRead parity with the serializer)", () => {
  it("excludes internal + secret fields from the <Agg>Response zod schema", async () => {
    const routes = await routesFile();
    // Scope to the response schema — `apiKey` legitimately appears in
    // CreateSquadRequest (secret = client write-only, accepted on create).
    const m = /export const SquadResponse = z\.object\(\{[\s\S]*?\}\)\.openapi\("/.exec(routes);
    expect(m, "SquadResponse schema present").toBeTruthy();
    const schema = m![0];
    // internal (softDeletable's isDeleted) and secret (apiKey) never cross a read.
    expect(schema).not.toContain("isDeleted:");
    expect(schema).not.toContain("apiKey:");
    // protected (deletedAt) and declared fields stay on the wire.
    expect(schema).toContain("deletedAt:");
    expect(schema).toContain("name: z.string(),");
  });
});
