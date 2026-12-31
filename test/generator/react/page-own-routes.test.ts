// The Playwright page objects of pages an author wrote under a generated page's name
// open the routes those pages declare.  String tier: no suite runs these page objects
// against such pages.  `test/behavioral/plain-page-ui` opens the pages themselves.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const source = `system Shop {
  subdomain Core { context Work has handlers {
    aggregate Task has crud { title: string  derived display: string = title }
    aggregate Tag has crud { name: string  task: Task id }
    workflow HoldTask { create(task: Task id) { let found = Task.get(task) } }
  } }
  api CoreApi has routes(of: Core)
  ui Web has pages(of: [CoreApi]) {
    page HoldTaskWorkflow() { route: "/hold" body: WorkflowForm { CoreApi.startHoldTask } }
    area Tasks {
      page List() { route: "/mine" body: Text { "mine" } }
      page Detail(task: Task id) { route: "/t/:task/open" body: Text { "one" } }
    }
  }
  storage primary { type: postgres }
  resource workState { for: Work, kind: state, use: primary }
  deployable api { platform: node, contexts: [Work], resources: [workState], serves: CoreApi, port: 3000 }
  deployable web { platform: web, targets: api, ui: Web { CoreApi: api }, port: 3001, design: shadcn }
}
language Domain { term Task { plural: Tasks } term Tag { plural: Tags } }
`;

describe("pages at routes of their own", () => {
  it("are what the page objects, the forms and the reference links open", async () => {
    const files = await generateSystemFiles(source);
    const at = (path: string): string => files.get(`web/${path}`)!;
    const task = at("e2e/pages/task.ts");
    expect(task).toContain('static readonly url = "/mine"');
    expect(task).toContain("goto(`/t/${this.id}/open`)");
    expect(at("e2e/pages/workflows/hold-task.ts")).toContain('static readonly url = "/hold"');
    expect(at("src/pages/tasks/new.tsx")).toContain("navigate(`/t/${created.id}/open`)");
    expect(at("src/pages/tags/list.tsx")).toMatch(/to=\{`\/t\/\$\{ [^}]*task[^}]* \}\/open`\}/);
    const dead = [...files].filter(
      ([p, text]) => p.startsWith("web/") && /\/tasks\/\$\{/.test(text),
    );
    expect(dead.map(([p]) => p).filter((p) => !p.includes("/api/"))).toEqual([]);
  });

  it("show a reference without a link where the page asks for more than the record", async () => {
    const files = await generateSystemFiles(
      source.replace(
        'Detail(task: Task id) { route: "/t/:task/open"',
        'Detail(task: Task id, tab: string) { route: "/t/:task/:tab"',
      ),
    );
    const list = files.get("web/src/pages/tags/list.tsx")!;
    expect(list).toContain("<IdValue id={ row.task }");
    expect(list).not.toMatch(/to=\{`\/(t|tasks)\//);
  });
});
