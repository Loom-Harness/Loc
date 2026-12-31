// ---------------------------------------------------------------------------
// An aggregate OPERATION and a WORKFLOW whose names concatenate to the same
// identifier must not mint the same request type twice.
//
// `aggregate WorkOrder { operation schedule(…) }` beside
// `workflow scheduleWorkOrder(…)` is an ordinary naming pattern (docs/workflow.md's
// own examples use it).  If `api/<agg>.ts` exports `ScheduleWorkOrderRequest`
// (`<Op><Agg>Request`) and `api/workflows.ts` exports it too (`<Wf>Request`), two
// different shapes carry one name, and a page hosting both forms imports both:
// `TS2300: Duplicate identifier`.
//
// The gate has three legs:
//   1. no emitted file imports one name from two modules (the compile error) —
//      React hosts both forms on one page;
//   2. `api/workflows.ts` and the aggregate modules export disjoint names (the
//      cause, independent of which page happens to host which form) — on every
//      TS frontend, whose api modules cover the api whatever its pages call; and
//   3. a NON-colliding model keeps the plain spelling byte-for-byte (the
//      ratchet against "fix it by renaming everything").
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

/** The frontends whose pages are static, one ui each. */
const FRONTENDS: ReadonlyArray<readonly [string, string]> = [
  ["WV", "vue"],
  ["WS", "svelte"],
  ["WA", "angular"],
];

/** The system with the workflow named `wf`.  React hosts BOTH forms on one page;
 *  the op form needs a route `:id` (`loom.op-form-needs-route-id`). */
const system = (wf: string) =>
  bindUiApis(`
system P {
  api Pub has routes(of: S)
  subdomain S { context C has handlers {
    aggregate Tech has crud { n: string  derived display: string = n }
    aggregate WorkOrder has crud {
      techId: Tech id?
      at: datetime?
      derived display: string = "w"
      operation schedule(tech: Tech id, at: datetime) { techId := tech  at := at }
    }
    workflow ${wf} {
      create(workOrder: WorkOrder id, technician: Tech id, at: datetime) {
        send ScheduleWorkOrder { id: workOrder, tech: technician, at: at }
      }
    }
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  ui W {
    page Sched(id: WorkOrder id) {
      route: "/sched/:id"
      body: Stack {
        WorkflowForm { Pub.start${wf[0]!.toUpperCase()}${wf.slice(1)} },
        OperationForm { Pub.scheduleWorkOrder(id: id) }
      }
    }
  }
${FRONTENDS.map(
  ([
    ui,
    fw,
  ]) => `  ui ${ui} { framework: ${fw} page Sched { route: "/sched" body: Heading { "Schedule" } } }
`,
).join(
  "",
)}  deployable api { platform: node, contexts: [C], resources: [st], serves: Pub, port: 3000 }
  deployable web { platform: web design: shadcn, targets: api, ui: W, port: 3001 }
  deployable webv { platform: web design: vuetify, targets: api, ui: WV, port: 3002 }
  deployable webs { platform: web design: shadcnSvelte, targets: api, ui: WS, port: 3003 }
  deployable weba { platform: web design: angularMaterial, targets: api, ui: WA, port: 3004 }
}
`);

const COLLIDING = system("scheduleWorkOrder");

/** The same system with the collision removed — the workflow renamed so no
 *  `<Op><Agg>` spells it.  Every emitted name must be the plain one. */
const CLEAN = system("dispatchRun");

/** Every `import { a, b as c } from "…"` binding in one emitted file, as
 *  `localName → module`.  Covers `.ts` / `.tsx` and the `<script>` block of a
 *  `.vue` / `.svelte` file, which are all ES modules for this purpose. */
function importedBindings(src: string): Array<{ local: string; from: string }> {
  const out: Array<{ local: string; from: string }> = [];
  const re = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    for (const raw of m[1].split(",")) {
      const spec = raw.trim().replace(/^type\s+/, "");
      if (!spec) continue;
      const alias = spec.split(/\s+as\s+/);
      out.push({ local: (alias[1] ?? alias[0]).trim(), from: m[2] });
    }
  }
  return out;
}

