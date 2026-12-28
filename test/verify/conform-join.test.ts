// `ddd verify --from-conform`: the promise requirements and the probe →
// requirement join (src/verify/conform.ts).

import { describe, expect, it } from "vitest";
import { requirementsForProbe } from "../../src/ir/plan/probe-requirements.js";
import { joinConform, readConformReport } from "../../src/verify/conform.js";
import { renderVerificationMd } from "../../src/verify/render.js";
import { computeVerification } from "../../src/verify/verification.js";
import { buildLoomModel } from "../_helpers/index.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

// US-1 is entitled to Invoice.writeOff; US-2 to the whole Billing context;
// US-3 to the Payment aggregate.
const SOURCE = `${corpusSourceFor("tenancy-gated", "node")}
requirement US-1 { type: UserStory title: "Only an agent writes an invoice off" }
requirement US-2 { type: UserStory title: "Billing works" }
requirement US-3 { type: UserStory title: "Payments" }
solution SOL-1 for US-1 { title: "gated write-off" entitles: [Core.Billing.Invoice.writeOff] }
solution SOL-2 for US-2 { title: "billing" entitles: [Core.Billing] }
solution SOL-3 for US-3 { title: "payments" entitles: [Core.Billing.Payment] }
`;

const writeOff = { context: "Billing", aggregate: "Invoice", operation: "writeOff" };

async function setup() {
  const loom = await buildLoomModel(SOURCE);
  const base = computeVerification(
    loom.traceability!,
    loom.requirements.map((r) => r.id),
    [],
  );
  return { loom, base };
}

describe("probe → requirement", () => {
  it("resolves through entitles to the element, its aggregate and its context", async () => {
    const { loom } = await setup();
    expect(requirementsForProbe(loom, writeOff)).toEqual(["US-1", "US-2"]);
    expect(requirementsForProbe(loom, { context: "Billing", aggregate: "Invoice" })).toEqual([
      "US-2",
    ]);
    expect(requirementsForProbe(loom, { context: "Billing", aggregate: "Payment" })).toEqual([
      "US-2",
      "US-3",
    ]);
  });
});

describe("joinConform", () => {
  it("lists every used promise; unproved ones never fail", async () => {
    const { loom, base } = await setup();
    const v = joinConform(loom, base, undefined);
    expect(v.promises!["P-1"]!.verdict).toBe("UNTESTED");
    for (const id of ["P-6", "P-7", "P-8", "P-10"]) {
      expect(v.promises![id]!.verdict).toBe("UNPROVED");
    }
  });

  const probed = [
    { id: "P001", promise: "P-3", verdict: "pass" },
    { id: "P002", promise: "P-4", verdict: "pass" },
  ];

  it("a sweep finding fails the promise it breaks", async () => {
    const { loom, base } = await setup();
    const f = {
      rule: "tenancy",
      side: "read",
      subject: "Invoice",
      route: "GET /x",
      message: "",
    };
    const sweep = { findings: [f], expected: [], stale: [], run: { routes: 1 } };
    const v = joinConform(loom, base, readConformReport({ results: probed, sweep }));
    expect(v.promises!["P-1"]).toMatchObject({
      verdict: "FAILING",
      failingProbes: ["sweep: tenancy read Invoice GET /x"],
    });
  });

  it("a sweep that did not run leaves its promises untested, with the reason", async () => {
    const { loom, base } = await setup();
    const results = [{ id: "P003", promise: "P-1", verdict: "pass" }, ...probed];
    const sweep = { findings: [], expected: [], stale: [], run: { skipped: "members" } };
    const v = joinConform(loom, base, readConformReport({ results, sweep }));
    expect(v.promises!["P-1"]).toEqual({
      verdict: "UNTESTED",
      probes: 1,
      failingProbes: [],
      sweepNotRun: "members",
    });
    // The sweep says nothing about sign-in, so that promise keeps its verdict.
    expect(v.promises!["P-4"]!.verdict).toBe("VERIFIED");
    expect(renderVerificationMd(loom, v)).toContain("attack sweep not run: members");
  });

  it("a failing probe fails its promise and the requirements it covers", async () => {
    const { loom, base } = await setup();
    const v = joinConform(loom, base, [
      { id: "P001", promise: "P-2", subject: writeOff, verdict: "fail" },
      {
        id: "P002",
        promise: "P-1",
        subject: { context: "Billing", aggregate: "Payment" },
        verdict: "pass",
      },
    ]);
    expect(v.promises!["P-2"]).toEqual({ verdict: "FAILING", probes: 1, failingProbes: ["P001"] });
    expect(v.promises!["P-1"]!.verdict).toBe("VERIFIED");
    expect(v.requirements["US-1"]!.verdict).toBe("FAILING");
    expect(v.requirements["US-1"]!.failingProbes).toEqual(["P001"]);
    expect(v.requirements["US-2"]!.verdict).toBe("FAILING");
    expect(v.requirements["US-3"]!.verdict).toBe("UNTESTED");
    expect(v.summary.failing).toBe(2);
    expect(renderVerificationMd(loom as never, v)).toContain(
      "| P-2 | Gates hold | FAILING | 1 | P001 |",
    );
  });

  it("a passing probe never makes a requirement VERIFIED", async () => {
    const { loom, base } = await setup();
    const v = joinConform(loom, base, [
      { id: "P001", promise: "P-2", subject: writeOff, verdict: "pass" },
    ]);
    expect(v.requirements["US-1"]!.verdict).toBe("UNTESTED");
    expect(v.promises!["P-2"]!.verdict).toBe("VERIFIED");
  });
});

describe("readConformReport", () => {
  it("rejects a document that is not a conform report", () => {
    expect(() => readConformReport({})).toThrow(/results/);
    expect(() => readConformReport({ results: [{ id: "P001" }] })).toThrow(/verdict/);
    expect(readConformReport({ results: [{ id: "P001", verdict: "pass" }] })).toHaveLength(1);
  });
});
