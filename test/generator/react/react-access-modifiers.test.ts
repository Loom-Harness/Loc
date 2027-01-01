// React integration test for field-access modifiers — exercises the
// `forApiRead` / `forCreateInput` filters through the React api-
// builder which emits client-side Zod schemas for requests and
// responses.  Companion to `test/ir/wire-projection.test.ts`.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

async function gen(src: string): Promise<Map<string, string>> {
  return generateSystemFiles(src);
}

const FIXTURE = `
system Demo {
  subdomain M {
    context Accounts has handlers {
      aggregate Account is optimisticallyConcurrent, has crud {
        handle: string
        immutable slug: string
        secret passwordHash: string
        protected loginCount: int = 0
        token version: int = 0
        internal adminNotes: string = ""
      }
    }
  }
  ui Web {
    page Home { route: "/" body: Text { "hi" } }
  }
  api AccountsApi has routes(of: M)
  storage loomDb { type: postgres }
  resource accountsState { for: Accounts, kind: state, use: loomDb }
  deployable api { platform: node, contexts: [Accounts], resources: [accountsState], port: 3000, serves: AccountsApi }
  deployable web { platform: web design: mantine, targets: api, ui: Web, port: 3001 }
}
`;

function findFile(files: Map<string, string>, pattern: RegExp): string | undefined {
  for (const [k, v] of files) if (pattern.test(k)) return v;
  return undefined;
}

describe("React generator — field access modifiers", () => {
  it("AccountResponse Zod excludes `internal` and `secret`", async () => {
    const files = await gen(FIXTURE);
    // Inside the React deployable, search for the file emitting the
    // response Zod schema (e.g. an api/<module> client file).
    const apiCode = findFile(files, /web\/.*api.*\/(account|index)\.ts/);
    expect(apiCode, "React api client file should exist").toBeDefined();
    const respBlock =
      (apiCode ?? "").match(/AccountResponse\s*=\s*z\.object\(\{[\s\S]*?\}\)/)?.[0] ?? "";
    expect(respBlock, "AccountResponse Zod block must be located").not.toEqual("");
    expect(respBlock).toMatch(/handle/);
    expect(respBlock).toMatch(/slug/);
    expect(respBlock, "secret must not be in response Zod").not.toMatch(/passwordHash/);
    expect(respBlock, "internal must not be in response Zod").not.toMatch(/adminNotes/);
  });

  it("CreateAccountRequest Zod includes immutable/secret, excludes protected/token/internal", async () => {
    const files = await gen(FIXTURE);
    const apiCode = findFile(files, /web\/.*api.*\/(account|index)\.ts/);
    expect(apiCode).toBeDefined();
    // Locate the CreateAccountRequest schema explicitly.
    const reqBlock =
      (apiCode ?? "").match(/CreateAccountRequest\s*=\s*z\.object\(\{[\s\S]*?\n\}\)/)?.[0] ?? "";
    expect(reqBlock, "CreateAccountRequest block must be located").not.toEqual("");
    expect(reqBlock, "handle in Create").toMatch(/handle/);
    expect(reqBlock, "slug (immutable) in Create").toMatch(/slug/);
    expect(reqBlock, "passwordHash (secret) in Create").toMatch(/passwordHash/);
    expect(reqBlock, "loginCount (protected) NOT in Create").not.toMatch(/loginCount/);
    expect(reqBlock, "version (token) NOT in Create").not.toMatch(/version/);
    expect(reqBlock, "adminNotes (internal) NOT in Create").not.toMatch(/adminNotes/);
  });
});
