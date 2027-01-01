// Gate for D-CREATE-CALL-STYLE (docs/decisions).
// The closed effect IR (`ir/types/effect-ir.ts`): what a workflow / handler
// body does, derived from its lowered statements (`ir/util/effects.ts`).
//
// `expectEffects` pins a body to EXACTLY the effects listed, in program order,
// each rendered as one compact line (`load Items.load → i`, `mutate i.bump`,
// `persist i`, …) with its scope as a `[for o]` / `[then o]` / `[else o]` /
// `[<Variant> b]` prefix.  The seeded repros are the silent miscompiles the effect IR exists
// to make impossible:
//   * an explicit `Repo.save(x)` used to lower to a DELETE of the row; it is now
//     refused (`loom.workflow-explicit-save`) and contributes no effect;
//   * an uncorrelated workflow whose create assigns state now fails
//     `loom.workflow-uncorrelated-state-write` instead of emitting an unbound
//     receiver.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { EffectIR } from "../../src/ir/types/effect-ir.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { aggregateOpResolver } from "../../src/ir/util/domain-service-tier.js";
import { bodyEffects, type EffectBodyIR } from "../../src/ir/util/effects.js";
import { BODY_EFFECT_VOCABULARY } from "../../src/ir/validate/checks/body-effect-vocabulary.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import {
  isRepoWriteName,
  REPO_VERB_EFFECT,
  REPOSITORY_CONTRACT,
  repoVerbEffect,
} from "../../src/util/repository-contract.js";
import { parseString } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";

function src(members: string): string {
  return `
    system S { subdomain Core { context Shop {
      aggregate Item {
        name: string
        count: int
        operation bump() { count := count + 1 }
        destroy { }
      }
      event Bumped { item: Item id }
      criterion Busy of Item = count > 10
      ${members}
    }}}`;
}

