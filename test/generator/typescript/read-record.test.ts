// Read audit on node: wiring no booted tier can observe.  What the generated
// code records is the `read-audit*` corpus fixtures' claim; here: which files
// exist, that an exit cannot skip the record, and that a model without a read
// observer is untouched.

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const M = "mask unless currentUser.role == medic";
const model = (ctx: string, visit: string, body = "") => `
system Clinic {
  roles { medic, auditor }
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Care {
    sensitivity { pii, phi }
    context Wards ${ctx} has handlers {
      policy { read AuditEntry requires currentUser.role == auditor }
      event Seen { shape: string }
      aggregate Patient has crud { name: string sensitive(pii) ${M} }
      aggregate Visit ${visit} has crud {
        patient: Patient id
        notes: string sensitive(phi) ${M}
        contains lines: Line[]
        entity Line { text: string sensitive(phi) ${M} }
        ${body}
      }
    }
  }
  api A has routes(of: Care)
  storage pg { type: postgres }
  resource st { for: Wards, kind: state, use: pg }
  deployable d { platform: node, contexts: [Wards], resources: [st], serves: A, port: 4000, auth: required }
}
language Domain { term Patient { plural: Patients } term Visit { plural: Visits } }`;

const RECORDER = "d/wards/read-recorder.ts";
const KIT = "d/platform/recording-reads.ts";

describe("read audit on node", () => {
  let files: ReadonlyMap<string, string>;
  beforeAll(async () => {
    files = await generateSystemFiles(model("is disclosureAudited", "is readAudited"));
  }, 60_000);

  it("ships the kit verbatim, and only with a read observer", async () => {
    // The app takes the declarations it reads, each as the kit has it.
    const kit = new Set(readFileSync("kit/node/platform/recording-reads.ts", "utf8").split("\n"));
    const shipped = files.get(KIT)!.split("\n");
    expect(shipped.filter((l) => !kit.has(l) && !l.startsWith("import "))).toEqual([]);
    expect(shipped.join("\n")).toContain("export async function recordingReads");
    const plain = await generateSystemFiles(model("", "is changeAudited"));
    expect([plain.has(KIT), plain.has(RECORDER)]).toEqual([false, false]);
    expect([...plain.values()].join("\n")).not.toMatch(/ServedRows|recordingReads|runRead/);
  });

  it("every call of an observed serializer sits in a recorded read", () => {
    let calls = 0;
    for (const [path, text] of files) {
      if (!path.endsWith(".ts") || path.endsWith(".wire.ts")) continue;
      for (const line of text.split("\n")) {
        if (!/\b(visit|patient)Wire\(/.test(line)) continue;
        calls++;
        expect(line, path).toMatch(
          /recordingReads\((?:work|requestWork\(c\)), "\w+", async \(served\) => /,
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
    expect(recorder).toContain("await new AuditEntryRepository(work).insertAll(entries);");
    expect(recorder).not.toContain("transaction");
  });

  it("an event raised by a read is recorded with the rows", async () => {
    const emits = "observe onRead { emit Seen { shape: served.shape } }";
    const recorder = (await generateSystemFiles(model("", "is readAudited", emits))).get(RECORDER)!;
    expect(recorder).toContain('raised.push({ type: "Seen", shape: served.shape })');
    expect(recorder).toMatch(
      /work\.recording\(async \(work\)[\s\S]*insertAll[\s\S]*work\.raise\(raisedBy\(work\.caller, raised\)\)/,
    );
  });
});
