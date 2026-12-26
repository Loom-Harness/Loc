// The walkers' give-ups reach the operator, instead of only the output file.
//
// `src/generator/_walker/give-up.ts` made every unrenderable construct carry a
// sentinel AND a `loom.*` code, and its own header named the half it could not
// do from inside an emitter: *"SURFACING those codes as `ddd generate`
// warnings lives outside this tree (`src/system/`)"*.  Until that landed, the
// information was written INTO THE OUTPUT and reported nowhere.
//
// The cost was not theoretical.  A `ui` scaffolding a subdomain its target
// backend does not host emitted a page whose body is
//
//     { /* loom:unrendered [loom.method-call-unresolved-receiver] … */ undefined.data.items.map(…) }
//
// — a `TypeError` on first render — while `ddd parse` AND `ddd generate system`
// both answered `0 error(s), 0 warning(s)` (F-019).  The generator knew, named
// the condition, and wrote the code three characters from the defect.
//
// Two severities, and the split is measured rather than assumed — see
// `NON_RUNNING_GIVE_UPS`.
import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";
import {
  collectGiveUps,
  NON_RUNNING_GIVE_UPS,
  partitionGiveUps,
} from "../../src/system/give-up-report.js";
import { generateSystems } from "../../src/system/index.js";
import { generateSystemFiles, generateSystemFilesUnchecked } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

/** `ui Web has scaffold(subdomains: [A, B])` where the target backend hosts
 *  only `A` — so every `B` page is emitted against a receiver that resolves to
 *  nothing. */
const UNSERVED = `
system X {
  subdomain A { context CA has handlers { aggregate Foo is optimisticallyConcurrent, has crud { name: string  derived display: string = name }
 } }
  subdomain B { context CB { aggregate Bar is optimisticallyConcurrent, has crud { tag: string  derived display: string = tag }
 } }
  ui Web has scaffold(subdomains: [A, B]) { framework: react }
  storage p { type: postgres }
  resource ra { for: CA, kind: state, use: p }
  resource rb { for: CB, kind: state, use: p }
  api AApi has routes(of: A)
  deployable api { platform: node, contexts: [CA], dataSources: [ra], port: 3000, serves: AApi
}
  deployable web { platform: web design: mantine, targets: api, ui: Web, port: 3001 }
}
`;

/** Phase ⑦ now refuses {@link UNSERVED} (`loom.ui-aggregate-unserved`,
 *  eval-closure #18), so `ddd generate` never reaches these give-ups on it.
 *  The REPORTER is still what this file tests — the api toolkit and the
 *  playground can both hand the generator an unvalidated IR — so the fixture
 *  is generated unchecked, with the refusal pinned below. */
const UNSERVED_WHY =
  "the unserved-subdomain scaffold is the canonical give-up trigger; phase 7 now refuses it (loom.ui-aggregate-unserved)";
const generateUnserved = () => generateSystemFilesUnchecked(withPlurals(UNSERVED), UNSERVED_WHY);

/** The same system with the ui scaffolding only what the backend hosts. */
const SERVED = UNSERVED.replace("scaffold(subdomains: [A, B])", "scaffold(subdomains: [A])");

/** A ui whose page `M` has `body`, over a list the page declares. */
const page = (body: string, design = "shadcn", extra = "") => `system S {
  subdomain D { context C has handlers {
    aggregate Customer has crud { name: string  operation activate() { name := "on" } }
  } }
  api A has routes(of: D)
  ui W {
    page M { route: "/" state { rows: Customer[] = [] } body: ${body} }${extra}
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
  deployable w { platform: web targets: d ui: W design: ${design} port: 3000 }
}
language Domain { term Customer { plural: Customers } }`;

/** A shared component whose icon is chosen at run time, which no target renders. */
const HOLE = `component Glyph(glyph: string) { body: Icon { name: glyph } }
${page(`Glyph { glyph: "bolt" }`)}`;

async function reported(source: string) {
  const { model, errors } = await parseString(source);
  expect(errors).toEqual([]);
  return partitionGiveUps(generateSystems(model).giveUps);
}

