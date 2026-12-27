// Regression: a macro ref-list argument (`has pages(of: [SalesApi])`)
// names an `api` declared in a *sibling* file.  Those refs are resolved
// by name during the pre-link expansion pass — they are NOT Langium
// cross-references — so the default affected-doc computation never
// re-validates the macro-host document when the sibling file later loads.
//
// Before the fix that left a stale "references unknown Api" error on the
// header line of multi-file projects (e.g. the Acme ERP example, whose
// `deploy.ddd` builds pages over contexts declared in sales.ddd / inventory.ddd /
// …) whenever the host was indexed before its siblings.
//
// The fix: the expander stays silent about unresolved refs (they may just not
// have loaded yet) and the validator re-resolves them against the settled
// workspace on every (re)validation, while an `isAffected` override re-runs
// that validation when the workspace document set changes.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDddServices } from "../../src/language/ddd-module.js";
import { diagText } from "../_helpers/diagnostics.js";
import { generateSystemFilesFromProject } from "../_helpers/generate.js";

const UNKNOWN_API = /references unknown Api/;

describe("cross-file macro ref-list resolution", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-xfile-scaffold-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function harness() {
    const shared = createDddServices(NodeFileSystem).shared;
    const uri = (rel: string): URI => URI.file(path.join(dir, rel));
    const open = async (rel: string, text: string): Promise<void> => {
      fs.writeFileSync(path.join(dir, rel), text);
      const doc = shared.workspace.LangiumDocumentFactory.fromString(text, uri(rel));
      shared.workspace.LangiumDocuments.addDocument(doc);
      await shared.workspace.DocumentBuilder.update([uri(rel)], []);
    };
    const remove = async (rel: string): Promise<void> => {
      fs.rmSync(path.join(dir, rel));
      await shared.workspace.DocumentBuilder.update([], [uri(rel)]);
    };
    const errors = (rel: string, match: RegExp): string[] =>
      (shared.workspace.LangiumDocuments.getDocument(uri(rel))?.diagnostics ?? [])
        .filter((d) => (d.severity ?? 4) <= 2 && match.test(diagText(d)))
        .map(diagText);
    const macroErrors = (rel: string): string[] => errors(rel, UNKNOWN_API);
    return { open, remove, errors, macroErrors };
  }

  const SALES = `subdomain Sales {
    context Orders has handlers { aggregate Order is optimisticallyConcurrent { name: string } }
  }
  api SalesApi has routes(of: Sales)`;

  it("clears the error once the sibling file is indexed", async () => {
    const { open, macroErrors } = harness();
    // Host opens FIRST — its only link to SalesApi is the (untracked) macro arg.
    await open(
      "main.ddd",
      `import "./sales.ddd"\nsystem S { }\nui Web has pages(of: [SalesApi]) { }\n`,
    );
    expect(macroErrors("main.ddd")).toHaveLength(1);

    // The sibling lands later: the host must re-validate and clear.
    await open("sales.ddd", SALES);
    expect(macroErrors("main.ddd")).toEqual([]);
  });

  it("keeps erroring on a genuinely unknown api after unrelated edits", async () => {
    const { open, macroErrors } = harness();
    await open("main.ddd", `system S { }\nui Web has pages(of: [TypoApi]) { }\n`);
    expect(macroErrors("main.ddd")).toHaveLength(1);

    // An unrelated sibling appears — the bogus ref must NOT be silently hidden.
    await open("sales.ddd", SALES);
    expect(macroErrors("main.ddd")).toHaveLength(1);
  });

  it("re-errors when the resolved provider file is removed", async () => {
    const { open, remove, macroErrors } = harness();
    await open("sales.ddd", SALES);
    await open(
      "main.ddd",
      `import "./sales.ddd"\nsystem S { }\nui Web has pages(of: [SalesApi]) { }\n`,
    );
    // Clean to start with — SalesApi resolves.
    expect(macroErrors("main.ddd")).toEqual([]);

    // Deleting the provider must re-validate the host (its refs tracked its
    // document) and surface the now-dangling ref — not leave a stale green.
    await remove("sales.ddd");
    expect(macroErrors("main.ddd")).toHaveLength(1);
  });

  // A page body referencing a top-level `component` by name is the *same* class
  // of by-name cross-document reference as a macro arg (resolved in the
  // validator against the workspace index, not via Langium's linker), and is
  // re-validated through the same affected-doc path (the `loom.unknown-builder-type`
  // hungry-retry).  This is what the ERP example's deploy.ddd relies on.
  it("clears a cross-file top-level component reference once its file loads", async () => {
    const { open, errors } = harness();
    const UNKNOWN_BUILDER = /Unknown builder type 'Banner'/;

    // Page uses `Banner`, declared in a sibling that hasn't loaded yet.
    await open(
      "main.ddd",
      `system S { }\nui Web {\n  page Home { route: "/"  body: Stack { Banner { } } }\n}\n`,
    );
    expect(errors("main.ddd", UNKNOWN_BUILDER)).toHaveLength(1);

    // The component's file lands later: the page must re-validate and clear.
    await open("lib.ddd", `component Banner { body: Text { "hi" } }\n`);
    expect(errors("main.ddd", UNKNOWN_BUILDER)).toEqual([]);
  });
});

describe("a ui in a file of its own", () => {
  const UI = "ui Web has pages(of: [SalesApi]), home { framework: react }";
  const model = (ui: string) => `system Shop {
  subdomain Sales { context Orders has handlers {
    aggregate Item has crud { name: string }
    event Asked { sku: string }
    workflow Restock { sku: string  create(sku: string) { emit Asked { sku: sku } } }
  } }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable api { platform: node, contexts: [Orders], dataSources: [st], serves: SalesApi, port: 3000 }
  ${ui}
  deployable web { platform: web, design: shadcn, targets: api, ui: Web { SalesApi: api }, port: 3001 }
}`;

  it("generates the app it does beside its deployable", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-xfile-ui-"));
    try {
      const generate = async (name: string, main: string, ui?: string) => {
        const at = path.join(dir, name);
        fs.mkdirSync(at);
        if (ui) fs.writeFileSync(path.join(at, "ui.ddd"), ui);
        fs.writeFileSync(path.join(at, "main.ddd"), main);
        return generateSystemFilesFromProject(path.join(at, "main.ddd"));
      };
      const one = await generate("one", model(UI));
      const split = await generate("split", `import "./ui.ddd"\n${model("")}`, UI);
      const pages = [...one].filter(([p]) => p.startsWith("web/src/"));
      expect(pages.length).toBeGreaterThan(10);
      expect([...split].filter(([p]) => p.startsWith("web/src/"))).toEqual(pages);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
