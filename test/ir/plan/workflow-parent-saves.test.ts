// Gate for D-PARENT-FIRST (docs/decisions).
// A created aggregate is saved before the loop or branch that writes rows
// reading it, and is not saved again at the exit unless something changes it
// afterwards.

import { describe, expect, it } from "vitest";
import {
  deferredCreates,
  FROZEN_SAVES,
  LIVE_SAVES,
  type ParentFirstSaves,
  parentFirstSaves,
  withParentFirstSaves,
} from "../../../src/ir/plan/index.js";
import type { CommandHandlerIR } from "../../../src/ir/types/loom-ir.js";
import { buildLoomModel, enrichedContexts, hostSource } from "../../_helpers/ir.js";

const handlerNamed = (text: string, name: string): Promise<CommandHandlerIR> =>
  handlerIn(hostSource(text), name);

async function handlerIn(source: string, name: string): Promise<CommandHandlerIR> {
  const handler = enrichedContexts(await buildLoomModel(source))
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
    const plan = parentFirstSaves(wf.statements, wf.savesAtExit, LIVE_SAVES);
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
    const plan = parentFirstSaves(wf.statements, wf.savesAtExit, LIVE_SAVES);
    expect(plan.before.size).toBe(1);
    expect(plan.remaining.map((s) => s.name)).toEqual(["b"]);
  });

  it("saves nothing early when the loop writes no rows or never reads the parent", async () => {
    const unread = FIXTURE.replace("parent: string(b.id)", 'parent: "none"');
    const wf = await fanOut(unread);
    expect(parentFirstSaves(wf.statements, wf.savesAtExit, LIVE_SAVES).before.size).toBe(0);
  });

  it("hands a nesting statement only the saves it still owes", async () => {
    const wf = await fanOut(FIXTURE);
    const loop = wf.statements.find((s) => s.kind === "for-each");
    expect(loop).toBeDefined();
    expect(withParentFirstSaves(loop!, LIVE_SAVES)).toMatchObject({ kind: "for-each" });
    // A statement that nests no body comes back unchanged.
    const first = wf.statements[0]!;
    expect(withParentFirstSaves(first, LIVE_SAVES)).toBe(first);
  });
});

