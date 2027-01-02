// `handlers` over an event-sourced aggregate's NAMED create: the
// minted create handler calls the create by its name (`Account.open(…)`), the
// spelling that binds the create's parameters.  The behavioural witness is
// corpus `eventlog-named-create-handler`.

import { readFileSync } from "node:fs";
import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isCommandHandler, isPage } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { lspCodes } from "../_helpers/diagnostics.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SOURCE = readFileSync(
  "test/fixtures/corpus/eventlog-named-create-handler.ddd",
  "utf8",
).replace("__PLATFORM__", platformSource("node"));

describe("handlers over a named event-sourced create", () => {
  it("calls the create by its name, passing its parameters", async () => {
    const { model } = await parseString(SOURCE, { validate: false });
    const h = [...AstUtils.streamAllContents(model)]
      .filter(isCommandHandler)
      .find((c) => c.name === "OpenAccount");
    expect(h).toBeDefined();
    const text = printStructural(h!).replace(/\s+/g, " ");
    expect(text).toContain("let account = Account.open(owner: cmd.owner, opening: cmd.opening)");
  });

  it("gives the ui a New page that calls it", async () => {
    const ui = `ui Web has pages(of: [LedgerApi]), home { }
  deployable fe { platform: web design: shadcn targets: d ui: Web { LedgerApi: d } port: 3001 }
  test e2e`;
    const files = await generateSystemFiles(SOURCE.replace("test e2e", ui));
    const page = [...files].find(([p]) => /pages\/accounts?\/new\.tsx$/.test(p))?.[1];
    // Wiring, which no node test boots: the form holds the create's own parameters.
    expect(page).toContain("useCreateAccount()");
    expect(page).toContain('name="opening"');
  });

  it("gives the New page the gate of the create it sends", async () => {
    const open = "create open(owner: string, opening: int)";
    expect(SOURCE).toContain(open);
    const { model } = await parseString(
      SOURCE.replace(open, `${open} requires currentUser.id != ""`).replace(
        "test e2e",
        "ui Web has pages(of: [LedgerApi]), home { }\n  test e2e",
      ),
      { validate: false },
    );
    const page = [...AstUtils.streamAllContents(model)]
      .filter(isPage)
      .find((p) => p.name === "New");
    expect(page).toBeDefined();
    expect(printStructural(page!).replace(/\s+/g, " ")).toContain('requires currentUser.id != ""');
  });

  it("validates clean", async () => {
    const { diagnostics } = await parseString(SOURCE, { validate: true });
    expect(lspCodes(diagnostics)).toEqual([]);
  });
});
