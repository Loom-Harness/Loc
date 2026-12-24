// Read audit on node: wiring no booted tier covers while phase 7 refuses a read
// observer (`loom.observe-read-unsupported`).  What the generated code records
// is a corpus fixture's claim once a backend renders every exit; here: which
// files exist, that an exit cannot skip the record, and that a model without a
// read observer is untouched.

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { generateSystemFilesUnchecked } from "../../_helpers/generate.js";

const M = "mask unless currentUser.role == medic";
const model = (ctx: string, visit: string, body = "") => `
system Clinic {
  roles { medic, auditor }
  user { id: guid  role: string }
  subdomain Care {
    sensitivity { pii, phi }
    context Wards ${ctx} has handlers {
      policy { read AuditEntry requires currentUser.role == auditor }
      event Seen { shape: string }
      aggregate Patient has crud { name: string sensitive(pii) ${M} }
      aggregate Visit ${visit} has crud {
        patient: Patient id
        notes: string sensitive(phi) of patient ${M}
        contains lines: Line[]
        entity Line { text: string sensitive(phi) of patient ${M} }
        ${body}
      }
    }
  }
  api A has routes(of: Care)
  storage pg { type: postgres }
  resource st { for: Wards, kind: state, use: pg }
  deployable d { platform: node, contexts: [Wards], dataSources: [st], serves: A, port: 4000, auth: required }
}
language Domain { term Patient { plural: Patients } term Visit { plural: Visits } }`;

const generate = (source: string) =>
  generateSystemFilesUnchecked(
    source,
    "phase 7 refuses a read observer until every exit renders one; this is the emitter's half",
  );

const RECORDER = "d/wards/read-recorder.ts";
const KIT = "d/platform/recording-reads.ts";

describe("read audit on node", () => {
  let files: ReadonlyMap<string, string>;
  beforeAll(async () => {
    files = await generate(model("is disclosureAudited", "is readAudited"));
  }, 60_000);

  it("ships the kit verbatim, and only with a read observer", async () => {
    expect(files.get(KIT)).toBe(readFileSync("kit/node/platform/recording-reads.ts", "utf8"));
    const plain = await generate(model("", "is changeAudited"));
    expect([plain.has(KIT), plain.has(RECORDER)]).toEqual([false, false]);
    expect([...plain.values()].join("\n")).not.toMatch(/ServedRows|recordingReads|runRead|appendAll/);
  });

  it("every call of an observed serializer sits in a recorded read", () => {
    let calls = 0;
    for (const [path, text] of files) {
      if (!path.endsWith(".ts") || path.endsWith(".wire.ts")) continue;
      for (const line of text.split("\n")) {
        if (!/\b(visit|patient)Wire\(/.test(line)) continue;
        calls++;
        expect(line, path).toMatch(
          /recordingReads\(\{ db, events \}, "\w+", async \(served\) => /,
        );
      }
    }
    // By id and as a page, for each of the two aggregates.
    expect(calls).toBe(4);
  });

  it("the mask decides what was disclosed, never the value", () => {
    const wire = files.get("d/wards/visit.wire.ts")!;
    const record = wire.slice(wire.indexOf("served.add("), wire.indexOf("return answered;"));
    expect(record).toContain('currentUser.role === "medic") ? [disclosed("notes"');
    expect(record).not.toMatch(/\banswered\b|\.notes\b/);
  });

  it("the trail's own rows are served as they were", () => {
    expect(files.get("d/wards/auditEntry.wire.ts")).not.toContain("served");
  });

  it("audit entries alone go out as one INSERT, with no transaction around it", () => {
    const recorder = files.get(RECORDER)!;
    expect(recorder).toContain("(db, events).appendAll(appended)");
    expect(recorder).not.toContain("transaction");
  });

  it("an event raised by a read is recorded with the rows", async () => {
    const emits = "observe onRead { emit Seen { shape: served.shape } }";
    const recorder = (await generate(model("", "is readAudited", emits))).get(RECORDER)!;
    expect(recorder).toContain('raised.push({ type: "Seen", shape: served.shape })');
    expect(recorder).toMatch(
      /transaction\(async \(tx\)[\s\S]*appendAll[\s\S]*recordDurable\?\.\(raised, tx\)/,
    );
  });
});