describe("saves ahead of a `with` block", () => {
  const body = async (lines: string) => {
    const text = `
system S {
  roles { clerk  janitor }
  user { id: string  role: string }
  user Janitor { role: janitor }
  subdomain D { context Stock {
    error Short { left: int }
    aggregate Bin has crud {
      name: string
      stock: int
      operation take(n: int) { stock := stock - n }
      operation tryTake(n: int): int or Short { if n > stock { fail Short { left: stock } }  stock := stock - n  return stock }
    }
    commandHandler settle(b: Bin id, n: int) {
${lines}
    }
  } }
}
language Domain { term Bin { plural: Bins } }`;
    const wf = await handlerIn(text, "settle");
    const named = (plan: ParentFirstSaves) => ({
      before: [...plan.before].map(([i, es]) => [i, es.map((e) => e.name)]),
      exit: plan.remaining.map((e) => e.name),
    });
    const loop = wf.statements.find((s) => s.kind === "for-each");
    return {
      ...named(parentFirstSaves(wf.statements, wf.savesAtExit, LIVE_SAVES)),
      ...(loop
        ? { loop: named(parentFirstSaves(loop.body, loop.savesPerIteration, LIVE_SAVES)) }
        : {}),
    };
  };
  const GET = "let a = Bin.get(b)";
  const BLOCK = "with currentUser = Janitor { a.take(1) }";

  it("saves what the body changed before the block, and nothing again after it", async () => {
    expect(await body(`${GET}\n a.take(n)\n ${BLOCK}`)).toEqual({
      before: [[2, ["a"]]],
      exit: [],
    });
  });

  it("saves a created row ahead of the block that changes it", async () => {
    expect(await body(`let a = Bin.create(name: "x", stock: n)\n ${BLOCK}`)).toEqual({
      before: [[1, ["a"]]],
      exit: [],
    });
  });

  it("keeps the exit save of a change after the block", async () => {
    expect(await body(`${GET}\n ${BLOCK}\n a.take(n)`)).toEqual({ before: [], exit: ["a"] });
  });

  it("saves ahead of each block the row was changed before", async () => {
    const twice = `${GET}\n a.take(n)\n ${BLOCK}\n a.take(n)\n ${BLOCK}`;
    expect(await body(twice)).toEqual({
      before: [
        [2, ["a"]],
        [4, ["a"]],
      ],
      exit: [],
    });
  });

  it("saves ahead of a branch that holds the block", async () => {
    expect(await body(`${GET}\n a.take(n)\n if n > 1 { ${BLOCK} }`)).toEqual({
      before: [[2, ["a"]]],
      exit: [],
    });
  });

  it("saves at the end of a loop's body what a turn changed after the block, and not again after the loop", async () => {
    const wf = await body(`${GET}\n let rows = Bin.all()\n for r in rows { ${BLOCK}  a.take(n) }`);
    expect(wf).toEqual({ before: [], exit: [], loop: { before: [], exit: ["a"] } });
  });

  it("saves a turn's change ahead of the block when it stands there", async () => {
    const wf = await body(`${GET}\n let rows = Bin.all()\n for r in rows { a.take(n)  ${BLOCK} }`);
    expect(wf).toEqual({ before: [], exit: [], loop: { before: [[1, ["a"]]], exit: [] } });
  });

  it("adds no save for a row the block does not change, or a branch already saved", async () => {
    const other = `${GET}\n a.take(n)\n with currentUser = Janitor { let c = Bin.get(b)  c.take(1) }`;
    expect(await body(other)).toEqual({ before: [], exit: ["a"] });
    expect((await body(`${GET}\n if n > 1 { a.take(n) }\n ${BLOCK}`)).before).toEqual([]);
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

// Gate for the rule that a row is saved before the statement that removes it.
describe("a changed row that is removed", () => {
  const body = (text: string): Promise<CommandHandlerIR> =>
    fanOut(`
      context Fanout {
        aggregate Node has crud {
          label: string
          operation rename(to: string) { label := to }
        }
        commandHandler fanOut(a: Node id, gone: bool) {
          let x = Node.get(a)
          ${text}
        }
      }
      language Domain { term Node { plural: Nodes } }`);
  const placed = (plan: ParentFirstSaves) => ({
    before: [...plan.before].map(([at, entries]) => [at, entries.map((e) => e.name)]),
    remaining: plan.remaining.map((e) => e.name),
  });

  it("is saved just before the removal, and not at the end", async () => {
    const h = await body('x.rename("bye")  Node.remove(x)');
    const plan = parentFirstSaves(h.statements, h.savesAtExit, LIVE_SAVES);
    expect(placed(plan)).toEqual({ before: [[2, ["x"]]], remaining: [] });
  });

  it("is saved before a branch that removes it", async () => {
    const h = await body('x.rename("bye")  if gone { Node.remove(x) }');
    const plan = parentFirstSaves(h.statements, h.savesAtExit, LIVE_SAVES);
    expect(placed(plan)).toEqual({ before: [[2, ["x"]]], remaining: [] });
  });

  it("owes nothing when nothing changed it", async () => {
    const h = await body("if gone { Node.remove(x) }");
    const plan = parentFirstSaves(h.statements, h.savesAtExit, LIVE_SAVES);
    expect(placed(plan)).toEqual({ before: [], remaining: [] });
  });

  it("is saved at the end on a frozen target", async () => {
    const h = await body('x.rename("bye")  Node.remove(x)');
    const plan = parentFirstSaves(h.statements, h.savesAtExit, FROZEN_SAVES);
    expect(placed(plan)).toEqual({ before: [], remaining: ["x"] });
  });
});