describe("a page of a live ui that is not complete", () => {
  it("is an error on React with the shadcn pack, a warning on a frozen pack", async () => {
    const live = await reported(HOLE);
    expect(live.errors.map((e) => [e.code, e.path])).toEqual([
      ["loom.page-primitive-arg-missing", "w/src/components/Glyph.tsx"],
    ]);
    expect(live.warnings).toEqual([]);
    const frozen = await reported(HOLE.replace("design: shadcn", "design: mantine"));
    expect(frozen.errors).toEqual([]);
    expect(frozen.warnings).toHaveLength(1);
  });

  it("is an error in the shared test helper too, as in the CLI", async () => {
    await expect(generateSystemFiles(HOLE)).rejects.toThrow("page error(s)");
  });

  it("is reported when its body is no page element and it gets no file", async () => {
    const { errors } = await reported(page(`"hi"`));
    expect(errors).toEqual([
      {
        code: "loom.unknown-page-element",
        path: "w/src/pages/m.tsx",
        line: 1,
        text: expect.stringContaining("the body of page `M`"),
        live: true,
      },
    ]);
  });

  it("reports nothing for a page without a body, and none for a complete one", async () => {
    const { errors, warnings } = await reported(
      page(`Text { "x" }`, "shadcn", ` page Bare { route: "/bare" }`),
    );
    expect([...errors, ...warnings]).toEqual([]);
  });
});

describe("a list the page declares", () => {
  it.each([
    ["a `For` as the whole body", `For { each: rows, o => Action { o.activate } }`],
    ["a table cell", `Table { rows: rows, Column { "Act", o => Action { o.activate } } }`],
    ["a grid cell", `DataGrid { rows: rows, Column { "Act", o => Action { o.activate } } }`],
  ])("knows its rows' aggregate in %s", async (_name, body) => {
    const files = await generateSystemFiles(page(body));
    expect(files.get("w/src/pages/m.tsx")).toContain("useActivateCustomer");
  });
});

describe("a walker give-up becomes a reported diagnostic", () => {
  it("the unserved-subdomain scaffold is reported, not silent", async () => {
    const files = await generateUnserved();
    const reports = collectGiveUps(files);
    expect(reports.length, "no give-ups collected from a model that emits them").toBeGreaterThan(0);
    expect(reports.map((r) => r.code)).toContain("loom.method-call-unresolved-receiver");
    // Each report has to be actionable on its own: a code, the emitted file,
    // and the line.  A bare count would be no better than the comment.
    const first = reports.find((r) => r.code === "loom.method-call-unresolved-receiver")!;
    expect(first.path).toMatch(/pages\/bars\//);
    expect(first.line).toBeGreaterThan(0);
  }, 60_000);

  it("the reported text is the compiler's sentence, not the code beside it", async () => {
    const files = await generateUnserved();
    const r = collectGiveUps(files).find((x) => x.code === "loom.method-call-unresolved-receiver")!;
    // The walkers inline these comments MID-EXPRESSION, so a capture that runs
    // to end of line drags the emitted code along and the reader cannot tell
    // the diagnostic from the output.
    expect(r.text).toContain("receiver did not resolve");
    expect(r.text).not.toContain("undefined.");
    expect(r.text).not.toContain("*/");
  }, 60_000);

  it("a non-running give-up is an ERROR; a degraded one is a warning", async () => {
    const files = await generateUnserved();
    const { errors, warnings } = partitionGiveUps(collectGiveUps(files));
    // `undefined.data.items.map(…)` throws on render — the page is broken, not
    // degraded.
    expect(errors.map((e) => e.code)).toContain("loom.method-call-unresolved-receiver");
    // `CreateForm(of: Bar)` renders a COMMENT where the form would be: the page
    // mounts and is merely missing that form.  Honest degradation.
    expect(warnings.map((w) => w.code)).toContain("loom.page-ref-unreachable");
    expect(errors.map((e) => e.code)).not.toContain("loom.page-ref-unreachable");
  }, 60_000);

  it("phase ⑦ refuses the unserved-subdomain scaffold before codegen", async () => {
    const report = await validate(UNSERVED);
    expect(report.diagnostics.map((d) => d.code)).toContain("loom.ui-aggregate-unserved");
  }, 60_000);

  it("a well-formed system emits NO give-ups", async () => {
    // Without this the assertions above would pass on a scanner that reported
    // every page, and the whole feature would be noise.
    const files = await generateSystemFiles(withPlurals(SERVED));
    expect(collectGiveUps(files)).toEqual([]);
  }, 60_000);

  it("the non-running set is deliberate, not empty and not everything", async () => {
    // An empty set would make `partitionGiveUps` a no-op; putting every code in
    // it would refuse projects that generate and run today (most of the 36
    // give-up conditions are honest degradation that still compiles).
    expect(NON_RUNNING_GIVE_UPS.size).toBeGreaterThan(0);
    expect(NON_RUNNING_GIVE_UPS.has("loom.page-ref-unreachable")).toBe(false);
  });
});
