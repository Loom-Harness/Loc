// A body that reuses a name hands every later phase one name per binding
// (`src/ir/lower/body-names.ts`), and every reference and save follows it.

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import type { WorkflowStmtIR } from "../../../src/ir/types/loom-ir.js";
import { allContexts } from "../../../src/ir/types/loom-ir.js";
import { buildSequenceDiagram, buildWorkflowDiagram } from "../../../src/system/mermaid.js";
import { parseString } from "../../_helpers/parse.js";
import { validate } from "../../_helpers/versioned.js";

const model = (body: string) => `
system S { subdomain D { context C {
  aggregate Note {
    text: string
    marks: int = 0
    create(text: string) { text := text }
    operation mark(by: int) { marks := marks + by }
    destroy { }
  }
  criterion Texted(t: string) of Note = text == t
  command H { t: string  id: Note id }
  commandHandler H(cmd: H): int { ${body}  return 1 }
} } }
language Domain { term Note { plural: Notes } }`;

async function bodyOf(body: string): Promise<readonly WorkflowStmtIR[]> {
  const { model: ast, errors } = await parseString(model(body));
  expect(errors).toEqual([]);
  const ctx = allContexts(enrichLoomModel(lowerModel(ast)))[0]!;
  return ctx.commandHandlers[0]!.statements;
}

/** Each binding, operation call and delete of a body, with the saves of a block. */
function acts(body: readonly WorkflowStmtIR[]): string[] {
  return body.flatMap((s): string[] => {
    switch (s.kind) {
      case "repo-let":
      case "factory-let":
        return [`let ${s.name}`];
      case "op-call":
        return [`${s.target}.${s.op}`];
      case "repo-delete":
        return [`remove ${s.entity.kind === "ref" ? s.entity.name : "?"}`];
      case "if-let":
        return [
          `if let ${s.var}`,
          ...s.retrievalArgs.flatMap((a) =>
            s.op === "bound" && a.kind === "ref" ? [`= ${a.name}`] : [],
          ),
          ...acts(s.thenBody),
          `saves [${s.savesInThen.map((x) => x.name)}]`,
          ...(s.elseBody ? ["else", ...acts(s.elseBody)] : []),
        ];
      case "for-each":
        return [
          `for ${s.var}`,
          ...acts(s.body),
          `saves [${s.savesPerIteration.map((x) => x.name)}]`,
        ];
      default:
        return [s.kind];
    }
  });
}

describe("the IR names of a body's bindings", () => {
  it.each([
    [
      "a narrowed row takes a name beside the optional one",
      `let n = Note.find(Texted(cmd.t))  if let n = n { n.mark(1) }`,
      ["let n", "if let n2", "= n", "n2.mark", "saves [n2]"],
    ],
    [
      "two lookups of one block do not share a name",
      `if let n = Note.find(Texted(cmd.t)) { n.mark(1) }  if let n = Note.find(Texted("b")) { n.destroy() }`,
      ["if let n", "n.mark", "saves [n]", "if let n2", "remove n2", "saves []"],
    ],
    [
      "a row bound after a loop is not the one the loop binds",
      `for i in Note.all(Texted(cmd.t), page: { offset: 0, limit: 5 }) { let n = Note.get(i.id)  n.mark(1) }
       let n = Note.get(cmd.id)  n.mark(2)`,
      ["let n", "n.mark", "saves [n]", "let n2", "n2.mark"],
    ],
    [
      "a loop variable that hides a row, and the row after the loop",
      `let n = Note.get(cmd.id)  for n in Note.all(Texted(cmd.t), page: { offset: 0, limit: 5 }) { n.mark(1) }  n.mark(2)`,
      ["let n", "for n2", "n2.mark", "saves [n2]", "n.mark"],
    ],
    [
      "a chosen name is one the body does not spell",
      `let n2 = Note.get(cmd.id)  if let n = Note.find(Texted(cmd.t)) { n.mark(1) }  let n = Note.get(cmd.id)  n.mark(1)  n2.mark(1)`,
      ["let n2", "if let n", "n.mark", "saves [n]", "let n3", "n3.mark", "n2.mark"],
    ],
  ])("%s", async (_name, body, want) => {
    const got = acts(await bodyOf(body));
    // A read in a loop's head is hoisted under a name of its own.
    expect(got.filter((l) => !/^(for i|saves \[\]$|repo-run)/.test(l) || want.includes(l))).toEqual(
      want,
    );
  });

  it("keeps the source name of a loop variable that hides a parameter", async () => {
    const got = acts(
      await bodyOf(
        `for cmd in Note.all(Texted("a"), page: { offset: 0, limit: 5 }) { cmd.mark(1) }  let n = Note.get(cmd.id)`,
      ),
    );
    expect(got.filter((l) => /^(for cmd|cmd)/.test(l))).toEqual(["for cmd", "cmd.mark"]);
  });

  it("keeps the source name of loops side by side", async () => {
    const loop = `for n in Note.all(Texted(cmd.t), page: { offset: 0, limit: 5 }) { n.mark(1) }`;
    const got = acts(await bodyOf(`${loop}  ${loop}`));
    expect(got.filter((l) => l.startsWith("for "))).toEqual(["for n", "for n"]);
  });

  it.each([
    ["a lambda parameter", "let k = [1, 2].where(n2 => n2 > 1).count"],
    [
      "a loop variable",
      "for n2 in Note.all(Texted(cmd.t), page: { offset: 0, limit: 5 }) { n2.mark(1) }",
    ],
    ["an `if let` variable", "if let n2 = Note.find(Texted(cmd.t)) { n2.mark(1) }"],
    [
      "the binding of a `match` expression",
      "let r = Note.find(Texted(cmd.t))  let k = match r { Note n2 => n2.marks  else => 0 }",
    ],
    ["a word nothing binds", 'let k = "n2"'],
  ])("chooses past %s", async (_name, other) => {
    const got = acts(
      await bodyOf(`${other}  let n = Note.find(Texted(cmd.t))  if let n = n { n.mark(1) }`),
    );
    expect(got).toContain("if let n3");
  });
});

