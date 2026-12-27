import { describe, expect, it } from "vitest";
import {
  HEEX_HOST_STATE_PRIMITIVES,
  hostStatefulComponents,
} from "../../../src/ir/util/heex-component-host-state.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

// ---------------------------------------------------------------------------
// A HEEx function component is a pure render function with no process of its
// own, so a form / QueryView / Table / FileUpload / Chart written inside one
// needs the HOST LiveView to supply its assign, its `allow_upload/3` and its
// `handle_event/3` clause.  A component that (transitively) renders one is
// therefore INLINED into its caller by the walker: its bindings register on the
// host page, and no function component is emitted for it.
//
// Without the inlining the markup compiles (`mix compile --warnings-as-errors`)
// and raises on page load for the assign that was never made, so each case below
// asserts the binding is on the host.
// ---------------------------------------------------------------------------

/** component body → a marker that must appear in the host LiveView. */
const CASES: Record<string, { body: string; host: string[] }> = {
  Table: {
    body: 'Table { rows: lines, page: pg, pageSize: 3, Column { "Name", c => Text { c.name } } }',
    // The page cursor is the component's own state: lifted under its namespaced assign.
    host: ['handle_event("__page"', "assign(socket, :inner_pg, page)"],
  },
  FileUpload: {
    body: "FileUpload { bind: pic }",
    // The upload key, the progress consumer and the FileRef write-back all use
    // the component's namespaced state assign.
    host: [
      "allow_upload(:inner_pic,",
      "defp handle_inner_pic_progress(:inner_pic,",
      "assign(socket, :inner_pic, file_ref)",
    ],
  },
};

/** The members a component cannot hold here: each names an api operation, a
 *  projection or a query, and LiveView renders no api call. */
const API_BOUND = [
  "Chart",
  "CreateForm",
  "DestroyForm",
  "OperationForm",
  "QueryView",
  "WorkflowForm",
];

const src = (componentBody: string): string =>
  bindUiApis(`
system Demo {
  subdomain S {
    context C has handlers {
      aggregate Customer has crud {
        name: string
        avatar: File?
        operation rename(n: string) { name := n }
      }
      valueObject Line { name: string }
    }
  }
  api CApi has routes(of: S)
  ui Web {
    component Inner() {
      state { shown: bool = false  pg: int = 1  pic: File  lines: Line[] }
      body: ${componentBody}
    }
    page Home { route: "/customers/new" body: Inner() }
    page Detail(id: Customer id) { route: "/customers/:id" body: Text { "d" } }
  }
  storage primary { type: postgres }
  storage blobs { type: localDisk }
  resource cState { for: C, kind: state, use: primary }
  resource cBlobs { for: C, kind: objectStore, use: blobs }
  deployable phoenixApp {
    platform: elixir design: coreComponents contexts: [C] dataSources: [cState, cBlobs] serves: CApi
    ui: Web port: 4000
  }
}
`);

async function gen(
  componentBody: string,
): Promise<{ host: string; components: string; all: Map<string, string> }> {
  const all = await generateSystemFiles(src(componentBody));
  const find = (suffix: string): string => {
    for (const [p, c] of all) if (p.endsWith(suffix)) return c;
    throw new Error(`${suffix} not generated`);
  };
  return { host: find("/home_live.ex"), components: find("/ui_components.ex"), all };
}

describe("a host-state primitive inside a HEEx component is hoisted to the host LiveView", () => {
  for (const [primitive, { body, host }] of Object.entries(CASES)) {
    it(`${primitive} in a component registers its binding on the host page`, async () => {
      const out = await gen(body);
      for (const marker of host) expect(out.host).toContain(marker);
      // The component is inlined, not invoked: no function component exists for
      // it, and the page renders its markup directly.
      expect(out.components).not.toContain("def inner(");
      expect(out.host).not.toContain("UiComponents.inner");
    });
  }

  it("the inlined set is exactly the documented primitive set — a new member needs its own case or a place in API_BOUND", () => {
    expect([...HEEX_HOST_STATE_PRIMITIVES].sort()).toEqual(
      [...Object.keys(CASES), ...API_BOUND].sort(),
    );
  });

  it("leaves a display-only component a function component", async () => {
    const out = await gen('Stack { Text { "hi" }, Text { shown } }');
    expect(out.components).toContain("def inner(");
    expect(out.host).toContain("UiComponents.inner");
  });

  it("inlines a component that merely renders a host-stateful one", () => {
    // Pure IR predicate: Outer calls Inner (stateful), Plain calls nothing.
    const ui = {
      components: [
        { name: "Inner", extern: false, body: { kind: "call", name: "CreateForm", args: [] } },
        { name: "Outer", extern: false, body: { kind: "call", name: "Inner", args: [] } },
        { name: "Plain", extern: false, body: { kind: "call", name: "Text", args: [] } },
      ],
    } as never;
    expect([...hostStatefulComponents(ui)].sort()).toEqual(["Inner", "Outer"]);
  });

  it("leaves a form component a component on React", async () => {
    const files = await generateSystemFiles(`
      system Demo2 {
        subdomain S { context C has handlers { aggregate Customer is optimisticallyConcurrent, has crud { name: string } } }
        api CApi has routes(of: S)
        ui Web {
          component Inner() { body: CreateForm { CApi.createCustomer } }
          page Home { route: "/" body: Inner() }
        }
        storage primary { type: postgres }
        resource cState { for: C, kind: state, use: primary }
        deployable api { platform: node contexts: [C] dataSources: [cState] serves: CApi port: 4000 }
        deployable web { platform: web design: shadcn targets: api ui: Web { CApi: api } port: 3000 }
      }
    `);
    const home = [...files].find(([k]) => k.endsWith("/pages/home.tsx"))?.[1];
    expect(home).toContain("<Inner");
    expect([...files.keys()].some((k) => k.endsWith("/components/Inner.tsx"))).toBe(true);
  });
});
