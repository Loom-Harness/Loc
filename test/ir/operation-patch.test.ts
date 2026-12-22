import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";
import { generateSystemFiles } from "../_helpers/generate.js";

// `patch(a, b)` makes an `update` a partial update (RS-47).  These are the
// refusals and the call forms; the wire behaviour is the corpus fixtures'
// (`scaffold-handlers-merge-patch`, `merge-patch-gate-scaffolded`).

const model = (agg: string, context = ""): string => `
system Notes {
  subdomain P {
    context T has handlers {
      aggregate Note {
        title: string
        body: string?
        code: string immutable
${agg}
      }
${context}
    }
  }
  api A has routes(of: P)
  storage primary { type: postgres }
  resource st { for: T, kind: state, use: primary }
  deployable api { platform: node contexts: [T] dataSources: [st] serves: A port: 4000 }
}
`;

const PATCH = "operation update(title: string, body: string?) { patch(title, body) }";

async function codes(src: string): Promise<string[]> {
  const r = await validate(src);
  return r.diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code}`);
}

describe("patch(…)", () => {
  it.each([
    ["outside update", "operation rename(title: string) { patch(title) }"],
    [
      "a parameter it does not name",
      "operation update(title: string, body: string?) { patch(title) }",
    ],
    ["an immutable field", "operation update(code: string) { patch(code) }"],
    ["an argument that is no parameter", `operation update(title: string) { patch("x") }`],
    ["twice", "operation update(title: string) { patch(title)  patch(title) }"],
  ])("refuses %s", async (_name, op) => {
    expect(await codes(model(op))).toContain("loom.operation-patch");
  });

  const handler = (cmd: string, call: string): string => `
      command Revise { ${cmd} }
      commandHandler Revise(cmd: Revise) { let n = Note.get(cmd.note)  ${call} }`;

  it("refuses an optional record field passed on its own", async () => {
    const src = model(
      PATCH,
      handler("note: Note id, title: string, body: string?", "n.update(cmd.title, cmd.body)"),
    );
    expect(await codes(src)).toEqual(["loom.operation-patch"]);
  });

  it("refuses a record field that names no parameter", async () => {
    const src = model(PATCH, handler("note: Note id, title: string, extra: int", "n.update(cmd)"));
    expect(await codes(src)).toEqual(["loom.operation-patch"]);
  });

  it("keeps the stored value for a field the record or the call leaves out", async () => {
    const src = model(
      `${PATCH}
        operation retitle() { }`,
      `${handler("note: Note id, title: string", "n.update(cmd)")}
      command Clear { note: Note id }
      commandHandler Clear(cmd: Clear) { let n = Note.get(cmd.note)  n.update(body: null) }`,
    );
    const files = await generateSystemFiles(src);
    const dispatch = [...files].find(([k]) => k.endsWith("t/dispatch.ts"))?.[1] ?? "";
    expect(dispatch).toContain("(cmd.title === undefined ? n.title : cmd.title), n.body)");
    expect(dispatch).toContain("n.update(n.title, null)");
  });
});