function render(e: EffectIR): string {
  const scope = e.scope
    .map((s) =>
      s.kind === "iteration"
        ? `[for ${s.var}] `
        : s.kind === "branch"
          ? `[${s.arm} ${s.var}] `
          : `[${s.variant}${s.var ? ` ${s.var}` : ""}] `,
    )
    .join("");
  switch (e.kind) {
    case "load":
      return `${scope}load ${e.repoName}.${e.op}${e.binds ? ` → ${e.binds}` : ""}`;
    case "create":
      return `${scope}create ${e.aggName} → ${e.binds}`;
    case "mutate":
      return e.target.kind === "state"
        ? `${scope}mutate state.${e.target.field}`
        : `${scope}mutate ${e.target.name}.${e.target.op}`;
    case "read-state":
      return `${scope}read state.${e.field}`;
    case "persist":
      return `${scope}persist ${e.name}`;
    case "delete":
      return `${scope}delete ${e.repoName}`;
    case "emit":
      return `${scope}emit ${e.eventName}`;
    case "call":
      return e.target.kind === "domain-service"
        ? `${scope}call ${e.target.service}.${e.target.op}`
        : e.target.kind === "resource"
          ? `${scope}call ${e.target.resource}.${e.target.verb}`
          : `${scope}call ${e.target.api}.${e.target.operationId}`;
    case "return":
      return `${scope}return`;
    default: {
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

/** The first body in the context: a workflow's first create, else the first
 *  command handler. */
async function firstBody(members: string): Promise<EffectBodyIR> {
  const { model } = await parseString(withPlurals(src(members)), { validate: false });
  const ctx = allContexts(lowerModel(model))[0]!;
  const body = ctx.workflows[0]?.creates[0] ?? ctx.commandHandlers?.[0];
  if (!body) throw new Error("fixture declares no workflow create or command handler");
  return body;
}

async function expectEffects(members: string, expected: string[]): Promise<void> {
  expect(bodyEffects(await firstBody(members), undefined).map(render)).toStrictEqual(expected);
}

/** Like {@link expectEffects}, with the callees' declared effects resolved
 *  against the fixture's context. */
async function expectResolvedEffects(members: string, expected: string[]): Promise<void> {
  const { model } = await parseString(withPlurals(src(members)), { validate: false });
  const ctx = allContexts(lowerModel(model))[0]!;
  const body = ctx.workflows[0]?.creates[0] ?? ctx.commandHandlers?.[0];
  if (!body) throw new Error("fixture declares no workflow create or command handler");
  expect(bodyEffects(body, aggregateOpResolver(ctx)).map(render)).toStrictEqual(expected);
}

/** AST + IR diagnostic codes for the fixture. */
const IR_BACKSTOPS = new Set([
  "loom.unresolved-type",
  "loom.ir-ill-formed",
  "loom.workflow-create-position",
]);

async function codes(members: string): Promise<string[]> {
  const { model, diagnostics } = await parseString(withPlurals(src(members)), { validate: true });
  const ast = diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => String(d.code ?? (d.data as { code?: string } | undefined)?.code ?? ""));
  const ir = validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "")
    // The IR backstops speak only for a model nothing else refused; a host
    // holding the AST layer's errors drops them, as `src/api` does.
    .filter((c) => ast.length === 0 || !IR_BACKSTOPS.has(c));
  return [...ast, ...ir];
}

describe("the repository verb → effect table", () => {
  it("gives every contract verb the effect its face implies", () => {
    for (const c of REPOSITORY_CONTRACT) {
      expect(REPO_VERB_EFFECT[c.verb], c.verb).toBe(c.face === "write" ? "delete" : "load");
    }
  });

  it("classifies exactly the persistence names as `persist`", () => {
    const persist = Object.entries(REPO_VERB_EFFECT)
      .filter(([, e]) => e === "persist")
      .map(([v]) => v);
    expect(persist).toStrictEqual(["save", "insert", "update", "add", "commit"]);
  });

  it("knows nothing of a declared find or an unknown name", () => {
    expect(repoVerbEffect("byCode")).toBeUndefined();
    expect(repoVerbEffect("toString")).toBeUndefined();
    expect(isRepoWriteName("byCode")).toBe(false);
    expect(isRepoWriteName("save")).toBe(true);
    expect(isRepoWriteName("remove")).toBe(true);
  });
});

describe("workflow body effects", () => {
  it("load → mutate → exit persist (the #3300 shape without the explicit save)", async () => {
    await expectEffects(
      `workflow bumpItem { create(id: Item id) {
         let i = Item.get(id)
         i.bump()
       } }`,
      ["load Items.load → i", "mutate i.bump", "persist i"],
    );
  });

  it("an explicit `Items.save(i)` contributes no effect — it never becomes a delete", async () => {
    await expectEffects(
      `workflow bumpItem { create(id: Item id) {
         let i = Item.get(id)
         i.bump()
         Items.save(i)
       } }`,
      ["load Items.load → i", "mutate i.bump", "persist i"],
    );
    // Without the mutation the save used to delete the row outright.
    await expectEffects(
      `workflow touchItem { create(id: Item id) {
         let i = Item.get(id)
         Items.save(i)
       } }`,
      ["load Items.load → i"],
    );
  });

  it("`Items.remove(i)` deletes and is not saved again at exit", async () => {
    await expectEffects(
      `workflow dropItem { create(id: Item id) {
         let i = Item.get(id)
         Item.remove(i)
       } }`,
      ["load Items.load → i", "delete Items"],
    );
  });

  it("factory create, emit, and a state write on a correlated workflow", async () => {
    await expectEffects(
      `workflow startItem {
         itemId: Item id
         label: string
         create(itemId: Item id, name: string) {
           let x = Item.create(name: name, count: 0)
           label := name
           emit Bumped { item: itemId }
         }
       }`,
      ["create Item → x", "mutate state.label", "emit Bumped", "persist x"],
    );
  });

  it("scopes a loop body and an `if let` branch, each with its own saves", async () => {
    await expectEffects(
      `workflow sweep { create() {
         let xs = Item.all(Busy)
         for o in xs { o.bump() }
         if let b = Item.find(Busy) { b.bump() } else { emit Bumped { item: b.id } }
       } }`,
      [
        "load Items.select-many → xs",
        "[for o] mutate o.bump",
        "[for o] persist o",
        "load Items.select-one → b",
        "[then b] mutate b.bump",
        "[then b] persist b",
        "[else b] emit Bumped",
      ],
    );
  });

  it("scopes each `match` arm, the present arm saving the binding it mutated", async () => {
    await expectEffects(
      `command Close { itemId: Item id }  commandHandler close(cmd: Close) {
         let found = Item.find(cmd.itemId)
         match found {
           Item i => { i.bump() }
           else => { notFound }
         }
       }`,
      ["load Items.load-optional → found", "[Item i] mutate i.bump", "[Item i] persist i"],
    );
  });

  it("a command handler's return is its last effect", async () => {
    await expectEffects(
      `command Touch { itemId: Item id }  commandHandler touch(cmd: Touch): Item {
         let o = Item.get(cmd.itemId)
         o.bump()
         return o
       }`,
      ["load Items.load → o", "mutate o.bump", "persist o", "return"],
    );
  });
});

describe("loom.workflow-explicit-save (#3300)", () => {
  for (const verb of ["save", "insert", "update", "add", "commit"]) {
    it(`refuses \`Items.${verb}(i)\` in a command handler`, async () => {
      const got = await codes(
        `command BumpItem { id: Item id }  commandHandler bumpItem(cmd: BumpItem) {
           let i = Item.get(cmd.id)
           i.bump()
           Items.${verb}(i)
         }`,
      );
      expect(got).toStrictEqual(["loom.workflow-explicit-save"]);
    });
  }

  it("refuses it before a return and inside a nested loop body", async () => {
    expect(
      await codes(
        `command Touch { itemId: Item id }  commandHandler touch(cmd: Touch): Item {
           let o = Item.get(cmd.itemId)
           o.bump()
           Items.save(o)
           return o
         }`,
      ),
    ).toStrictEqual(["loom.workflow-explicit-save"]);
    expect(
      await codes(
        `workflow sweep { create() {
           let xs = Item.all(Busy)
           for o in xs { Items.save(o) }
         } }`,
      ),
    ).toStrictEqual(["loom.workflow-explicit-save"]);
  });

  it("leaves `Items.remove(i)` and an exit-saved mutation alone", async () => {
    const got = await codes(
      `command DropItem { id: Item id }  commandHandler dropItem(cmd: DropItem) {
         let i = Item.get(cmd.id)
         i.bump()
         Item.remove(i)
       }`,
    );
    expect(got).toStrictEqual([]);
  });
});

describe("loom.workflow-uncorrelated-state-write (#3390)", () => {
  it("refuses an uncorrelated create that assigns state", async () => {
    expect(await codes(`workflow Tally { total: int  create(n: int) { total := n } }`)).toContain(
      "loom.workflow-uncorrelated-state-write",
    );
  });

  it("refuses a nested assignment too", async () => {
    expect(
      await codes(
        `workflow Tally { total: int  create(n: int) {
           if let b = Item.find(Busy) { total := n }
         } }`,
      ),
    ).toStrictEqual(["loom.workflow-uncorrelated-state-write"]);
  });

  it("admits the correlated and the stateless spellings", async () => {
    expect(
      await codes(
        `workflow Tally { itemId: Item id  total: int  create(itemId: Item id, n: int) { total := n } }`,
      ),
    ).toStrictEqual([]);
    expect(
      await codes(
        `workflow Tally { create(id: Item id) { let i = Item.get(id)  emit Bumped { item: i.id } } }`,
      ),
    ).toStrictEqual([]);
  });
});

// The per-position vocabulary: one row per body position, one column per
// effect sort (`ir/validate/checks/body-effect-vocabulary.ts`).
describe("the body-position effect vocabulary", () => {
  it("refuses in exactly two positions; every other row admits everything", () => {
    const refusing = Object.entries(BODY_EFFECT_VOCABULARY)
      .map(([pos, row]) => [pos, Object.entries(row).filter(([, a]) => a !== "admit")] as const)
      .filter(([, refused]) => refused.length > 0)
      .map(([pos, refused]) => `${pos}: ${refused.map(([s, a]) => `${s}=${a}`).join(" ")}`);
    expect(refusing).toStrictEqual([
      "workflow-command-create-uncorrelated: mutate-state=loom.workflow-uncorrelated-state-write read-state=loom.workflow-uncorrelated-state-read",
      "query-handler: create=loom.query-handler-saves mutate-aggregate=loom.query-handler-saves mutate-state=loom.query-handler-saves persist=loom.query-handler-saves delete=loom.query-handler-saves emit=loom.query-handler-saves",
    ]);
  });

  it("refuses a query handler's emit, create and let-bound mutation", async () => {
    for (const body of [
      `emit Bumped { item: q.itemId }`,
      `let x = Item.create(name: "n", count: 0)`,
      `let o = Box.get(q.boxId)
       let r = o.peek()`,
    ]) {
      expect(
        await codes(`
          ${PEEK}
          query Look { itemId: Item id  boxId: Box id }
          queryHandler look(q: Look): string { ${body}  return "x" }`),
        body,
      ).toStrictEqual(["loom.query-handler-saves"]);
    }
    expect(
      await codes(
        `query Look { itemId: Item id }  queryHandler look(q: Look): Item { let i = Item.get(q.itemId)  return i }`,
      ),
    ).toStrictEqual([]);
  });
});

/** An aggregate whose operation returns a value — the shape a body binds with
 *  `let` — and a domain service that reads two of them. */
const PEEK = `
  aggregate Box {
    count: int
    operation peek(): int { count := count + 1  return count }
  }
  domainService Moves { operation shift(a: Box, b: Box) { precondition a.count >= b.count } }`;

describe("own-state reads (#4062)", () => {
  it("records each read of the workflow's own state", async () => {
    await expectEffects(
      `workflow startItem {
         itemId: Item id
         total: int
         create(itemId: Item id, n: int) { precondition total == 0  total := total + n }
       }`,
      ["read state.total", "read state.total", "mutate state.total"],
    );
  });

  it("refuses an uncorrelated create that reads state, at any depth", async () => {
    expect(
      await codes(`workflow Tally { total: int  create(n: int) { precondition total == 0 } }`),
    ).toStrictEqual(["loom.workflow-uncorrelated-state-read"]);
    expect(
      await codes(`workflow Tally { total: int  create(n: int) {
           if let b = Item.find(Busy) { precondition total == 0 }
         } }`),
    ).toStrictEqual(["loom.workflow-uncorrelated-state-read"]);
  });

  it("reports only the write when the create both writes and reads", async () => {
    expect(
      await codes(`workflow Tally { total: int  create(n: int) { total := total + n } }`),
    ).toStrictEqual(["loom.workflow-uncorrelated-state-write"]);
  });

  it("admits the read on a correlated workflow and in a reactor", async () => {
    expect(
      await codes(`workflow Tally {
         itemId: Item id  total: int = 0
         create(itemId: Item id) { precondition total == 0 }
       }`),
    ).toStrictEqual([]);
  });
});

describe("a mutation needs a save (#3618)", () => {
  it("saves a `let`-bound call exactly as the bare statement", async () => {
    await expectResolvedEffects(
      `${PEEK}
       workflow W { create(a: Box id, b: Box id) {
         let x = Box.get(a)
         let y = Box.get(b)
         let r = x.peek()
         let s = Moves.shift(x, y)
       } }`,
      [
        "load Boxes.load → x",
        "load Boxes.load → y",
        "mutate x.peek",
        "call Moves.shift",
        "persist x",
      ],
    );
  });

  it("a service call saves nothing; the bare op-call is saved, so admitted", async () => {
    await expectResolvedEffects(
      `${PEEK}
       workflow W { create(a: Box id, b: Box id) {
         let x = Box.get(a)
         let y = Box.get(b)
         Moves.shift(x, y)
       } }`,
      ["load Boxes.load → x", "load Boxes.load → y", "call Moves.shift"],
    );
    expect(
      await codes(`${PEEK}
        command W { a: Box id }
        commandHandler w(cmd: W) { let x = Box.get(cmd.a)  x.peek() }`),
    ).toStrictEqual([]);
  });

  it("admits a let-bound mutating operation call", async () => {
    expect(
      await codes(`${PEEK}
        command W { a: Box id }
        commandHandler w(cmd: W) { let x = Box.get(cmd.a)  let r = x.peek() }`),
    ).toStrictEqual([]);
  });

  it("admits it before a return and inside a loop body", async () => {
    expect(
      await codes(`${PEEK}
        command Poke { a: Box id }
        commandHandler poke(cmd: Poke): int {
          let x = Box.get(cmd.a)
          let r = x.peek()
          return r
        }`),
    ).toStrictEqual([]);
    expect(
      await codes(`${PEEK}
        criterion Full of Box = count > 1
        command W { }
        commandHandler w(cmd: W) {
          let xs = Box.all(Full)
          for x in xs { let r = x.peek() }
        }`),
    ).toStrictEqual([]);
  });

  it("still refuses a mutating call nested inside a larger expression", async () => {
    expect(
      await codes(`${PEEK}
        command W { a: Box id }
        commandHandler w(cmd: W) { let x = Box.get(cmd.a)  let r = x.peek() + 1 }`),
    ).toStrictEqual(["loom.workflow-mutation-unsaved"]);
  });
});

/** The first body's `factory-let`, rendered `Agg{field=<ref, member or literal>,…}`. */
async function factoryLet(members: string): Promise<string> {
  const st = (await firstBody(members)).statements[0];
  if (st?.kind !== "factory-let") return `not a factory-let: ${st?.kind}`;
  const v = (e: { kind: string; name?: string; member?: string; value?: unknown }) =>
    e.kind === "ref"
      ? String(e.name)
      : e.kind === "member"
        ? String(e.member)
        : e.kind === "literal"
          ? String(e.value)
          : e.kind;
  return `${st.aggName}{${st.fields.map((f) => `${f.name}=${v(f.value as never)}`).join(",")}}`;
}

/** A second aggregate whose declared `create(…)` lists its inputs in a
 *  different order from its properties. */
const POLL = `
  aggregate Poll {
    item: Item id
    label: string
    create(label: string, item: Item id) { }
  }
 `;

describe("factory calls: positional and named are one create", () => {
  it("lowers both spellings to the same saved factory-let", async () => {
    for (const [call, record] of [
      [`Poll.create(cmd.n, cmd.i)`, "Poll{label=n,item=i}"],
      [`Poll.create(label: cmd.n, item: cmd.i)`, "Poll{label=n,item=i}"],
      // Named arguments keep their written order; the record is keyed by name.
      [`Poll.create(item: cmd.i, label: cmd.n)`, "Poll{item=i,label=n}"],
    ] as const) {
      const wf = `${POLL}
        command W { n: string  i: Item id }
        commandHandler w(cmd: W) { let x = ${call} }`;
      expect(await factoryLet(wf), call).toBe(record);
      await expectEffects(wf, ["create Poll → x", "persist x"]);
      expect(await codes(wf), call).toStrictEqual([]);
    }
  });

  it("calls an aggregate with no declared create by name, in any order", async () => {
    const wf = `command W { n: string }  commandHandler w(cmd: W) { let x = Item.create(count: 0, name: cmd.n) }`;
    expect(await factoryLet(wf)).toBe("Item{count=0,name=n}");
    expect(await codes(wf)).toStrictEqual([]);
  });

  it("refuses the record form with loom.create-record-form", async () => {
    expect(
      await codes(
        `workflow W { create(n: string) { let x = Item.create({ name: n, count: 0 }) } }`,
      ),
    ).toStrictEqual(["loom.create-record-form"]);
  });

  it("binds positions to a declared create's parameters, in a command handler too", async () => {
    const h = `${POLL}
      command Mk { i: Item id }
      commandHandler mk(cmd: Mk) { let p = Poll.create("x", cmd.i) }`;
    expect(await factoryLet(h)).toBe("Poll{label=x,item=i}");
    expect(await codes(h)).toStrictEqual([]);
  });

  it("leaves out trailing inputs only as far as the missing-field gate allows", async () => {
    const wf = `${POLL}
      command W { n: string }
      commandHandler w(cmd: W) { let x = Poll.create(cmd.n) }`;
    expect(await factoryLet(wf)).toBe("Poll{label=n}");
    expect(await codes(wf)).toStrictEqual(["loom.workflow-create-missing-field"]);
  });

  for (const [call, needle, code] of [
    [
      `Poll.create(n, n, 1)`,
      "passes 3 positional argument(s), but the declared 'Poll.create(…)' takes 2",
      "loom.create-args",
    ],
    // Positions bind to a declared signature only; property order is none.
    [
      `Item.create(n, 0)`,
      "declares no 'create(…)' signature for positions to bind to. Name each argument, " +
        "'Item.create(name: …, count: …)'",
      "loom.create-args",
    ],
    [`Item.create(n)`, "'Item.create(name: …)'", "loom.create-args"],
    [`Poll.create(n, item: n)`, "mixes positional and named arguments", "loom.create-args"],
    [`Poll.create(title: n)`, "has no create-input field 'title'", "loom.create-unknown-field"],
    // A name that is no field at all is the field gate's, with a suggestion.
    [`Item.create(nam: n)`, "has no create-input field 'nam'", "loom.create-unknown-field"],
    [`Item.create(name: n, name: n)`, "passes 'name' twice", "loom.create-args"],
  ] as const) {
    it(`refuses \`${call}\` with ${code}`, async () => {
      const { diagnostics } = await parseString(
        withPlurals(
          src(`${POLL}
      workflow W { create(n: string) { let x = ${call} } }`),
        ),
        { validate: true },
      );
      const hit = diagnostics.filter((d) => d.code === code);
      expect(hit.map((d) => d.message).join("\n")).toContain(needle);
      expect(hit).toHaveLength(1);
    });
  }
});
