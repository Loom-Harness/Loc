// What a lineage lists and what the check on it judges are one set.  The
// emitters record `collectLeaves`, on every backend; the check labels each
// recorded input.  Here every stored field counts as hidden, and the fields an
// emitted input reads are resolved without the label flow: each must be among
// those the check judged.

import { describe, expect, it } from "vitest";
import { collectLeaves } from "../../src/generator/_stmt/leaves.js";
import { followStores } from "../../src/ir/enrich/mask-flow.js";
import { maskScope } from "../../src/ir/plan/mask-scope.js";
import type { AggregateIR, BoundedContextIR, ExprIR, TypeIR } from "../../src/ir/types/loom-ir.js";
import { lineageInputs } from "../../src/ir/util/lineage-inputs.js";
import { walkStmtsDeep } from "../../src/ir/util/walk.js";
import { expectReach } from "../_helpers/census-reach.js";
import { dddSourceOf, inlineDddDocuments, trackedDddFiles } from "../_helpers/ddd-corpus.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const TRUE: ExprIR = { kind: "literal", lit: "bool", value: "true" };

const entityIn = (t: TypeIR | undefined): string | undefined =>
  t?.kind === "optional"
    ? entityIn(t.inner)
    : t?.kind === "array"
      ? entityIn(t.element)
      : t?.kind === "entity"
        ? t.name
        : undefined;

/** The stored fields a recorded input shows, read off the declarations. */
function shown(e: ExprIR, agg: AggregateIR): string[] {
  const entity = (name: string) => [agg, ...agg.parts].find((x) => x.name === name);
  const inside = (name: string): string[] => {
    const held = entity(name);
    if (!held) return [];
    const own = held.fields.map((f) => `${name}.${f.name}`);
    return [...own, ...held.contains.flatMap((c) => inside(c.partName))];
  };
  const field = (owner: string, name: string): string[] => {
    const held = entity(owner);
    const part = held?.contains.find((c) => c.name === name)?.partName;
    if (part) return inside(part);
    return held?.fields.some((f) => f.name === name) ? [`${owner}.${name}`] : [];
  };
  if (e.kind === "ref") {
    if (e.refKind === "this-prop") return field(agg.name, e.name);
    const whole = entityIn(e.type);
    return whole === undefined ? [] : inside(whole);
  }
  if (e.kind !== "member") return [];
  const receiver = e.receiver;
  if (receiver.kind === "this") return field(agg.name, e.member);
  const owner = entityIn(e.receiverType);
  // `lines.count` records a number, not the lines.
  if (owner !== undefined && e.receiverType?.kind !== "array") return field(owner, e.member);
  return owner === undefined ? shown(receiver, agg) : [];
}

interface Write {
  at: string;
  shown: string[];
  judged: ReadonlySet<string>;
}

function writesOf(ctx: BoundedContextIR): Write[] {
  const scope = maskScope(ctx, [ctx], { forOthers: true, hides: () => TRUE });
  return ctx.aggregates.flatMap((agg) => {
    const marked = new Set(agg.fields.filter((f) => f.provenanced).map((f) => f.name));
    if (marked.size === 0) return [];
    return [...agg.creates, ...agg.operations].flatMap((op) => {
      const judged = new Map<string, Set<string>>();
      followStores({ stmts: op.statements }, agg.name, scope, {
        accept: () => {},
        store: (s) => {
          if (s.exit !== "field" || s.at !== undefined || s.owner !== agg.name) return;
          const at = judged.get(s.field!) ?? new Set<string>();
          judged.set(s.field!, at);
          for (const key of s.named?.keys() ?? []) at.add(key);
        },
      });
      const out: Write[] = [];
      for (const top of op.statements) {
        walkStmtsDeep(top, (s) => {
          if (s.kind !== "assign" && s.kind !== "add" && s.kind !== "remove") return;
          const target = s.target.segments.length === 1 ? s.target.segments[0]! : "";
          if (!marked.has(target)) return;
          const recorded: ExprIR[] = [];
          const keep = (x: ExprIR): string => {
            recorded.push(x);
            return "";
          };
          collectLeaves(s.value, keep, [], (name) => agg.functions.find((f) => f.name === name));
          out.push({
            at: `${agg.name}.${op.name} ${target}`,
            shown: recorded.flatMap((x) => shown(x, agg)),
            judged: judged.get(target) ?? new Set(),
          });
        });
      }
      return out;
    });
  });
}

