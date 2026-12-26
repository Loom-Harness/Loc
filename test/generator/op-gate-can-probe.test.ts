// A `when`-gated operation's trigger honours the backend's `can_<op>` probe on
// EVERY walker frontend.
//
// Every backend serves `GET /<plural>/{id}/can_<op>` → `{ allowed }` for an op
// with a `when <pred>` state gate (docs/criterion.md).  The generated UIs never
// asked it: the op button on a scaffolded Detail page was always enabled, and a
// click on an already-done record opened the dialog only to end in a 409 toast.
//
// The scaffolded Detail page is the repro (a `Modal { OperationForm }` per op),
// so the property is pinned there, on each frontend and on each React pack shape
// (mantine renders the trigger at the call site; shadcn/mui/chakra inside the
// op-modal component).  `rename` is the ungated control: it must cost no probe.
//
// ONE file across frontends on purpose — the property under test is that they
// agree, and a per-frontend copy is how they drift.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { livePages } from "../_helpers/live-pages.js";
import { withPlurals } from "../_helpers/plurals.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

// A `web` deployable renders the framework its ui names; feliz and flutter are
// their own platforms.
const WEB_FRAMEWORKS = new Set(["react", "vue", "svelte", "angular"]);
const platformOf = (target: string): string => (WEB_FRAMEWORKS.has(target) ? "web" : target);
const frameworkClause = (target: string): string =>
  WEB_FRAMEWORKS.has(target) ? `framework: ${target}` : "";

const MODEL = (target: string, design: string | undefined): string =>
  livePages(
    bindUiApis(`
system Library {
  subdomain Core {
    context Projects has handlers {
      aggregate Task has crud {
        title: string
        done: bool
        operation complete() when !done { done := true }
        operation rename(t: string) { title := t }
      }
    }
  }
  api CoreApi has routes(of: Core)
  ui WebApp has scaffold(subdomains: [Core], api: [CoreApi]) {
    ${frameworkClause(target)}
  }
  storage primary { type: postgres }
  resource appState { for: Projects, kind: state, use: primary }
  deployable api { platform: node, contexts: [Projects], dataSources: [appState], port: 3000, serves: CoreApi }
  deployable web { platform: ${platformOf(target)}, targets: api, ui: WebApp, port: 3001${design ? `, design: ${design}` : designClauseFor(platformOf(target))} }
}
`),
  );

interface Case {
  name: string;
  target: string;
  design?: string;
  /** The api-client half — the probe's fetch of `can_complete`. */
  client: string;
  /** The trigger half — the disabled binding on the `complete` trigger. */
  disabled: string;
  /** How the frontend names an `rename` probe, were one (wrongly) emitted. */
  ungated: RegExp;
}

const CASES: Case[] = [
  {
    name: "react / mantine (call-site trigger)",
    target: "react",
    design: "mantine",
    client: "/can_complete`",
    disabled: "disabled={ canComplete.data?.allowed === false }",
    ungated: /canRename|can_rename/,
  },
  ...["shadcn", "mui", "chakra"].map((design) => ({
    name: `react / ${design} (component-owned trigger)`,
    target: "react",
    design,
    client: "/can_complete`",
    // The reference pair's scaffold asks the probe through the api (`can SalesApi.completeTask(id: id)`).
    disabled:
      design === "shadcn"
        ? "disabled={ (!canCompleteTask.data?.allowed) } disabledReason="
        : "disabled={ canComplete.data?.allowed === false } disabledReason=",
    ungated: /canRename|can_rename/,
  })),
  ...["shadcnVue", "vuetify"].map((design) => ({
    name: `vue / ${design}`,
    target: "vue",
    design,
    client: "/can_complete`",
    disabled: ":disabled='canComplete.data?.allowed === false'",
    ungated: /canRename|can_rename/,
  })),
  ...["shadcnSvelte", "flowbite"].map((design) => ({
    name: `svelte / ${design}`,
    target: "svelte",
    design,
    client: "/can_complete`",
    disabled: "disabled={ canComplete.data?.allowed === false }",
    ungated: /canRename|can_rename/,
  })),
  ...["angularMaterial", "primeng", "spartanNg"].map((design) => ({
    name: `angular / ${design}`,
    target: "angular",
    design,
    client: "/can_complete`",
    disabled: "[disabled]='canCompleteTask.data()?.allowed === false'",
    ungated: /canRename|can_rename/i,
  })),
  {
    name: "feliz",
    target: "feliz",
    client: '/can_complete" id',
    disabled: "prop.ariaDisabled (model.CanCompleteTask = Loaded false)",
    ungated: /CanRename|can_rename/,
  },
  {
    name: "flutter",
    target: "flutter",
    client: "/can_complete'",
    disabled: "ref.watch(canCompleteTaskProvider(id)).valueOrNull == false",
    ungated: /canRename|can_rename/,
  },
];

/** Every source file of the `web` frontend, concatenated (the probe's client
 *  half and its trigger half land in different files on every frontend).  The
 *  page objects are excluded: they name the op testids, not the probe. */
