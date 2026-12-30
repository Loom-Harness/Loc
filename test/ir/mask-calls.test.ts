// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md) for every way a value, or the choice
// of what runs, passes from one place of an operation body to another: a refused body emits
// nothing and a gated one refuses before it runs, so no booted tier can say which of the
// two an author gets.  `test/system/rule-flow.test.ts` calls what is let through.

import { describe, expect, it } from "vitest";
import { loadMigratableSource } from "../../src/api/evolve.js";
import { modelOf } from "../support/rule-flow/bodies.mjs";
import { shapeGroups } from "../support/rule-flow/shapes.mjs";

/** The fields whose gate the operation takes; every other shape is refused. */
const GATED: Record<string, string[]> = {
  "a part the caller picks": ["Line.sal"],
  "a return in a loop, then a gated write": ["pay"],
  "a value of the turn before": ["pay"],
  "a value of the turn before, in parts": ["Line.sal"],
  "a derived member of a part, in a loop": ["Line.sal"],
  "a derived member of a part, summed": ["pay"],
  "a derived member over parts": ["pay"],
  "the answer of a body that calls itself, stored": ["pay"],
  "what decides that a body calls itself": ["pay"],
  "a call in the second operand of or": ["pay"],
};

async function verdict(text: string, i: number): Promise<string | string[]> {
  const loaded = await loadMigratableSource(modelOf([{ i, text }], true));
  if ("error" in loaded) {
    return [
      ...new Set(loaded.error.filter((d) => d.severity === "error").map((d) => d.code)),
    ].join();
  }
  const emp = loaded.loom.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find(
    (a) => a.name === "Emp",
  )!;
  const op = emp.operations.find((o) => o.name === `o${i}`)!;
  return op.statements.flatMap((s) =>
    s.kind === "requires" && s.maskWriteOf ? [s.maskWriteOf] : [],
  );
}

describe("field rules follow values through calls", () => {
  for (const { i, name, text } of shapeGroups()) {
    it(`${name}: ${GATED[name] ? `the gate of ${GATED[name]}` : "refused"}`, async () => {
      expect(await verdict(text, i)).toEqual(GATED[name] ?? "loom.mask-flow");
    });
  }

  // What the same constructs do with values nobody is kept from stays open to every caller.
  const HONEST: Record<string, string> = {
    "a call in an arm the caller chooses": "let r = q > 5 ? @a(1, q) : 0",
    "a called body that calls itself": "let r = @b(2, q)  tot := r",
    "a part's derived member": "for l in lines { l.v := s }  tot := lines.sum(l => l.big)",
    "a hidden field filled from the row": "for l in lines { l.sal := l.v }",
    "a hidden field cleared": "pay := 0  tot := q",
  };
  const before = `private operation @a(k: int, q: int): int { tot := q return 1 }
    private operation @b(k: int, q: int): int { if k > 0 { let r = @b(k - 1, q) return r + 1 } return q }`;
  for (const [name, body] of Object.entries(HONEST)) {
    it(`${name}: open`, async () => {
      const args = "q: int, s: int, es: int[], ln: Line id, pk: Pick id";
      const text = `${before}\noperation o9(${args}) { ${body} }`.replaceAll("@", "p9");
      expect(await verdict(text, 9)).toEqual([]);
    });
  }

  it("a handler that hands its command to `patch`: the gate of the field", async () => {
    const at = "context C has handlers {";
    const source = modelOf([]).replace(
      at,
      `${at} command Amend { emp: Emp id, pay: int }
       commandHandler Amend(c: Amend) { let e = Emp.get(c.emp)  e.patch(c) }`,
    );
    const loaded = await loadMigratableSource(source);
    if ("error" in loaded) throw new Error(JSON.stringify(loaded.error));
    const { aggregates } = loaded.loom.systems[0]!.subdomains[0]!.contexts[0]!;
    const patch = aggregates.flatMap((a) => a.operations).find((o) => o.name === "patchAmend")!;
    expect(patch.statements.flatMap((s) => (s.kind === "requires" ? [s.maskWriteOf] : []))).toEqual(
      ["pay"],
    );
  });
});