/** Top-level `export const/type/interface/function/class <Name>` declarations. */
function exportedNames(src: string): Set<string> {
  const out = new Set<string>();
  const re =
    /^export\s+(?:declare\s+)?(?:const|type|interface|function|class)\s+([A-Za-z_$][\w$]*)/gm;
  for (let m = re.exec(src); m; m = re.exec(src)) out.add(m[1]);
  return out;
}

const SOURCE_EXT = /\.(ts|tsx|vue|svelte)$/;

describe("an operation and a workflow that share a name", () => {
  it("never imports one identifier from two modules into the same file", async () => {
    const files = await generateSystemFiles(COLLIDING);
    // The page under test hosts BOTH forms, so it imports both request types.
    const sched = files.get("web/src/pages/sched.tsx") ?? "";
    expect(importedBindings(sched).map((b) => b.local)).toEqual(
      expect.arrayContaining(["ScheduleWorkOrderRequest", "WorkflowScheduleWorkOrderRequest"]),
    );
    const offenders: string[] = [];
    for (const [path, src] of files) {
      if (!SOURCE_EXT.test(path)) continue;
      const seen = new Map<string, string>();
      for (const { local, from } of importedBindings(src)) {
        const prior = seen.get(local);
        // Two bindings of one local name is `TS2300: Duplicate identifier`
        // whether or not the modules differ; the module pair is what makes the
        // failure message diagnosable.
        if (prior !== undefined)
          offenders.push(`${path}: '${local}' from "${prior}" and "${from}"`);
        else seen.set(local, from);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("gives the workflow module and the aggregate modules disjoint exports", async () => {
    const files = await generateSystemFiles(COLLIDING);
    // One deployable per frontend; each has its own api module root.
    const workflowModules = [...files.keys()].filter((p) => /\/api\/workflows\.ts$/.test(p));
    expect(workflowModules.length).toBe(4);
    for (const wfPath of workflowModules) {
      const root = wfPath.slice(0, -"workflows.ts".length);
      const wfExports = exportedNames(files.get(wfPath)!);
      // The colliding pair really is in this module's scope — without this the
      // assertion below could pass on a module that emitted nothing.
      expect([...wfExports].some((n) => n.endsWith("Request"))).toBe(true);
      for (const [path, src] of files) {
        if (!path.startsWith(root) || path === wfPath || !path.endsWith(".ts")) continue;
        const clash = [...exportedNames(src)].filter((n) => wfExports.has(n));
        expect(clash, `${wfPath} and ${path} both export ${clash.join(", ")}`).toEqual([]);
      }
    }
  });

  it("leaves a collision-free model's names exactly as they were", async () => {
    const files = await generateSystemFiles(CLEAN);
    const react = files.get("web/src/api/workflows.ts");
    expect(react).toBeDefined();
    // The plain spelling — `<Wf>Request` / `use<Wf>Workflow`, no
    // kind qualifier.  A fix that renamed unconditionally would fail here.
    expect(react).toContain("export const DispatchRunRequest = z.object({");
    expect(react).toContain("export function useDispatchRunWorkflow() {");
    expect(react).not.toContain("WorkflowDispatchRun");
    const page = files.get("web/src/pages/sched.tsx");
    expect(page).toBeDefined();
    expect(page).toContain(
      `import { DispatchRunRequest, useDispatchRunWorkflow } from "../api/workflows";`,
    );
    // Angular, Vue and Svelte keep it too — the rule is shared, not per-target.
    expect(files.get("weba/src/api/workflows.ts")).toContain(
      "export interface DispatchRunRequest {",
    );
    expect(files.get("webv/src/api/workflows.ts")).toContain(
      "export const DispatchRunRequest = z.object({",
    );
    expect(files.get("webs/src/lib/api/workflows.ts")).toContain(
      "export const DispatchRunRequest = z.object({",
    );
  });
});
