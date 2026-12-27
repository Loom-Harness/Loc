// ---------------------------------------------------------------------------
// FileLink display primitive — cross-frontend render gate.
//
// A `File` field in a list/detail cell renders through the closed `FileLink`
// primitive: a plain HTML download anchor (`<a href={ref.url}
// download>{ref.key}</a>`), null-guarded so an optional `File?` that is unset
// shows an em-dash.  Deliberately NOT a design-system component (a file
// download is a native anchor), so the JSX/markup frontends build it inline via
// the target markup seams (no per-pack template); Phoenix/HEEx renders it
// through its own `renderFileLink` override.
//
// This proves the anchor + null-guard actually render end-to-end on React, Vue,
// Svelte, Angular and Phoenix (HEEx) — an aggregate with BOTH a required `File`
// and an optional `File?`.  React's pages are scaffolded from the api; the other
// frontends show a record handed to a component.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { buildLoomModel, generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";
import { recordMarkup } from "./record-markup.js";

const LINKS = { record: "FileLink { entry.blob }, FileLink { entry.thumbnail }" };

/** An aggregate with a required `File` (`blob`) and an optional `File?`
 *  (`thumbnail`), rendered by `frontend`. */
const fileSystem = (frontend: string): string =>
  bindUiApis(`
  system FileDemo {
    subdomain Media {
      context Docs has handlers {
        aggregate Attachment has crud {
          title: string
          blob: File
          thumbnail: File?
        }
      }
    }
    ui Web ${
      frontend === "react"
        ? "has pages(of: [DocsApi]), home { framework: react }"
        : `{ framework: ${frontend} ${recordMarkup(frontend, "Attachment", LINKS)} }`
    }
    api DocsApi has routes(of: Media)
    storage primary { type: postgres }
    storage uploads { type: localDisk }
    resource docsState { for: Docs, kind: state, use: primary }
    resource docsFiles { for: Docs, kind: objectStore, use: uploads }
    deployable api {
      platform: node, contexts: [Docs], dataSources: [docsState, docsFiles],
      serves: DocsApi, port: 4300
    }
    deployable web { platform: web${designClauseFor(frontend)}, targets: api, hosts: Web }
  }
`);

/** Elixir needs the api served over the deployable + a display-deriving
 *  aggregate; a distinct shape keeps the Phoenix host valid. */
const phoenixFileSystem = (): string =>
  bindUiApis(`
  system FileDemo {
    subdomain Media {
      context Docs has handlers {
        aggregate Attachment is optimisticallyConcurrent, has crud {
          title: string
          blob: File
          thumbnail: File?
        }
      }
    }
    ui Web { ${recordMarkup("elixir", "Attachment", LINKS)} }
    api DocsApi has routes(of: Media)
    storage primary { type: postgres }
    storage uploads { type: localDisk }
    resource docsState { for: Docs, kind: state, use: primary }
    resource docsFiles { for: Docs, kind: objectStore, use: uploads }
    deployable phoenixApp {
      platform: elixir design: coreComponents, contexts: [Docs], dataSources: [docsState, docsFiles],
      serves: DocsApi, ui: Web, port: 4000
    }
  }
`);

/** Concatenate every generated file so the assertions stay path-agnostic. */
function allFiles(files: Map<string, string>): string {
  let all = "";
  for (const content of files.values()) all += `\n${content}`;
  return all;
}

describe("FileLink — JSX/markup frontends render a null-guarded download anchor", () => {
  // React + Svelte share JSX's `href={…}`/`{…}`; Vue + Angular bind + interpolate.
  //
  // The ref reads are OPTIONAL-CHAINED (`blob?.url`).  They sit inside the
  // anchor's own truthiness guard, so `?.` never changes what renders — but a
  // type-checker has to be able to see that, and Angular narrows across no
  // member chain rooted at a signal call.  `?.` is the one spelling that is
  // correct for all four.
  const JSX_FAMILY: ReadonlyArray<{
    target: string;
    href: RegExp;
    label: RegExp;
    read?: string;
  }> = [
    {
      target: "react",
      // The reference pair saves and shows a file under the name it was uploaded with.
      href: /<a href=\{[\w.]+\.blob\?\.url\} download=\{[\w.]+\.blob\?\.name \?\? true\}/,
      label: /\{[\w.]+\.blob\?\.name \?\? .*\}<\/a>/,
      read: "name",
    },
    {
      target: "svelte",
      href: /<a href=\{[\w.]+\.blob\?\.url\} download>/,
      label: /\{[\w.]+\.blob\?\.key\}<\/a>/,
    },
    {
      target: "vue",
      href: /<a :href="[\w.]+\.blob\?\.url" download>/,
      label: /\{\{ [\w.]+\.blob\?\.key \}\}<\/a>/,
    },
    {
      target: "angular",
      href: /<a \[href\]="[\w.]+\.blob\?\.url" download>/,
      label: /\{\{ [\w.]+\.blob\?\.key \}\}<\/a>/,
    },
  ];

  for (const { target, href, label, read = "key" } of JSX_FAMILY) {
    it(`${target}: the required File renders a download anchor`, async () => {
      const out = allFiles(await generateSystemFiles(fileSystem(target)));
      expect(out).toMatch(href);
      expect(out).toMatch(label);
      // The em-dash null placeholder rides a bare <span> (covers both fields).
      expect(out).toContain("<span>—</span>");
      // The optional File? cell is NOT skipped — it renders its own anchor.
      expect(out).toContain("thumbnail?.url");
      expect(out).toContain(`thumbnail?.${read}`);
    });
  }
});

describe("FileLink — Phoenix/HEEx renders a null-guarded anchor", () => {
  it("emits an `<a href download>` guarded by an EEx `if`", async () => {
    const out = allFiles(await generateSystemFiles(phoenixFileSystem()));
    // Required File cell — a plain download anchor over the FileRef map.
    expect(out).toMatch(/<%= if [\w.@]+\.blob do %><a href=\{[\w.@]+\.blob\["url"\]\} download>/);
    expect(out).toContain('.blob["key"] %></a>');
    // Optional File? cell is not skipped.
    expect(out).toContain('.thumbnail["url"]');
  });
});

describe("FileLink — `label:` on a frozen target", () => {
  const refusals = async (design: string): Promise<string> => {
    const src = fileSystem("react")
      .replace(/design: \w+/, `design: ${design}`)
      .replace(
        "framework: react ",
        `framework: react page One(id: Attachment id) { route: "/one/:id" body: QueryView { of: DocsApi.getAttachmentById(id: id), single: true, data: a => FileLink { a.blob, label: "Signed copy" } } }`,
      );
    return validateLoomModel(await buildLoomModel(src))
      .filter((d) => d.severity === "error")
      .map((d) => `${d.code} ${d.message}`)
      .join("\n");
  };

  it("is refused on a frozen pack and accepted on the reference pair", async () => {
    const frozen = await refusals("mantine");
    expect(frozen).toContain("loom.target-frozen-unsupported");
    expect(frozen).toContain("`FileLink`'s `label:`");
    expect(await refusals("shadcn")).toBe("");
  });
});
