// Census of D-FORM-PREFILL: a create form shows a default the server would
// otherwise fill (`now()`, an expression over `currentUser`) pre-filled and
// editable, and sends what it shows.
//
// Which fields qualify is decided once, in the shared form model
// (`FormPrefill.client`, `clientPrefillDefault`); `form-spec-rederive-census`
// keeps every target reading that decision.  This census keeps every target
// that renders a create form RENDERING it and PROVEN by a booted leg:
//
//  1. Every ui framework that is not frozen (`frameworkFacts`) has a row in
//     `TARGETS` — a frozen one renders no create form.
//  2. The behavioural fixture reaches both sources: `form-spec-ui.ddd` carries a
//     create field whose default is the clock and one whose default reads the
//     session.
//  3. Every client-prefilled create field of the fixture is seeded on every
//     target: the generated create form starts it on the clock or the session
//     read (the target's spelling, below), not on its zero.
//  4. Every target's leg runs the stored-equals-shown probe through
//     `run-ui.mjs` (`judgeCreatePrefill`), its case registered in `corpus.json`.
//
// Item 3 asserts that emitted source seeds a field — wiring a compile tier
// cannot see; the behaviour (the value shown, sent and stored) is the leg's.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clientPrefillSource } from "../../../src/generator/_frontend/client-prefill.js";
import {
  clientPrefilled,
  formFieldSpec,
  formSpecEnvOf,
} from "../../../src/generator/_frontend/form-spec.js";
import { frameworkFacts, uiFrameworkNames } from "../../../src/platform/target-facts.js";
import { forReferencePair } from "../../_helpers/api-reads.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { applyFrontend } from "../../behavioral/frontend-fixture.mjs";

interface Target {
  /** The pack the target's create form renders in. */
  design: string;
  /** How the target's generated create form seeds a client-prefilled field. */
  seeds: (field: string, source: "clock" | "session") => RegExp;
  /** The leg: the runner that drives the probe, the probe call it must make,
   *  and its corpus case. */
  leg: { file: string; probe: RegExp; corpusCase: string };
}

const FIXTURE = "test/behavioral/form-spec-ui.ddd";

const TARGETS: Record<string, Target> = {
  react: {
    design: "shadcn",
    // The clock (the instant for a datetime, a day for a date), or the session read bound at the seed
    // (`client-prefill.ts`).
    seeds: (field, source) =>
      new RegExp(
        `\\b${field}: ${source === "clock" ? "(`\\$\\{)?new Date\\(" : "\\(\\(\\(currentUser: Record<string, any>\\) =>"}`,
      ),
    leg: {
      file: "test/behavioral/run-ui.mjs",
      probe: /judgeCreatePrefill\(browser, origin\)/,
      corpusCase: "form-spec-ui-react",
    },
  },
};

/** The fixture as a target's leg builds it. */
const sourceFor = (target: string): string =>
  forReferencePair(applyFrontend(readFileSync(FIXTURE, "utf8"), target, TARGETS[target]!.design));

/** Every create field of `source` the shared model marks client-prefilled. */
async function clientPrefilledFields(
  source: string,
): Promise<{ field: string; source: "clock" | "session" }[]> {
  const loom = await buildLoomModel(source);
  const contexts = [
    ...loom.contexts,
    ...loom.systems.flatMap((s) => s.subdomains.flatMap((d) => d.contexts)),
  ];
  const out: { field: string; source: "clock" | "session" }[] = [];
  for (const bc of contexts) {
    const env = formSpecEnvOf(bc, () => false);
    for (const agg of bc.aggregates) {
      for (const f of agg.fields) {
        const spec = formFieldSpec({ ...f, createInput: true }, env);
        if (clientPrefilled(spec)) {
          out.push({ field: f.name, source: clientPrefillSource(spec.prefill.expr) });
        }
      }
    }
  }
  return out;
}

describe("D-FORM-PREFILL census", () => {
  it("every ui framework that renders a create form is a registered target", () => {
    const live = uiFrameworkNames().filter((fw) => !frameworkFacts(fw)?.frozen);
    expect(Object.keys(TARGETS).sort()).toEqual(live.sort());
  });

  it("the behavioural fixture reaches the clock and the session", async () => {
    const sources = new Set((await clientPrefilledFields(sourceFor("react"))).map((f) => f.source));
    expect([...sources].sort()).toEqual(["clock", "session"]);
  });

  it("every target seeds every client-prefilled create field", async () => {
    const unseeded: string[] = [];
    for (const target of Object.keys(TARGETS)) {
      const source = sourceFor(target);
      const fields = await clientPrefilledFields(source);
      const files = await generateSystemFiles(source);
      const emitted = [...files.values()].join("\n");
      for (const f of fields) {
        if (!TARGETS[target]!.seeds(f.field, f.source).test(emitted)) {
          unseeded.push(`${target}: ${f.field} (${f.source})`);
        }
      }
    }
    expect(unseeded).toEqual([]);
  }, 240_000);

  it("every target's leg runs the stored-equals-shown probe", () => {
    const corpus = JSON.parse(readFileSync("test/behavioral/corpus.json", "utf8")) as {
      cases: { name: string; ddd: string; textProbe?: string }[];
    };
    const missing: string[] = [];
    for (const [target, { leg }] of Object.entries(TARGETS)) {
      if (!leg.probe.test(readFileSync(leg.file, "utf8"))) {
        missing.push(`${target}: ${leg.file} does not run the probe`);
      }
      const c = corpus.cases.find((x) => x.name === leg.corpusCase);
      if (!c || c.ddd !== FIXTURE || c.textProbe !== "form-spec") {
        missing.push(`${target}: corpus case ${leg.corpusCase} does not boot ${FIXTURE}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
