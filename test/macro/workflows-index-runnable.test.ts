// Regression for claims D12: the scaffolded Workflows index lists only
// workflows that have a command-triggered starter.  An event-only saga
// (`create(e: Event) by …`) has no `/workflows/<wf>` run page, so a "Run →"
// card for it linked to a route that does not exist.  The saga keeps its
// instance list/detail pages; when every workflow is event-only there is no
// index at all (no empty page, no dangling `/workflows` link).

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";

const SYS = (opts: { withCommand: boolean; framework: string; design: string }) =>
  bindUiApis(`
  system R { subdomain S { context A has handlers {
    aggregate P has crud { name: string  derived display: string = name  operation go() { emit Went { p: id } } }
    aggregate R2 { p: P id }
    event Went { p: P id }
    ${opts.withCommand ? "workflow Cmd { create(n: string) { send AddP { name: n } } }" : ""}
    command AddP { name: string }
    commandHandler AddPHandler(cmd: AddP) { let p = P.create(name: cmd.name) }
    command AddR2 { p: P id }
    commandHandler AddR2Handler(cmd: AddR2): R2 id {
      let o = R2.create(p: cmd.p)
      return o.id
    }

    workflow replicatePolicies { p: P id  create(e: Went) by e.p { send AddR2 { p: e.p } } }
  } }
    ui W has scaffold(subdomains: [S]) { framework: ${opts.framework} }
    storage primary { type: postgres }
    resource a { for: A, kind: state, use: primary }
    api SApi has routes(of: S)
    deployable api { platform: node, contexts: [A], dataSources: [a], port: 3000, serves: SApi }
    deployable web { platform: web, targets: api, ui: W, port: 3001, design: ${opts.design} }
  }
`);

const FRONTENDS = [
  { framework: "react", design: "mantine" },
  { framework: "vue", design: "vuetify" },
  { framework: "svelte", design: "shadcnSvelte" },
  { framework: "angular", design: "angularMaterial" },
];

/** Every emitted web file, concatenated (the index's path differs per framework). */
function webText(files: Map<string, string>): string {
  return [...files.entries()]
    .filter(([p]) => p.startsWith("web/") && !p.includes("/e2e/"))
    .map(([, c]) => c)
    .join("\n");
}

describe("scaffolded workflows index — only command-startable workflows get a Run card (claims D12)", () => {
  for (const fe of FRONTENDS) {
    it(`${fe.framework}: lists Cmd, omits the event-only saga, keeps its instance pages`, async () => {
      const text = webText(await generateSystemFiles(SYS({ withCommand: true, ...fe })));
      expect(text).toContain("workflows-index");
      expect(text).toContain("workflow-card-cmd");
      expect(text).toContain("workflow-cmd-run");
      expect(text).not.toContain("workflow-card-replicate_policies");
      expect(text).not.toContain("workflow-replicate_policies-run");
      // The saga's instance surface is untouched.
      expect(text).toContain("/workflows/replicate_policies/instances");
    });

    it(`${fe.framework}: only event-only workflows → no index page and no /workflows link`, async () => {
      const text = webText(await generateSystemFiles(SYS({ withCommand: false, ...fe })));
      expect(text).not.toContain("workflows-index");
      expect(text).not.toContain("workflow-card-replicate_policies");
      expect(text).not.toMatch(/["'(]\/workflows["')]/);
      expect(text).toContain("/workflows/replicate_policies/instances");
    });
  }
});
