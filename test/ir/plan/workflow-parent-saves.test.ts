// Gate for D-PARENT-FIRST (docs/decisions).
// A created aggregate is saved before the loop or branch that writes rows
// reading it, and is not saved again at the exit unless something changes it
// afterwards.

import { describe, expect, it } from "vitest";
import {
  deferredCreates,
  parentFirstSaves,
  withParentFirstSaves,
} from "../../../src/ir/plan/index.js";
import type { CommandHandlerIR } from "../../../src/ir/types/loom-ir.js";
import { buildLoomModel, enrichedContexts, hostSource } from "../../_helpers/ir.js";

async function handlerNamed(text: string, name: string): Promise<CommandHandlerIR> {
  const handler = enrichedContexts(await buildLoomModel(hostSource(text)))
    .flatMap((c) => c.commandHandlers)
    .find((h) => h.name === name);
  if (!handler) throw new Error(`${name} not found`);
  return handler;
}

const fanOut = (text: string): Promise<CommandHandlerIR> => handlerNamed(text, "fanOut");

/** A handler touches one aggregate, so the parent and its rows are both Nodes. */
const FIXTURE = `
  context Fanout {
    aggregate Node has crud {
      parent: string
      label: string
      operation rename(to: string) { label := to }
    }
    criterion Seeds of Node = this.parent == "seed"
    commandHandler fanOut(name: string) {
      let b = Node.create(parent: "", label: name)
      let rows = Node.all(Seeds, page: { offset: 0, limit: 100 })
      for s in rows {
        let l = Node.create(parent: string(b.id), label: s.label)
      }
    }
  }
  language Domain { term Node { plural: Nodes } }`;

describe("parentFirstSaves", () => {
  it("saves the created parent before the loop and drops its exit save", async () => {
    const wf = await fanOut(FIXTURE);
    const plan = parentFirstSaves(wf.statements, wf.savesAtExit);
    const loopAt = wf.statements.findIndex((s) => s.kind === "for-each");
    expect([...plan.before.keys()]).toEqual([loopAt]);
    expect(plan.before.get(loopAt)?.map((s) => s.name)).toEqual(["b"]);
    expect(wf.savesAtExit.map((s) => s.name)).toEqual(["b"]);
    expect(plan.remaining).toEqual([]);
  });

  it("keeps the exit save of a parent an operation changes after the loop", async () => {
    const changed = FIXTURE.replace(
      "label: s.label)\n      }",
      'label: s.label)\n      }\n      b.rename("done")',
    );
    const wf = await fanOut(changed);
    const plan = parentFirstSaves(wf.statements, wf.savesAtExit);
    expect(plan.before.size).toBe(1);
    expect(plan.remaining.map((s) => s.name)).toEqual(["b"]);
  });

  it("saves nothing early when the loop writes no rows or never reads the parent", async () => {
    const unread = FIXTURE.replace("parent: string(b.id)", 'parent: "none"');
    const wf = await fanOut(unread);
    expect(parentFirstSaves(wf.statements, wf.savesAtExit).before.size).toBe(0);
  });

  it("hands a nesting statement only the saves it still owes", async () => {
    const wf = await fanOut(FIXTURE);
    const loop = wf.statements.find((s) => s.kind === "for-each");
    expect(loop).toBeDefined();
    expect(withParentFirstSaves(loop!)).toMatchObject({ kind: "for-each" });
    // A statement that nests no body comes back unchanged.
    const first = wf.statements[0]!;
    expect(withParentFirstSaves(first)).toBe(first);
  });
});

describe("deferredCreates", () => {
  const GUARD = `
  context Stock {
    aggregate Bin has crud {
      name: string
      stock: int
      operation take(n: int) { precondition n <= stock  stock := stock - n }
    }
    commandHandler settle(b: Bin id, n: int) {
      let r = Bin.create(name: "receipt", stock: 0)
      let bin = Bin.get(b)
      bin.take(n)
    }
  }
  language Domain { term Bin { plural: Bins } }`;

  it("writes a created aggregate at the end of the list when nothing reads it sooner", async () => {
    const wf = await handlerNamed(GUARD, "settle");
    expect(deferredCreates(wf.statements, wf.savesAtExit)).toEqual([
      { index: 0, name: "r", before: "exit" },
    ]);
  });

  it("writes a parent just before the loop that reads it", async () => {
    const wf = await fanOut(FIXTURE);
    const loopAt = wf.statements.findIndex((s) => s.kind === "for-each");
    expect(deferredCreates(wf.statements, wf.savesAtExit)).toEqual([
      { index: 0, name: "b", before: loopAt },
    ]);
  });

  it("keeps the write where the body creates it when a statement reads the aggregate sooner", async () => {
    const read = GUARD.replace("Bin.get(b)", "Bin.get(r.id)");
    const wf = await handlerNamed(read, "settle");
    expect(deferredCreates(wf.statements, wf.savesAtExit)).toEqual([]);
  });
});