async function webSources(c: Case): Promise<string> {
  const files = await generateSystemFiles(withPlurals(MODEL(c.target, c.design)));
  const src = [...files.entries()]
    .filter(([p]) => p.startsWith("web/") && !p.includes("/e2e/"))
    .filter(([p]) => /\.(tsx?|vue|svelte|fs|dart)$/.test(p))
    .map(([, s]) => s)
    .join("\n");
  if (!src) throw new Error(`no web sources generated for ${c.name}`);
  return src;
}

describe("a `when`-gated op trigger queries GET /{id}/can_<op> and disables on allowed=false", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const src = await webSources(c);
      expect(src).toContain(c.client);
      expect(src).toContain(c.disabled);
      // The ungated `rename` costs no extra request on any frontend.
      expect(src).not.toMatch(c.ungated);
    });
  }
});

// The one-click `Action { <record>.<op> }` button is an op trigger too: it
// hoists the probe beside its mutation hook and binds the button's `disabled`.
const ACTION_MODEL = (target: string): string =>
  bindUiApis(`
system Library {
  subdomain Core {
    context Projects has handlers {
      aggregate Task has crud {
        title: string
        done: bool
        operation complete() when !done { done := true }
        operation archive() { done := true }
      }
    }
  }
  api CoreApi has routes(of: Core)
  ui WebApp {
    ${frameworkClause(target)}
    page TaskView {
      route: "/tasks/:id"
      body: QueryView { of: CoreApi.Task.byId(id), single: true,
        loading: Text { "…" }, error: Text { "err" }, empty: Text { "none" },
        data: task => Stack { Text { task.title }, Action { task.complete }, Action { task.archive } } }
    }
  }
  storage primary { type: postgres }
  resource appState { for: Projects, kind: state, use: primary }
  deployable api { platform: node, contexts: [Projects], dataSources: [appState], serves: CoreApi, port: 3000 }
  deployable web { platform: ${platformOf(target)}${designClauseFor(target)}, targets: api, ui: WebApp, port: 3001 }
}
`);

const ACTION_CASES: { target: string; disabled: string; ungated: RegExp }[] = [
  {
    target: "react",
    disabled: "disabled={canCompleteTask.data?.allowed === false}",
    ungated: /canArchive|can_archive/,
  },
  {
    target: "vue",
    disabled: ":disabled='canCompleteTask.data?.allowed === false'",
    ungated: /canArchive|can_archive/,
  },
  {
    target: "svelte",
    disabled: "disabled={canCompleteTask.data?.allowed === false}",
    ungated: /canArchive|can_archive/,
  },
  {
    target: "angular",
    disabled: "[disabled]='completeTask.isPending() || canCompleteTask.data()?.allowed === false'",
    ungated: /canArchive|can_archive/i,
  },
  {
    target: "feliz",
    disabled: "prop.disabled (model.CanCompleteTask = Loaded false)",
    ungated: /CanArchive|can_archive/,
  },
  {
    target: "flutter",
    disabled:
      "onPressed: opBlocked ? null : () async { final response = await (() async { try { return await http.post(",
    ungated: /canArchive|can_archive/,
  },
];

describe("a `when`-gated `Action` button disables on its can_<op> probe", () => {
  for (const c of ACTION_CASES) {
    it(c.target, async () => {
      const files = await generateSystemFiles(withPlurals(ACTION_MODEL(c.target)));
      const src = [...files.entries()]
        .filter(([p]) => p.startsWith("web/") && !p.includes("/e2e/"))
        .filter(([p]) => /\.(tsx?|vue|svelte|fs|dart)$/.test(p))
        .map(([, s]) => s)
        .join("\n");
      expect(src).toContain("can_complete");
      expect(src).toContain(c.disabled);
      expect(src).not.toMatch(c.ungated);
    });
  }
});

// Vue's `setup` runs once, so an `Action` hoisted over an async QueryView
// record must hand its hooks a GETTER — a plain `rec.data?.id ?? ""` is read
// before the record loads and freezes at `""` (the mutation then POSTs to
// `/tasks//complete`, and the probe never fires).  The hooks take a
// `MaybeRefOrGetter` and read it through `toValue` when they run.
describe("vue: an `Action` over an async record binds its hooks to a getter id", () => {
  it("hoists the op + probe hooks with a getter, read by toValue at run time", async () => {
    const files = await generateSystemFiles(withPlurals(ACTION_MODEL("vue")));
    const page = [...files.entries()].find(([p]) => p.endsWith("pages/task-view.vue"))?.[1];
    const api = [...files.entries()].find(([p]) => p.endsWith("src/api/task.ts"))?.[1];
    expect(page).toContain('reactive(useCompleteTask(() => task.data?.id ?? ""))');
    expect(page).toContain('reactive(useCanCompleteTask(() => task.data?.id ?? ""))');
    expect(api).toContain("export function useCompleteTask(id: MaybeRefOrGetter<string>)");
    expect(api).toContain("api.post(`/tasks/${pathSegment(toValue(id))}/complete`");
    expect(api).toContain('queryKey: computed(() => ["tasks", toValue(id), "can", "complete"])');
  });
});
