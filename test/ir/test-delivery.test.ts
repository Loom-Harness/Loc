import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";
import { generateSystemFiles } from "../_helpers/generate.js";

// `settle`, `expect(settle).toPark()` and `fail send` in a test body: where
// they are refused, and that a model which never writes them carries no hook.

const sys = (opts: { platform?: string; ctxTest?: string; e2e?: string }): string => `
system P {
  subdomain D { context C has handlers {
    aggregate Note has crud { text: string  operation mark(t: string) { text := t } }
    event Marked { note: Note id }
    command Stamp { note: Note id }
    commandHandler StampHandler(cmd: Stamp) { let n = Note.get(cmd.note)  n.mark("s") }
    workflow Stamping {
      note: Note id
      create(e: Marked) by e.note { send Stamp { note: e.note } }
    }
${opts.ctxTest ?? ""}
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${opts.platform ?? "node"} contexts: [C] dataSources: [st] serves: A port: 3000 }
${opts.e2e ?? ""}
}
language Domain {
  term Note { plural: Notes }
  term Stamping { plural: Stampings }
}`;

const block = (body: string) => `  test e2e "t" against d { ${body} }`;
const E2E = block("fail send Stamp  settle  expect(settle).toPark()");

async function codesOf(src: string): Promise<string[]> {
  const r = await validate(src);
  return r.diagnostics.filter((d) => d.severity === "error").map((d) => d.code ?? "");
}

describe("delivery statements: where they are written", () => {
  it("validate clean in a 'test e2e' against node", async () => {
    expect(await codesOf(sys({ e2e: E2E }))).toEqual([]);
  });

  it.each([
    [
      "a unit test",
      sys({ ctxTest: `    test "u" { settle  expect(1).toBe(1) }` }),
      "loom.settle-placement",
    ],
    ["a frozen backend", sys({ platform: "python", e2e: E2E }), "loom.target-frozen-unsupported"],
    ["another verb before send", sys({ e2e: block("drop send Stamp") }), "loom.settle-send-verb"],
    [
      "a record nothing sends",
      sys({ e2e: block("fail send Nothing") }),
      "loom.settle-fail-send-unknown",
    ],
    [
      "toPark on another subject",
      sys({ e2e: block("expect(1).toPark()") }),
      "loom.settle-park-subject",
    ],
  ])("refuses %s", async (_name, src, code) => {
    expect(await codesOf(src)).toContain(code);
  });
});

describe("delivery statements: what a model carries", () => {
  // Absence and verbatim shipping: nothing a booted tier can observe.
  it("emits the hooks only when a test writes them, the switch byte for byte", async () => {
    const still = await generateSystemFiles(
      sys({ e2e: block('let n = api.notes.create({ text: "a" })') }),
    );
    const all = [...still.values()].join("\n");
    expect(all).not.toContain("/__test/settle");
    expect(all).not.toContain("/__test/fail-send");
    expect(all).not.toContain("checkSend");
    const hooked = await generateSystemFiles(sys({ e2e: E2E }));
    expect(hooked.get("d/platform/test-faults.ts")).toBe(
      readFileSync(join(__dirname, "../../kit/node/platform/test-faults.ts"), "utf8"),
    );
  });
});
