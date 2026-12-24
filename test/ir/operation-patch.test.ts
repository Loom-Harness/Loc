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

describe("an update that only assigns", () => {
  // The contract, not a request: a `test e2e` that leaves a required parameter
  // out is refused (`loom.e2e-missing-required-field`).
  const required = async (body: string): Promise<unknown> => {
    const op = `operation update(title: string, body: string?) { ${body} }`;
    const files = await generateSystemFiles(model(op));
    const doc = [...files].find(([k]) => k.endsWith(".openapi.json"))?.[1] ?? "{}";
    const schemas = JSON.parse(doc).components.schemas as Record<string, { required?: string[] }>;
    const [, request] = Object.entries(schemas).find(([k]) => /^Update.*Request$/.test(k)) ?? [];
    return request?.required ?? [];
  };

  it("requires what `patch(…)` lets a caller leave out", async () => {
    expect(await required("title := title  body := body")).toEqual(["title"]);
    expect(await required("patch(title, body)")).toEqual([]);
  });
});

describe("n.patch(cmd)", () => {
  const handler = (cmd: string, call = "n.patch(cmd)"): string =>
    model(
      "",
      `      command Amend { note: Note id, ${cmd} }
      commandHandler Amend(cmd: Amend) { let n = Note.get(cmd.note)  ${call} }`,
    );

  it.each([
    ["a field the aggregate does not have", "extra: int", "n.patch(cmd)"],
    ["an immutable field", "code: string", "n.patch(cmd)"],
    ["a wrong type", "title: int", "n.patch(cmd)"],
    ["a value in place of the command", "title: string", "n.patch(cmd.title)"],
  ])("refuses %s", async (_name, fields, call) => {
    expect(await codes(handler(fields, call))).toContain("loom.operation-patch");
  });

  it("is called by the handler and served by no route of its own", async () => {
    const files = await generateSystemFiles(handler("title: string?"));
    const all = [...files].filter(([k]) => k.startsWith("api/"));
    const text = (end: string): string => all.find(([k]) => k.endsWith(end))?.[1] ?? "";
    expect(text("t/dispatch.ts")).toContain(
      "n.patchAmend((cmd.title === undefined ? n.title : cmd.title))",
    );
    // Absence: the operation behind `patch` must not reach the HTTP surface,
    // where it would write past `update`'s gates.
    const served = [...files].filter(
      ([k]) => k.endsWith("routes.ts") || k.endsWith(".openapi.json"),
    );
    expect(served.length).toBeGreaterThan(0);
    for (const [, v] of served) {
      expect(v).not.toContain("patchAmend");
      expect(v).not.toContain("patch_amend");
    }
  });
});

describe("patch on a subtype", () => {
  const src = model(
    "",
    `      abstract aggregate Instrument { holder: string }
      aggregate Card extends Instrument {
        last4: string
        operation update(holder: string, last4: string) { patch(holder, last4) }
      }
      command Rename { card: Card id, holder: string? }
      commandHandler Rename(cmd: Rename) { let c = Card.get(cmd.card)  c.patch(cmd) }`,
  );

  it("names the fields its base declares, in 'update' and in 'n.patch(cmd)'", async () => {
    expect(await codes(src)).toEqual([]);
    const files = await generateSystemFiles(src);
    const card = [...files].find(([k]) => k.endsWith("t/card.ts"))?.[1] ?? "";
    // Spelling of the write itself: a dropped argument lowers to nothing and
    // still compiles.
    expect(card).toContain(
      "public update(holder: string, last4: string): void {\n    this._holder = holder;",
    );
    expect(card).toContain(
      "public patchRename(holder: string): void {\n    this._holder = holder;",
    );
  });
});
