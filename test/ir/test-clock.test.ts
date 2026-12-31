import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseHelper, validate } from "../_helpers/versioned.js";

// `advance <duration>` in a test body: where it is refused, how it prints, and
// that a model which never moves time carries none of the clock.

const sys = (opts: { platform?: string; ctxTest?: string; e2e?: string }): string => `
system P {
  subdomain D { context C has handlers {
    aggregate Note has crud { text: string }
${opts.ctxTest ?? ""}
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${opts.platform ?? "node"} contexts: [C] resources: [st] serves: A port: 3000 }
${opts.e2e ?? ""}
}
language D { term Note { plural: Notes } }`;

const E2E = `  test e2e "t" against d { advance 31d  let n = A.createNote(text: "a") }`;

async function codesOf(src: string): Promise<string[]> {
  const r = await validate(src);
  return r.diagnostics.filter((d) => d.severity === "error").map((d) => d.code ?? "");
}

describe("advance: where it is written", () => {
  it("validates clean in a 'test e2e' against node", async () => {
    expect(await codesOf(sys({ e2e: E2E }))).toEqual([]);
  });

  it("is refused in a unit test", async () => {
    const codes = await codesOf(
      sys({ ctxTest: `    test "u" { advance 1d  let n = Note.create(text: "a") }` }),
    );
    expect(codes).toContain("loom.e2e-advance-placement");
  });

  it("is refused on a frozen backend", async () => {
    const codes = await codesOf(sys({ platform: "python", e2e: E2E }));
    expect(codes).toContain("loom.target-frozen-unsupported");
  });

  it("prints back as written", async () => {
    const services = createDddServices(NodeFileSystem);
    const doc = await parseHelper<Model>(services.Ddd)(sys({ e2e: E2E }));
    expect(printStructural(doc.parseResult.value.members[0]!)).toContain("advance 31d");
  });

  it("refuses another word before a duration", async () => {
    const codes = await codesOf(
      sys({ e2e: `  test e2e "t" against d { wait 1d  let n = A.createNote(text: "a") }` }),
    );
    expect(codes).toContain("loom.test-duration-verb");
  });

  it("leaves 'advance' an ordinary name, an operation's included", async () => {
    const src = sys({}).replace(
      "{ text: string }",
      "{ text: string  count: int  operation advance() { count := 1 } }",
    );
    expect(await codesOf(src)).toEqual([]);
  });
});

describe("advance: what a model carries", () => {
  // Absence and verbatim shipping: nothing a booted tier can observe.
  it("emits the clock only when a test moves time, each line from the kit", async () => {
    const still = await generateSystemFiles(
      sys({ e2e: `  test e2e "t" against d { let n = A.createNote(text: "a") }` }),
    );
    const all = [...still.values()].join("\n");
    expect([...still.keys()].filter((k) => k.endsWith("test-clock.ts"))).toEqual([]);
    expect(all).not.toContain("/__test/clock");
    const moving = await generateSystemFiles(sys({ e2e: E2E }));
    // The app holds the declarations it reads.
    const kit = readFileSync(join(__dirname, "../../kit/node/platform/test-clock.ts"), "utf8");
    const shipped = moving.get("d/platform/test-clock.ts")!;
    expect(shipped).toMatch(/^export /m);
    expect(shipped.split("\n").filter((l) => !kit.split("\n").includes(l))).toEqual([]);
  });
});
