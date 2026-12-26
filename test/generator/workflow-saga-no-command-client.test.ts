// An event-only saga
// (`create(e: Event) by …`) has no `POST /workflows/<wf>` route on any backend
// (the shared `emitsCommandRoute` rule), so no frontend may emit a request
// schema / call helper / service method that POSTs to it — dead code that 404s
// if called.  The saga's read-only instance hooks stay.

import { describe, expect, it } from "vitest";
import type { WorkflowIR } from "../../src/ir/types/loom-ir.js";
import { frontendRequestNames } from "../../src/ir/util/request-names.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";

const SYS = (opts: {
  withCommand: boolean;
  target: string;
  design: string;
  /** Add a hand-written page with a form for the saga's (absent) start. */
  page?: boolean;
}) =>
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
    ui W ${opts.target === "react" ? "has pages(of: [SApi]), home " : ""}{
      framework: ${opts.target}
      ${opts.target === "react" ? "" : 'page Home { route: "/" body: Text { "Policies" } }'}
      ${opts.page ? 'page Rp { route: "/rp" body: Card(WorkflowForm(SApi.startReplicatePolicies)) }' : ""}
    }
    storage primary { type: postgres }
    resource a { for: A, kind: state, use: primary }
    api SApi has routes(of: S)
    deployable api { platform: node, contexts: [A], dataSources: [a], port: 3000, serves: SApi }
    deployable web { platform: web, targets: api, ui: W, port: 3001, design: ${opts.design} }
  }
`);

/** The four static-bundle frontends emit a `workflows.ts` API module. */
const MODULE_FRONTENDS = [
  { target: "react", design: "shadcn", path: "web/src/api/workflows.ts" },
  { target: "vue", design: "vuetify", path: "web/src/api/workflows.ts" },
  { target: "svelte", design: "shadcnSvelte", path: "web/src/lib/api/workflows.ts" },
  { target: "angular", design: "angularMaterial", path: "web/src/api/workflows.ts" },
];

/** A POST to the saga's command route, in any of the emitted spellings. */
const SAGA_POST = /\/workflows\/replicate_policies[`"']/;

function webText(files: Map<string, string>): string {
  return [...files.entries()]
    .filter(([p]) => p.startsWith("web/"))
    .map(([, c]) => c)
    .join("\n");
}

describe("an event-only saga gets no frontend command call helper", () => {
  for (const fe of MODULE_FRONTENDS) {
    it(`${fe.target}: the command workflow keeps its call; the saga keeps only its instance reads`, async () => {
      const files = await generateSystemFiles(SYS({ withCommand: true, ...fe }));
      const mod = files.get(fe.path);
      expect(mod, `${fe.path} emitted`).toBeDefined();
      expect(mod).toContain("/workflows/cmd");
      expect(mod).toMatch(/CmdRequest/);
      expect(mod).not.toMatch(SAGA_POST);
      expect(mod).not.toMatch(/ReplicatePoliciesRequest|useReplicatePoliciesWorkflow/);
      // The saga is observable — its instance reads stay.
      expect(mod).toContain("/workflows/replicate_policies/instances");
      expect(webText(files)).not.toMatch(SAGA_POST);
    });

    it(`${fe.target}: with only the saga, no mutation import is left dangling`, async () => {
      const files = await generateSystemFiles(SYS({ withCommand: false, ...fe }));
      const mod = files.get(fe.path) ?? "";
      expect(mod).not.toMatch(SAGA_POST);
      expect(mod).not.toMatch(/useMutation|createMutation|injectMutation/);
      expect(mod).toContain("/workflows/replicate_policies/instances");
    });
  }

  it("request-name minting ignores an event-only saga (it publishes no `<Wf>Request`)", () => {
    // `createFoo` collides with aggregate Foo's `CreateFoo` and falls back to
    // `WorkflowCreateFoo` — unless a saga still "prefers" that spelling.
    const cmd = (name: string) =>
      ({ name, creates: [{ name: null, triggerKind: "command" }] }) as unknown as WorkflowIR;
    const saga = (name: string) =>
      ({ name, creates: [{ name: null, triggerKind: "event" }] }) as unknown as WorkflowIR;
    const names = frontendRequestNames(
      [{ name: "Foo", operations: [] }],
      [cmd("createFoo"), saga("workflowCreateFoo")],
    );
    expect(names.workflow("createFoo")).toBe("WorkflowCreateFoo");
  });
});

// A hand-written form for the saga's start has nothing to submit to: the walker
// gives up visibly instead of wiring a call to the non-existent route.
describe("WorkflowForm over an event-only saga gives up", () => {
  it("react", async () => {
    const files = await generateSystemFiles(
      SYS({ withCommand: true, page: true, target: "react", design: "shadcn" }),
    );
    expect(files.get("web/src/pages/rp.tsx")).toMatch(
      /codegen:unrendered \[page-ref-unreachable\] WorkflowForm/,
    );
    const all = [...files.values()].join("\n");
    expect(all).not.toMatch(SAGA_POST);
    expect(all).not.toMatch(
      /useReplicatePoliciesWorkflow|runReplicatePolicies|ReplicatePoliciesWorkflowForm|run_replicate_policies/,
    );
  });
});