describe("what a person reads names a binding as its author did", () => {
  const messages = async (body: string, code: string) =>
    (await validate(model(body))).diagnostics.filter((d) => d.code === code).map((d) => d.message);

  it.each([
    [
      "loom.nullable-receiver",
      "if let n = Note.find(Texted(cmd.t)) { n.mark(1) }  let n = Note.find(Texted(cmd.t))  n.mark(1)",
      /['`](if )?(let )?n\b/,
    ],
    [
      "loom.nullable-receiver",
      "if let n = Note.find(Texted(cmd.t)) { n.mark(1) }  let n = Note.find(Texted(cmd.t))  n.destroy()",
      /['`](if )?(let )?n\b/,
    ],
    [
      "loom.unused-let",
      "if let n = Note.find(Texted(cmd.t)) { n.mark(1) }  let n = Note.find(Texted(cmd.t))",
      /['`](if )?(let )?n\b/,
    ],
    [
      "loom.iflet-bad-source",
      "let n = Note.get(cmd.id)  if let n = n { n.mark(1) }",
      /['`](if )?(let )?n\b/,
    ],
  ])("%s", async (code, body, name) => {
    const got = await messages(body, code);
    expect(got.length).toBeGreaterThan(0);
    expect(got.join()).not.toMatch(/\bn2\b/);
    expect(got.join()).toMatch(name);
  });

  it("no check or diagram prints a block variable past `writtenName`", () => {
    const dir = "src/ir/validate/checks";
    const files = [...readdirSync(dir).map((f) => `${dir}/${f}`), "src/system/mermaid.ts"];
    const raw = files.flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(/\$\{\w+\.var\}|\b\w+: \w+\.var\b/g)].map(
        (m) => `${f}: ${m[0]}`,
      ),
    );
    expect(raw).toEqual([]);
  });

  it("the workflow diagrams", async () => {
    const { model: ast, errors } = await parseString(`
system S { subdomain D { context C {
  aggregate Note { text: string  create(text: string) { text := text } }
  criterion Texted(t: string) of Note = text == t
  command Start { t: string }
  command Next { id: Note id }
  commandHandler RunNext(c: Next): int { return 1 }
  workflow W { create(c: Start) {
    let n = Note.find(Texted(c.t))
    if let n = n { send Next { id: n.id } }
  } }
} } }
language Domain { term Note { plural: Notes } }`);
    expect(errors).toEqual([]);
    const sys = enrichLoomModel(lowerModel(ast)).systems[0]!;
    for (const text of [buildWorkflowDiagram(sys), buildSequenceDiagram(sys)]) {
      expect(text).toContain("if let n");
      expect(text).not.toMatch(/\bn2\b/);
    }
  });
});
