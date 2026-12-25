// A declared `create(…)`'s parameter list IS the create request contract on
// every backend and every create surface the scaffold emits.
//
// The fixture is the corpus `create-contract.ddd` (also the booted forged-body
// gate's, `test/behavioral/create-contract.mjs`):
// `create(patient, minutes, fee)` on an Appointment that also carries a
// `when`-gated `status: AppointmentStatus = Requested`, a `notes: string?`, and
// defaulted / bool / collection fields.  None of those may appear in a create
// request schema, and the domain factory must seed each from its declaration.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const FIXTURE = readFileSync(
  join(__dirname, "..", "fixtures", "corpus", "create-contract.ddd"),
  "utf8",
);
const NOT_PARAMS = ["status", "notes", "room", "priority", "urgent", "tags"];

const withPlatform = (p: string, ui = false) => {
  const src = FIXTURE.replace("__PLATFORM__", platformSource(p));
  if (!ui) return src;
  return src
    .replace(
      "  storage primary",
      "  api CareApi has routes(of: Care) ui Front has pages(of: [CareApi]), home { }\n\n  storage primary",
    )
    .replace(
      // the system's own closing brace: the dictionary follows it
      /\n}(?=\s*(?:language\s|$))/,
      "\n  deployable web { platform: web design: shadcn, targets: d, ui: Front, port: 3001 }\n}\n",
    );
};

function file(files: Map<string, string>, suffix: string): string {
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix));
  expect(hit, `no emitted file ending ${suffix}`).toBeDefined();
  return hit![1];
}

/** The text between `start` and the first `end` after it. */
function slice(src: string, start: string, end: string): string {
  const a = src.indexOf(start);
  expect(a, `missing ${start}`).toBeGreaterThanOrEqual(0);
  const b = src.indexOf(end, a + start.length);
  return src.slice(a, b < 0 ? undefined : b);
}

function expectOnlyParams(schema: string, spell: (n: string) => string, label: string) {
  for (const p of ["patient", "minutes", "fee"])
    expect(schema, `${label}: ${p}`).toContain(spell(p));
  for (const n of NOT_PARAMS) expect(schema, `${label} must not take ${n}`).not.toContain(spell(n));
}

describe("the create request schema is the declared param list", () => {
  it("node — the zod request schema and the factory", async () => {
    const files = await generateSystemFiles(withPlurals(withPlatform("node")));
    const routes = file(files, "d/scheduling-api/appointment.routes.ts");
    expectOnlyParams(
      slice(
        routes,
        "const CreateAppointmentRequest = z.object({",
        '}).openapi("CreateAppointmentRequest")',
      ),
      (n) => `${n}:`,
      "zod",
    );
    const domain = file(files, "d/scheduling/appointment.ts");
    expect(domain).toContain(
      "static create(input: { patient: string; minutes: number; fee: Fee }): Appointment {",
    );
    expect(domain).toContain("status: AppointmentStatus.Requested,");
    expect(domain).toContain('room: "A1",');
    expect(domain).toContain("priority: 3,");
  });

  it("react — the scaffolded create form and api client carry only the params", async () => {
    const files = await generateSystemFiles(withPlurals(withPlatform("node", true)));
    const page = file(files, "web/src/pages/appointments/new.tsx");
    expect(page).not.toContain('label="Status"');
    expect(page).not.toContain("appointments-new-input-status");
    expect(page).toContain("appointments-new-input-patient");
    const client = file(files, "web/src/api/appointment.ts");
    expectOnlyParams(
      slice(client, "CreateAppointmentRequest", "})"),
      (n) => `  ${n}:`,
      "frontend zod",
    );
  });
});
