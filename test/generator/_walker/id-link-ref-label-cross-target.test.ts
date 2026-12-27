// ---------------------------------------------------------------------------
// IdLink labels a cross-aggregate reference with the referenced record's
// `display` — cross-frontend gate.
//
// The label cannot be a `useProjectById` in the page — the link sits in a
// table-row loop, and a hook per row breaks the rules-of-hooks — so each target
// wraps the pack's truncated-id label in a per-cell CHILD that owns the read
// (TanStack / Riverpod / a promise cache dedupe repeated ids), with the
// truncated id kept as the loading / error / no-display fallback.
//
// What this pins, per frontend:
//   1. a reference to a `display`-carrying aggregate is wrapped, in BOTH a table
//      cell and a record's own field, with the truncated id INSIDE the wrap;
//   2. the child's runtime file is emitted and the page imports it;
//   3. the row's link to ITSELF (an id column) is NOT wrapped;
//   4. a link to an aggregate WITHOUT `display` has no wrap and no runtime file.
//
// React's pages are scaffolded from the api; the other frontends show records
// handed to a component or held in page state.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";
import { recordMarkup } from "./record-markup.js";

/** feliz and flutter host their own framework; the other frontends are a
 *  `platform: web` bundle rendering the framework the ui names. */
const selfHosted = (target: string): boolean => target === "feliz" || target === "flutter";
const platformOf = (target: string): string => (selfHosted(target) ? target : "web");
const frameworkClause = (target: string): string =>
  selfHosted(target) ? "" : `framework: ${target}`;

const displaySystem = (target: string): string =>
  bindUiApis(`
  system Library {
    subdomain Core {
      context Projects has handlers {
        aggregate Project has crud {
          name: string
          derived display: string = name
        }
        aggregate Task has crud {
          title: string
          project: Project id
          derived display: string = title
        }
      }
    }
    ui WebApp ${
      target === "react"
        ? "has pages(of: [CoreApi]), home { framework: react }"
        : `{ ${frameworkClause(target)} ${recordMarkup(target, "Task", {
            columns: `Column { "Id", o => IdLink { o.id, of: Task } },
              Column { "Project", o => IdLink { o.project, of: Project } }`,
            record: "IdLink { entry.project, of: Project }",
          })} }`
    }
    storage primary { type: postgres }
    resource appState { for: Projects, kind: state, use: primary }
    api CoreApi has routes(of: Core)
    deployable api { platform: node, contexts: [Projects], dataSources: [appState], port: 3000, serves: CoreApi }
    deployable web { platform: ${platformOf(target)}${designClauseFor(target)}, targets: api, ui: WebApp, port: 3001 }
  }

language Domain { term Project { plural: Projects } term Task { plural: Tasks } }
`);

/** No `display` on `Customer` — so no `X id` FIELD may point at it from a
 *  ui-mounting deployable (`loom.ui-id-ref-no-display`); the only way to link
 *  to one is a hand-written `IdLink`, which is the fallback case. */
const noDisplaySystem = (target: string): string =>
  bindUiApis(`
  system S {
    subdomain M {
      context C has handlers {
        aggregate Customer { name: string }
      }
    }
    ui WebApp {
      ${frameworkClause(target)}
      page CustomerLink(customerId: string) {
        route: "/customer-link/:customerId"
        body:  IdLink { customerId, of: Customer }
      }
    }
    storage loomDb { type: postgres }
    resource cState { for: C, kind: state, use: loomDb }
    api MApi has routes(of: M)
    deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi }
    deployable web { platform: ${platformOf(target)}${designClauseFor(target)}, targets: api, ui: WebApp, port: 3001 }
  }

language Domain { term Customer { plural: Customers } }
`);

interface Case {
  target: string;
  /** The runtime file the child lives in. */
  runtime: string;
  /** The wrapped list cell — the truncated id must sit INSIDE the wrap. */
  listWrap: RegExp;
  /** The wrapped field of one record. */
  recordWrap: RegExp;
  /** The page-side import of the child. */
  importLine: RegExp;
  /** A wrap around the row's own `id` link (must NOT appear). */
  selfWrap: RegExp;
  /** The wrap's opening token (must not appear in the no-display output). */
  token: string;
}

