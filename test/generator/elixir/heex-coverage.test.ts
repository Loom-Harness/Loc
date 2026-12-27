// Gate for D-HEEX-SHARED-WALKER (docs/decisions).
import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ACCUMULATORS,
  formatHeexCoverage,
  type HeexCoverageRecorder,
  type HeexCoverageReport,
  heexRenderedPrimitives,
  installHeexCoverage,
} from "../../../scripts/heex-coverage.mjs";
import { WALKER_PRIMITIVES } from "../../../src/generator/_walker/registry.js";
import type { WalkResult } from "../../../src/generator/elixir/heex-walker.js";
import { POST_FREEZE_CALLS } from "../../../src/util/post-freeze-constructs.js";
import { uiCapability } from "../../../src/util/target-capabilities.js";
import { repoRoot } from "../../_helpers/examples.js";
import { generateGatewayFiles } from "../../_helpers/generate.js";

// The HEEx showcase fixture reaches every walker primitive the HEEx target
// renders that needs no data (`heexRenderedPrimitives`: every registered
// primitive the capability table admits on LiveView, less `DATA_BOUND`) and
// every `WalkResult` accumulator those primitives fill.  LiveView renders no api
// call, so a primitive that reads or writes through one has no valid model to
// stand in.  This is the per-target primitive completeness check for HEEx.
//
// This is the coverage floor the HEEx walker refactors rely on: the corpus
// diff (`scripts/heex-corpus-diff.mjs`) can only prove a change byte-identical
// for the renders the corpus reaches, so every render path has to be reached by
// at least one input.  The fixture is that input.  A new primitive with a
// `heex` renderer, or a new `WalkResult` field, fails here until the fixture
// renders it.  `node scripts/heex-corpus-diff.mjs coverage` prints the same
// report across the whole HEEx corpus.

const FIXTURE = path.join(repoRoot, "test/fixtures/heex-showcase.ddd");

/** Compile-time: `ACCUMULATORS` keys are exactly `WalkResult`'s fields other
 *  than its two rendered outputs — the `heex` string and the page's
 *  `titleExpr`, which is rendered from the page declaration after the walk
 *  rather than accumulated while walking the body. */
type AccumulatorField = Exclude<keyof WalkResult, "heex" | "titleExpr">;
const EVERY_ACCUMULATOR: Record<AccumulatorField, true> = {
  handlers: true,
  formBindings: true,
  queryBindings: true,
  actionBindings: true,
  usedComponents: true,
  componentUses: true,
  usesSlot: true,
  usesChart: true,
  usesTableHelpers: true,
  idOptionsBindings: true,
  refLabelBindings: true,
  usedStores: true,
  uploadBindings: true,
  tableControls: true,
};

/** The primitives no LiveView page can hold, and why: each names an api operation,
 *  a query or a projection.  One that the showcase reaches is static after all and
 *  leaves the list. */
const DATA_BOUND: Record<string, string> = {
  Chart: "plots a grouped projection",
  CreateForm: "submits an api's create",
  DestroyForm: "submits an api's destroy",
  OperationForm: "submits an api's operation (inside a `Modal`, the Modal renders it)",
  QueryView: "reads an api operation",
  Timeline: "lists the entries of an api's history read",
  WorkflowForm: "submits an api's workflow start",
};

/** The accumulators only a `DATA_BOUND` primitive fills. */
const DATA_BOUND_ACCUMULATORS: Record<string, string> = {
  queryBindings: "a `QueryView`'s load",
  "component:queryBindings": "a `QueryView`'s load, in a component",
  usesChart: "a `Chart`",
  idOptionsBindings: "the reference select of a `CreateForm`",
};

describe("HEEx showcase coverage", () => {
  let recorder: HeexCoverageRecorder;
  let report: HeexCoverageReport;
  let files: Map<string, string>;

  beforeAll(async () => {
    recorder = installHeexCoverage(
      WALKER_PRIMITIVES,
      heexRenderedPrimitives(WALKER_PRIMITIVES, uiCapability, POST_FREEZE_CALLS),
    );
    recorder.setInput("heex-showcase");
    try {
      // `Apps {}` is refused in version 1 with the gateway it lists, and keeps
      // its renderer, so it joins the fixture here.
      const showcase = fs.readFileSync(FIXTURE, "utf8");
      const withApps = showcase.replace("LocaleSwitcher {}", "LocaleSwitcher {}, Apps {}");
      expect(withApps).not.toBe(showcase);
      files = await generateGatewayFiles(withApps);
    } finally {
      recorder.uninstall();
    }
    report = recorder.report();
  }, 120_000);

  afterAll(() => recorder?.uninstall());

  it("measures exactly the WalkResult accumulators", () => {
    expect(Object.keys(ACCUMULATORS).sort()).toEqual(Object.keys(EVERY_ACCUMULATOR).sort());
  });

  it("renders LiveView pages", () => {
    const live = [...files.keys()].filter((p) => p.endsWith("_live.ex"));
    expect(live.length).toBeGreaterThanOrEqual(2);
  });

  it("reaches every primitive that needs no data, and every accumulator those fill", () => {
    const { text, gaps } = formatHeexCoverage(report);
    const dataBound = [...Object.keys(DATA_BOUND), ...Object.keys(DATA_BOUND_ACCUMULATORS)];
    // Equal, not a subset: a listed entry the showcase reaches fails here too.
    expect([...gaps].sort(), `HEEx showcase coverage:\n${text}`).toEqual(dataBound.sort());
  });
});
