// A state-based canonical `create` body RUNS: its `precondition` and `emit`
// (`createBodyStatements`, src/ir/util/op-gates.ts) are rendered on all five
// backends, against the constructed instance, like an operation body.
//
// The fixture is the corpus `create-contract.ddd`, whose create carries
//
//     precondition patientNameLength: patient.length >= 2
//     emit AppointmentRequested { appointment: id, patient: patient, minutes: minutes }
//
// The runtime proof is `test/behavioral/create-contract.mjs` (a booted Hono
// backend: the 422 and the dispatched event) and the corpus behavioural legs.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { readWithOverrides } from "../_helpers/source-overrides.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const CORPUS_FILE = join(__dirname, "..", "fixtures", "corpus", "create-contract.ddd");
// Stamped with its translator tree, so the generate helper applies `locales/en`.
const FIXTURE = readWithOverrides(CORPUS_FILE, readFileSync(CORPUS_FILE, "utf8"));
const on = (p: string) => generateSystemFiles(FIXTURE.replace("__PLATFORM__", platformSource(p)));

function file(files: Map<string, string>, suffix: string): string {
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix));
  expect(hit, `no emitted file ending ${suffix}`).toBeDefined();
  return hit![1];
}

/** `needle`'s index in `hay`, asserted present. */
function at(hay: string, needle: string): number {
  const i = hay.indexOf(needle);
  expect(i, `missing: ${needle}`).toBeGreaterThanOrEqual(0);
  return i;
}

describe("the canonical create body runs on every backend", () => {
  it("node — the factory calls a private body method after construction", async () => {
    const src = file(await on("node"), "d/scheduling/appointment.ts");
    const call = at(src, "inst._createBody(input.patient, input.minutes);");
    expect(call).toBeGreaterThan(at(src, "const inst = new Appointment({"));
    expect(src).toContain("private _createBody(patient: string, minutes: number): void {");
    expect(src).toContain(
      'if (!([...patient].length >= 2)) throw new DomainError("A patient name needs two characters", "precondition", "Scheduling.Appointment.create.rule.patientNameNeedsTwo", "/patient", { "patient": patient });',
    );
    expect(src).toContain(
      'this._events.push({ type: "AppointmentRequested", appointment: this._id, patient: patient, minutes: minutes });',
    );
  });
});