const CASES: readonly Case[] = [
  {
    target: "react",
    runtime: "web/src/lib/ref-label.tsx",
    listWrap:
      /<RefLabel path="\/projects\/" id=\{ row\.project \}><IdValue id=\{ row\.project \} \/><\/RefLabel>/,
    recordWrap:
      /<RefLabel path="\/projects\/" id=\{ task\.data\.project \}><IdValue id=\{ task\.data\.project \} \/><\/RefLabel>/,
    importLine: /import \{ RefLabel \} from "\.\.\/\.\.\/lib\/ref-label";/,
    selfWrap: /<RefLabel path="\/tasks\/"/,
    token: "RefLabel",
  },
  {
    target: "vue",
    runtime: "web/src/components/RefLabel.vue",
    listWrap:
      /<RefLabel path="\/projects\/" :id="row\.project">\{\{ shortId\(row\.project\) \}\}<\/RefLabel>/,
    recordWrap: /<RefLabel path="\/projects\/" :id="entry\.project">/,
    importLine: /import RefLabel from "\.\/RefLabel\.vue";/,
    selfWrap: /<RefLabel path="\/tasks\/"/,
    token: "RefLabel",
  },
  {
    target: "svelte",
    runtime: "web/src/lib/components/RefLabel.svelte",
    listWrap:
      /<RefLabel path="\/projects\/" id=\{ row\.project \}><code[^>]*>\{formatId\(row\.project\)\}<\/code><\/RefLabel>/,
    recordWrap: /<RefLabel path="\/projects\/" id=\{ entry\.project \}>/,
    importLine: /import RefLabel from "\$lib\/components\/RefLabel\.svelte";/,
    selfWrap: /<RefLabel path="\/tasks\/"/,
    token: "RefLabel",
  },
  {
    target: "angular",
    runtime: "web/src/lib/ref-label.ts",
    listWrap:
      /<app-ref-label path="\/projects\/" \[refId\]='row\.project'>\{\{ shortId\(row\.project\) \}\}<\/app-ref-label>/,
    recordWrap: /<app-ref-label path="\/projects\/" \[refId\]='entry\.project'>/,
    importLine:
      /import \{ RefLabel \} from "\.\.\/\.\.\/lib\/ref-label";[\s\S]*imports: \[[^\]]*\bRefLabel\b/,
    selfWrap: /<app-ref-label path="\/tasks\/"/,
    token: "app-ref-label",
  },
  {
    target: "feliz",
    runtime: "web/src/App.fs",
    listWrap:
      /prop\.children \[ RefLabel\.view "\/projects\/" \(row\.project\) \(Html\.text \(string \(row\.project\)\)\) \]/,
    recordWrap: /RefLabel\.view "\/projects\/" \(entry\.project\)/,
    importLine: /module RefLabel =/,
    selfWrap: /RefLabel\.view "\/tasks\/"/,
    token: "RefLabel",
  },
  {
    target: "flutter",
    runtime: "web/lib/ref_label.dart",
    listWrap:
      /child: RefLabel\(path: '\/projects\/\$\{row\.project\}', fallback: Text\(row\.project\.toString\(\)\)\)/,
    recordWrap: /RefLabel\(path: '\/projects\/\$\{entry\.project\}'/,
    importLine: /import '\.\.\/ref_label\.dart';/,
    selfWrap: /RefLabel\(path: '\/tasks\//,
    token: "RefLabel",
  },
];

function allFiles(files: Map<string, string>): string {
  let all = "";
  for (const content of files.values()) all += `\n${content}`;
  return all;
}

describe("IdLink — a reference to a `display`-carrying aggregate renders its label", () => {
  for (const c of CASES) {
    it(`${c.target}: a cell and a record field wrap the truncated id in the per-cell label child`, async () => {
      const files = await generateSystemFiles(displaySystem(c.target));
      const out = allFiles(files);
      expect(out).toMatch(c.listWrap);
      expect(out).toMatch(c.recordWrap);
      expect(out).toMatch(c.importLine);
      // The runtime is emitted, and it reads the wire `display`.
      expect(files.get(c.runtime), `${c.runtime} emitted`).toBeDefined();
      expect(files.get(c.runtime)).toContain("display");
      // The scaffold's id column links the row to ITSELF — no by-id read there.
      expect(out).not.toMatch(c.selfWrap);
    });

    it(`${c.target}: a link to an aggregate WITHOUT display keeps the truncated id, no child`, async () => {
      const files = await generateSystemFiles(noDisplaySystem(c.target));
      const out = allFiles(files);
      expect(out).toContain("/customers/");
      expect(out).not.toContain(c.token);
      if (c.target !== "feliz") expect(files.get(c.runtime)).toBeUndefined();
    });
  }
});
