// Briefs (`src/system/briefs.ts`, served by `loom_briefs`): one page per unit
// of work, rendered from the plan facts.  A brief is a claim about what the
// reference backend does, so each claim pinned here is checked against node's
// recorded behaviour on the M2 exit fixture: its wire golden
// (`test/behavioral/wire-golden/tenancy-gated.json`), which the behavioural
// tier replays against the booted node backend on every PR.  A hand-written
// brief got merge-patch wrong (S24, #6842); these tests exist so a rendered one
// cannot.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { briefs } from "../../src/api/index.js";
import { callTool } from "../../src/tools/index.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SOURCE = fs
  .readFileSync(path.join(ROOT, "test/fixtures/corpus/tenancy-gated.ddd"), "utf8")
  .replaceAll("__PLATFORM__", platformSource("node"));

type Entry = { seq: number; method: string; path: string; status: number; body: unknown };
const GOLDEN = (
  JSON.parse(
    fs.readFileSync(path.join(ROOT, "test/behavioral/wire-golden/tenancy-gated.json"), "utf8"),
  ) as { entries: Entry[] }
).entries;

async function brief(unit: string): Promise<string> {
  const { briefs: list } = await briefs(SOURCE, { unit });
  expect(list.map((b) => b.unit)).toEqual([unit]);
  return list[0]!.markdown;
}

describe("briefs on the exit fixture", () => {
  it("are written for every unit of work: creates, operations, destroys, the workflow and the handler", async () => {
    const { briefs: list } = await briefs(SOURCE);
    const units = list.map((b) => b.unit);
    for (const u of [
      "Invoice.create",
      "Invoice.update",
      "Invoice.writeOff",
      "Invoice.defer",
      "Invoice.destroy",
      "Payment.create",
      "Payment.relink",
      "Plan.update",
      "Organization.create",
      "workflow payInvoice",
      "handler ListInvoicesByNumber",
    ]) {
      expect(units, u).toContain(u);
    }
    // Reads are not units of work.
    expect(units.some((u) => u.includes("getById"))).toBe(false);
  });

  it("are emitted beside the generated-system docs, with an index", async () => {
    const files = await generateSystemFiles(SOURCE);
    expect(files.get("docs/briefs/d/Invoice.writeOff.md")).toBe(await brief("Invoice.writeOff"));
    expect(files.get("docs/briefs/d/README.md")).toContain(
      "[Invoice.writeOff](Invoice.writeOff.md)",
    );
  });

  it("states merge-patch update, as node answers it", async () => {
    const md = await brief("Invoice.update");
    expect(md).toContain("`update` is a **merge patch**");
    expect(md).toContain("A field the body leaves out keeps its stored value.");
    // Node: `update(inv, { number: "INV-1C" })` (no amountDue) answers 204 and
    // the read after it keeps amountDue at 250.
    const i = GOLDEN.findIndex(
      (e, k) =>
        e.method === "POST" &&
        e.path === "/api/invoices/{id}/update" &&
        e.status === 204 &&
        (GOLDEN[k + 1]?.body as { number?: string } | undefined)?.number === "INV-1C",
    );
    expect(i).toBeGreaterThan(0);
    expect(GOLDEN[i + 1]!.body).toMatchObject({ number: "INV-1C", amountDue: 250 });
  });

  it("states the invariant and its code on create and update, as node refuses them", async () => {
    for (const unit of ["Invoice.create", "Invoice.update"]) {
      const md = await brief(unit);
      expect(md).toContain(
        "Invariant `amountDue >= 0` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Billing.Invoice.rule.amountNotNegative`.",
      );
    }
    const refusals = GOLDEN.filter((e) =>
      (e.body as { errors?: { code: string }[] } | undefined)?.errors?.some(
        (x) => x.code === "Billing.Invoice.rule.amountNotNegative",
      ),
    );
    expect(refusals.map((e) => [e.path, e.status])).toEqual([
      ["/api/invoices", 422],
      ["/api/invoices/{id}/update", 422],
    ]);
    for (const e of refusals)
      expect((e.body as { code: string }).code).toBe("problem.field-invalid");
    // A delete checks none.
    expect(await brief("Invoice.destroy")).not.toContain("Invariant");
  });

  it("puts the requires gate before the load, as node refuses by role (403) and hides by tenant (404)", async () => {
    const md = await brief("Invoice.writeOff");
    const gate = md.indexOf('requires `currentUser.role == "agent"` — 403');
    const load = md.indexOf("Load the row by id");
    expect(gate).toBeGreaterThan(0);
    expect(load).toBeGreaterThan(gate);
    const ladder = GOLDEN.filter((e) => e.path === "/api/invoices/{id}/write_off");
    expect(ladder.map((e) => e.status)).toEqual([204, 401, 403, 404, 204]);
    expect((ladder[2]!.body as { code: string }).code).toBe("problem.forbidden");
    expect(await brief("Invoice.update")).not.toContain("requires");
  });

  it("states reference admission in the row's tenant, as node refuses a missing invoice", async () => {
    const md = await brief("Payment.create");
    expect(md).toContain(
      "`invoice` must name a `Invoice` row in the same tenant as this row; one outside it is refused exactly like a missing one: 422 `problem.dangling-reference`.",
    );
    const refused = GOLDEN.find(
      (e) => e.method === "POST" && e.path === "/api/payments" && e.status === 422,
    );
    expect((refused!.body as { code: string }).code).toBe("problem.dangling-reference");
  });

  it("states the concurrency convention and the self-scope, and no operating-scope switch", async () => {
    const md = await brief("Invoice.update");
    expect(md).toContain("`If-Match` is optional.");
    expect(md).toContain("409 `problem.version-conflict`");
    expect(md).not.toContain("x-tenant-context");
    expect(await brief("Organization.update")).toContain(
      "a caller sees only the row whose id is its own tenant claim",
    );
  });
});

describe("the loom_briefs tool", () => {
  it("serves one unit's brief", async () => {
    const out = (await callTool("loom_briefs", {
      source: SOURCE,
      unit: "workflow payInvoice",
    })) as {
      briefs: { unit: string; markdown: string }[];
    };
    expect(out.briefs.map((b) => b.unit)).toEqual(["workflow payInvoice"]);
    expect(out.briefs[0]!.markdown).toContain("Starts the workflow `payInvoice`");
  });
});
