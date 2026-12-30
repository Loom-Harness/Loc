// A `when`-gated operation's trigger honours the backend's `can_<op>` probe on
// every frontend that renders one.
//
// Every backend serves `GET /<plural>/{id}/can_<op>` → `{ allowed }` for an op
// with a `when <pred>` state gate (docs/criterion.md).  A trigger that never
// asks it is always enabled, and a click on an already-done record opens the
// dialog only to end in a 409 toast.
//
// React's scaffolded Detail page has a `Modal { OperationForm }` per op; the
// one-click `Action` is on every markup frontend.  The ungated op is the
// control: it must cost no probe.
//
// ONE file across frontends on purpose — the property under test is that they
// agree, and a per-frontend copy is how they drift.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

const MODEL = bindUiApis(`
system Library {
  subdomain Core {
    context Projects has handlers {
      aggregate Task has crud {
        title: string
        done: bool
        operation complete() when not done { done := true }
        operation rename(t: string) { title := t }
      }
    }
  }
  api CoreApi has routes(of: Core)
  ui WebApp has pages(of: [CoreApi]), home { framework: react }
  storage primary { type: postgres }
  resource appState { for: Projects, kind: state, use: primary }
  deployable api { platform: node, contexts: [Projects], dataSources: [appState], port: 3000, serves: CoreApi }
  deployable web { platform: web, targets: api, ui: WebApp, port: 3001, design: shadcn }
}
`);

/** Every source file of the `web` frontend, concatenated (the probe's client
 *  half and its trigger half land in different files on every frontend).  The
 *  page objects are excluded: they name the op testids, not the probe. */
async function webSources(model: string): Promise<string> {
  const files = await generateSystemFiles(withPlurals(model));
  const src = [...files.entries()]
    .filter(([p]) => p.startsWith("web/") && !p.includes("/e2e/"))
    .filter(([p]) => /\.(tsx?|vue|svelte)$/.test(p))
    .map(([, s]) => s)
    .join("\n");
  if (!src) throw new Error("no web sources generated");
  return src;
}

describe("a `when`-gated op trigger queries GET /{id}/can_<op> and disables until it is allowed", () => {
  it("react / shadcn: the op dialog's trigger", async () => {
    const src = await webSources(MODEL);
    expect(src).toContain("/can_complete`");
    // The scaffold asks the probe through the api (`can CoreApi.completeTask(id: id)`).
    expect(src).toContain("disabled={ (!canCompleteTask.data?.allowed) } disabledReason=");
    // The ungated `rename` costs no extra request.
    expect(src).not.toMatch(/canRename|can_rename/);
  });
});

// The one-click `Action { <record>.<op> }` button is an op trigger too: it
// hoists the probe beside its mutation hook and binds the button's `disabled`.
// React puts it on a by-id read's record, the other frontends on a component's.
const TASK_ACTIONS =
  "Stack { Text { task.title }, Action { task.complete }, Action { task.archive } }";

const ACTION_MODEL = (target: string): string =>
  bindUiApis(`
system Library {
  subdomain Core {
    context Projects has handlers {
      aggregate Task has crud {
        title: string
        done: bool
        operation complete() when not done { done := true }
        operation archive() { done := true }
      }
    }
  }
  api CoreApi has routes(of: Core)
  ui WebApp {
    framework: ${target}
    ${
      target === "react"
        ? `page TaskView(id: Task id) {
      route: "/tasks/:id"
      body: QueryView { of: CoreApi.getTaskById(id: id), single: true,
        loading: Text { "…" }, error: Text { "err" }, empty: Text { "none" },
        data: task => ${TASK_ACTIONS} }
    }`
        : `component TaskActions(task: Task) { body: ${TASK_ACTIONS} }
    page Home { route: "/" body: Text { "Tasks" } }`
    }
  }
  storage primary { type: postgres }
  resource appState { for: Projects, kind: state, use: primary }
  deployable api { platform: node, contexts: [Projects], dataSources: [appState], serves: CoreApi, port: 3000 }
  deployable web { platform: web${designClauseFor(target)}, targets: api, ui: WebApp, port: 3001 }
}
`);

const ACTION_CASES: { target: string; disabled: string; ungated: RegExp }[] = [
  {
    target: "react",
    // …and while its own call is under way.
    disabled:
      "disabled={(canCompleteTask.data?.allowed === false) || completeTask.isPending} aria-busy={completeTask.isPending}",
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
];

describe("a `when`-gated `Action` button disables on its can_<op> probe", () => {
  for (const c of ACTION_CASES) {
    it(c.target, async () => {
      const src = await webSources(ACTION_MODEL(c.target));
      expect(src).toContain("can_complete");
      expect(src).toContain(c.disabled);
      expect(src).not.toMatch(c.ungated);
    });
  }
});

// Vue's `setup` runs once, so an `Action` on a component's record must
// hand its hooks a GETTER — a plain `props.task?.id ?? ""` is read once and
// freezes, so a record that changes or loads later never reaches the mutation
// (it would POST to `/tasks//complete`) or the probe.  The hooks take a
// `MaybeRefOrGetter` and read it through `toValue` when they run.
describe("vue: an `Action` over a record prop binds its hooks to a getter id", () => {
  it("hoists the op + probe hooks with a getter, read by toValue at run time", async () => {
    const files = await generateSystemFiles(withPlurals(ACTION_MODEL("vue")));
    const page = [...files.entries()].find(([p]) => p.endsWith("components/TaskActions.vue"))?.[1];
    const api = [...files.entries()].find(([p]) => p.endsWith("src/api/task.ts"))?.[1];
    expect(page).toContain('reactive(useCompleteTask(() => props.task?.id ?? ""))');
    expect(page).toContain('reactive(useCanCompleteTask(() => props.task?.id ?? ""))');
    expect(api).toContain("export function useCompleteTask(id: MaybeRefOrGetter<string>)");
    expect(api).toContain("api.post(`/tasks/${pathSegment(toValue(id))}/complete`");
    expect(api).toContain('queryKey: computed(() => ["tasks", toValue(id), "can", "complete"])');
  });
});
