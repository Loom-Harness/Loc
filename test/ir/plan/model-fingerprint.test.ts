// The model fingerprint `/info` reports (`src/ir/plan/model-fingerprint.ts`):
// a pure function of what the model says.  Reformatting the source keeps it;
// changing the model changes it.  And the toolchain version `/info` reports
// is this package's.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { modelFingerprint } from "../../../src/ir/plan/model-fingerprint.js";
import { TOOLCHAIN_VERSION } from "../../../src/util/toolchain-version.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const model = (extra = "", gap = " ") => `
system S {
  subdomain M {
    context C {
      aggregate Order with crudish {${gap}total: int ${extra}}
      repository Orders for Order { }
    }
  }
  api A from M
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
}`;

const fingerprintOf = async (src: string) =>
  modelFingerprint((await buildLoomModel(src)).systems[0]!);

describe("model fingerprint", () => {
  it("is a SHA-256, the same for the same model", async () => {
    const a = await fingerprintOf(model());
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await fingerprintOf(model())).toBe(a);
  });

  it("ignores formatting and comments", async () => {
    expect(await fingerprintOf(model("", "\n\n   // a note\n        "))).toBe(
      await fingerprintOf(model()),
    );
  });

  it("changes when the model does", async () => {
    expect(await fingerprintOf(model(" note: string"))).not.toBe(await fingerprintOf(model()));
  });
});

describe("toolchain version", () => {
  it("is the package's version", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "../../../package.json"), "utf8")) as {
      version: string;
    };
    expect(TOOLCHAIN_VERSION).toBe(pkg.version);
  });
});