async function writesIn(text: string): Promise<Write[]> {
  const { model, doc } = await parseString(text, { validate: false });
  if (doc.parseResult.parserErrors.length > 0) return [];
  const loom = toLoomModel(model);
  const contexts = [
    ...loom.contexts,
    ...loom.systems.flatMap((s) => s.subdomains.flatMap((d) => d.contexts)),
  ];
  return contexts.flatMap(writesOf);
}

const unjudged = (writes: Write[]): string[] =>
  writes.flatMap((w) => w.shown.filter((f) => !w.judged.has(f)).map((f) => `${w.at}: ${f}`));

describe("the lineage a provenanced write records", () => {
  it("shows no field the check did not judge, in any shape", async () => {
    const writes = await writesIn(`system S { subdomain M { context C {
      valueObject Home { rank: int }
      aggregate P is optimisticallyConcurrent {
        pay: int  home: Home  a: int provenanced = 0  b: int provenanced = 0  c: int provenanced = 0
        d: int provenanced = 0  e: int provenanced = 0  f: int provenanced = 0
        contains lines: Line[]
        entity Line { no: int  cost: int }
        function twice(n: int): int = n * pay
        operation local() { let p = pay  a := p + 1 }
        operation call() { b := twice(pay) }
        operation held() { c := home.rank }
        operation total() { d := lines.sum(l => l.no) }
        operation count() { e := lines.count }
        operation chosen() { f := exposed(pay > 1 ? 1 : 2) }
      } } } }`);
    expect(writes.map((w) => w.shown)).toEqual([
      [],
      ["P.pay"],
      ["P.home"],
      ["Line.no", "Line.cost"],
      [],
      ["P.pay"],
    ]);
    expect(unjudged(writes)).toEqual([]);
    // A local is no field: the check follows it to the one it was read from.
    expect([...writes[0]!.judged]).toEqual(["P.pay"]);
  });

  it("agrees over every provenanced write of the models in the tree", async () => {
    const texts = [
      ...trackedDddFiles().map((f) => ({ name: f, text: dddSourceOf(f) })),
      ...inlineDddDocuments().map((d) => ({ name: `${d.file}:${d.line}`, text: d.text })),
    ].filter((d) => /\bprovenanced\b/.test(d.text));
    const problems: string[] = [];
    let seen = 0;
    for (const { name, text } of texts) {
      const writes = await writesIn(text);
      seen += writes.length;
      problems.push(...unjudged(writes).map((p) => `${name} ${p}`));
    }
    expect(problems).toEqual([]);
    expectReach("provenanced writes", seen, 40);
  }, 120_000);
});

async function paths(functions: string, value: string): Promise<string[]> {
  const { model, errors } = await parseString(`context C {
    aggregate Order {
      price: int
      lines: Line[]
      contains rows: Row[]
      entity Row { cost: int }
      total: int provenanced
      ${functions}
      operation order(q: int) { total := ${value} }
    }
    valueObject Line { n: int }
  }`);
  expect(errors).toEqual([]);
  const agg = toLoomModel(model).contexts[0]!.aggregates[0]!;
  const write = agg.operations[0]!.statements[0]!;
  if (write.kind !== "assign") throw new Error(write.kind);
  return lineageInputs(write.value, (n) => agg.functions.find((f) => f.name === n)).map((x) =>
    x.kind === "ref" ? x.name : x.kind === "member" ? x.member : x.kind,
  );
}

describe("lineage inputs through a function", () => {
  it("lists a field once however often it is read", async () => {
    expect(await paths("function calc(): int = price + price", "price + calc()")).toEqual([
      "price",
    ]);
  });

  it("ends on functions that call each other", async () => {
    const fns = "function a(n: int): int = n > 0 ? b(n) : price  function b(n: int): int = a(n)";
    expect(await paths(fns, "a(q)")).toEqual(["q", "price"]);
  });

  it("lists what a block body and a lambda read of the row, not their own names", async () => {
    const fns = "function sum(): int { let extra = price  return rows.sum(r => r.cost) + extra }";
    expect(await paths(fns, "sum()")).toEqual(["price", "rows"]);
  });
});
