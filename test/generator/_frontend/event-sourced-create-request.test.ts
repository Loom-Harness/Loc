// An event-sourced aggregate's create request is its `create` action's params.
//
// The backend's create command takes the action's params (`owner`), and the
// declared `CreateAccountCommand` record says so; the folded state fields
// (`balance`, set by `apply`) are never sent.  Every frontend reads the create
// request through `createRequestFields` (`src/ir/plan/create-request.ts`), so
// the request schema, and React's create form and page object, ask for `owner`
// alone.
//
// The form-spec UI probe (`test/behavioral/form-spec-ui.mjs`,
// `judgeEventSourcedCreate`) submits the built create form; here the emitted
// schema is EXECUTED, and the absence of a `balance` input is checked over the
// whole generated tree, the page object included.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

/** Evaluate the emitted `CreateAccountRequest` with the repo's zod. */
function createRequestSchema(api: string): z.ZodObject {
  const at = api.indexOf("export const CreateAccountRequest = ");
  expect(at, "CreateAccountRequest is emitted").toBeGreaterThan(-1);
  const end = api.indexOf("});", at) + "});".length;
  const expr = api.slice(at + "export const CreateAccountRequest = ".length, end - 1);
  return new Function("z", `return ${expr};`)(z) as z.ZodObject;
}

/** React carries the api's own pages; Vue, whose pages call no api, carries a
 *  static one beside the same generated api module. */
const source = (frontend: "react" | "vue") =>
  bindUiApis(`
system L {
  subdomain S {
    context Ledger has handlers {
      aggregate Account persistedAs: eventLog {
        owner: string
        balance: int
        create(owner: string) {
          emit AccountOpened { accountRef: id, owner: owner }
        }
        apply(e: AccountOpened) {
          owner := e.owner
          balance := 0
        }
      }
      event AccountOpened { accountRef: Account id, owner: string }
    }
  }
  api A has routes(of: S)
  storage db { type: postgres }
  resource log { for: Ledger, kind: eventLog, use: db }
  ${
    frontend === "react"
      ? "ui W has pages(of: [A]), home { framework: react }"
      : `ui W { framework: ${frontend} page Home { route: "/" body: Heading { "Ledger" } } }`
  }
  deployable api { platform: node contexts: [Ledger] dataSources: [log] serves: A port: 3000 }
  deployable web { platform: web${designClauseFor(frontend)} targets: api ui: W port: 3001 }
}`);

describe("an event-sourced create request is the create action's params", () => {
  it.each([
    "react",
    "vue",
  ] as const)("%s: CreateAccountRequest takes owner, not balance", async (fe) => {
    const files = await generateSystemFiles(withPlurals(source(fe)));
    const api = files.get("web/src/api/account.ts");
    expect(api, "web/src/api/account.ts").toBeDefined();
    const schema = createRequestSchema(api!);
    expect(Object.keys(schema.shape)).toEqual(["owner"]);
    expect(schema.safeParse({ owner: "ada" }).success).toBe(true);
  });

  // Absence: neither the create form nor its page object asks for `balance`.
  it("react: no create form or page object asks for balance", async () => {
    const files = await generateSystemFiles(withPlurals(source("react")));
    const forms = [...files].filter(([p]) => /new|e2e\/pages/.test(p));
    expect(
      forms.some(([, c]) => /accounts-new-input-owner/.test(c)),
      "the create form asks for owner",
    ).toBe(true);
    const asking = forms.filter(([, c]) => /accounts-new-input-balance/.test(c)).map(([p]) => p);
    expect(asking).toEqual([]);
  });
});
