// `snapshot(x)` / `changes(a, b)` (`src/ir/plan/snapshot.ts`): what a snapshot
// holds, what each call takes, the frozen refusal, and how the emitted
// `changes` reads snapshots whose members differ (added, removed, reduced).
// What a booted node answers is the `snapshot-changes` corpus fixture's job;
// this pins what no booted tier sees: the plan's member set, the refusals, and
// `changes` over hand-written snapshots from before and after a model change.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { validate } from "../../../src/api/index.js";
import { renderChangesCall } from "../../../src/generator/typescript/emit/snapshot.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { snapshotMembers, snapshottedAggregates } from "../../../src/ir/plan/snapshot.js";
import type { LoomDiagnostic } from "../../../src/ir/validate/checks/diagnostic.js";
import { validateFrozenTargets } from "../../../src/ir/validate/checks/frozen-target-checks.js";
import { parseValid } from "../../_helpers/index.js";

const system = (platform: string, body: string): string => `
system S {
  user { id: string  role: string  permissions: string[] }
  subdomain Care {
    sensitivity { health }
    context Clinic {
      aggregate Patient with scaffoldHandlers {
        name: string
        diagnosis: string sensitive(health) mask unless currentUser.role == "doctor"
        note: string internal = ""
        create(name: string, diagnosis: string) { name := name  diagnosis := diagnosis }
        operation touch() { ${body} }
      }
    }
  }
  api CareApi from Care
  storage primary { type: postgres }
  resource clinicState { for: Clinic, kind: state, use: primary }
  deployable d {
    platform: ${platform}
    contexts: [Clinic]
    dataSources: [clinicState]
    serves: CareApi
    port: 4000
    auth: required
  }
}`;

const USES = "let diff = changes(snapshot(this), snapshot(this))";

async function enriched(platform: string, body: string) {
  return enrichLoomModel(lowerModel(await parseValid(system(platform, body))));
}

describe("the snapshot plan", () => {
  it("holds the response rows without managed and token rows, internal fields, and reduces the sensitive one", async () => {
    const loom = await enriched("node", USES);
    const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    const patient = ctx.aggregates.find((a) => a.name === "Patient")!;
    const members = snapshotMembers(ctx.payloads, patient);
    expect(members.map((m) => [m.name, m.sensitive])).toEqual([
      ["name", false],
      ["diagnosis", true],
    ]);
  });

  it("finds the aggregates a call names, and none when there is no call", async () => {
    const used = (await enriched("node", USES)).systems[0]!.subdomains[0]!.contexts[0]!;
    expect([...snapshottedAggregates(used)]).toEqual(["Patient"]);
    const plain = (await enriched("node", "name := name")).systems[0]!.subdomains[0]!.contexts[0]!;
    expect(snapshottedAggregates(plain).size).toBe(0);
  });
});

describe("the frozen refusal", () => {
  const refused = async (platform: string) => {
    const loom = await enriched(platform, USES);
    const out: LoomDiagnostic[] = [];
    for (const sys of loom.systems) validateFrozenTargets(sys, out);
    return out.filter((d) => d.message.includes("`snapshot(x)` and `changes(a, b)`"));
  };
  it("is raised on a frozen backend and not on node", async () => {
    expect(await refused("node")).toEqual([]);
    expect((await refused("python")).length).toBeGreaterThan(0);
    expect((await refused("dotnet")).length).toBeGreaterThan(0);
  });
});

describe("the operand rules", () => {
  const errors = async (body: string) =>
    (await validate(system("node", body))).diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => d.code);
  it("accepts a row, a `since:` row, and two snapshots (the earlier may be null)", async () => {
    expect(await errors(USES)).toEqual([]);
    expect(await errors("let s = snapshot(this, since: this)")).toEqual([]);
    expect(await errors("let diff = changes(null, snapshot(this))")).toEqual([]);
  });
  it("refuses a snapshot of a non-row and a `changes` of non-snapshots", async () => {
    expect(await errors("let s = snapshot(name)")).toContain("loom.snapshot-operand");
    expect(await errors("let diff = changes(name, name)")).toContain("loom.snapshot-operand");
  });
});

describe("the emitted `changes`", () => {
  const changes = (before: unknown, after: unknown) => {
    const src = ts.transpileModule(`return ${renderChangesCall("B", "A")};`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    return new Function("B", "A", src)(before, after) as unknown[];
  };
  const reduced = (changed: boolean | null, set: boolean) => ({ $changed: changed, $set: set });

  it("lists one entry per member whose value differs", () => {
    expect(changes({ a: 1, b: "x" }, { a: 2, b: "x" })).toEqual([
      { field: "a", before: 1, after: 2 },
    ]);
  });
  it("reads a member added since the earlier snapshot as null before, and a removed one as null after", () => {
    expect(changes({ a: 1 }, { a: 1, added: "v" })).toEqual([
      { field: "added", before: null, after: "v" },
    ]);
    expect(changes({ a: 1, gone: "v" }, { a: 1 })).toEqual([
      { field: "gone", before: "v", after: null },
    ]);
  });
  it("lists a first snapshot's members, a reduced one with no values", () => {
    expect(changes(null, { a: 1, s: reduced(null, true) })).toEqual([
      { field: "a", before: null, after: 1 },
      { field: "s", before: null, after: null },
    ]);
  });
  it("lists a reduced member only when it changed since the prior row", () => {
    expect(changes({ s: reduced(null, true) }, { s: reduced(true, true) })).toEqual([
      { field: "s", before: null, after: null },
    ]);
    expect(changes({ s: reduced(null, true) }, { s: reduced(false, true) })).toEqual([]);
    expect(changes({ s: reduced(null, true) }, { s: reduced(null, true) })).toEqual([]);
  });
  it("never lists a reduced member's value", () => {
    const out = changes({ s: reduced(null, true) }, { s: reduced(true, true) });
    expect(JSON.stringify(out)).not.toContain("secret");
  });
});
