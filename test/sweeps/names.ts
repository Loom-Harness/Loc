// The names sweep: every local, parameter and helper the node emitters write,
// used as the author's own name in each place an author can bind one.
//
// The names are read off generated output and off the runtime kit's exports, not
// listed, so a new local, type or kit export joins the sweep by itself.  Many names share one model — each has
// its own declaration around it — and a model that fails is split to say which
// name it was.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isGrammarKeyword, isSoftKeyword } from "../../src/language/soft-keywords.js";
import { system } from "./axes.js";

interface Slot {
  /** Declarations every name of the slot shares. */
  readonly shared: string;
  /** One name's own declaration; `i` keeps two of them apart. */
  readonly one: (name: string, i: number) => { readonly body: string; readonly route?: string };
}

const HOST =
  "event E { h: H id } aggregate H is optimisticallyConcurrent has crud { name: string operation go() { emit E { h: id } } operation rename(v: string) { name := v } } command Ren { h: H id v: string } commandHandler RenH(c: Ren) { let o = H.get(c.h) o.rename(c.v) } criterion By(v: string) of H = name == v";

export const NAME_SLOTS: Readonly<Record<string, Slot>> = {
  workflowLet: {
    shared: HOST,
    one: (n, i) => ({
      body: `workflow W${i} { create(q9: H id) { let ${n} = H.get(q9) send Ren { h: ${n}.id, v: ${n}.name } } }`,
    }),
  },
  workflowParam: {
    shared: HOST,
    one: (n, i) => ({
      body: `workflow W${i} { create(q8: H id, ${n}: string) { let q9 = H.get(q8) send Ren { h: q9.id, v: ${n} } } }`,
    }),
  },
  reactorLet: {
    shared: HOST,
    one: (n, i) => ({
      body: `workflow W${i} { k: H id create(q8: E) by q8.h { let ${n} = H.get(q8.h) send Ren { h: ${n}.id, v: ${n}.name } } }`,
    }),
  },
  commandHandlerLet: {
    shared: HOST,
    one: (n, i) => ({
      body: `command Do${i} { h: H id } commandHandler DoH${i}(q8: Do${i}) { let ${n} = H.get(q8.h) ${n}.rename("x") }`,
      route: `route POST "/do${i}" -> C.DoH${i}`,
    }),
  },
  handlerParam: {
    shared: HOST,
    one: (n, i) => ({
      body: `commandHandler G${i}(q8: H id, ${n}: string) { let q9 = H.get(q8) q9.rename(${n}) }`,
      route: `route POST "/g${i}/{q8}" -> C.G${i}`,
    }),
  },
  queryHandlerLet: {
    shared: HOST,
    one: (n, i) => ({
      body: `queryHandler R${i}(q8: H id): string { let ${n} = H.get(q8) return ${n}.name }`,
      route: `route GET "/r${i}/{q8}" -> C.R${i}`,
    }),
  },
  listLet: {
    shared: HOST,
    one: (n, i) => ({
      body: `queryHandler L${i}(q8: string): int { let ${n} = H.all(By(q8)) return ${n}.count }`,
      route: `route GET "/l${i}" -> C.L${i}`,
    }),
  },
  pagedHandlerParam: {
    shared: HOST,
    one: (n, i) => ({
      body: `queryHandler L${i}(${n}: string): H paged { let q9 = H.all(By(${n})) return q9 }`,
      route: `route GET "/l${i}" -> C.L${i}`,
    }),
  },
  joinAlias: {
    shared: "aggregate H has crud { name: string } aggregate J has crud { one: H id two: H id }",
    one: (n, i) => ({
      body: `projection P${i} { one: string two: string from J as q8 join H as q9 on q8.one join H as ${n} on q8.two select one = q9.name, two = ${n}.name }`,
    }),
  },
  operationParam: {
    shared: "",
    one: (n, i) => ({
      body: `aggregate K${i} is optimisticallyConcurrent { name: string operation set(${n}: string) { name := ${n} } }`,
    }),
  },
  operationLet: {
    shared: "",
    one: (n, i) => ({
      body: `aggregate K${i} is optimisticallyConcurrent { name: string operation set(q8: string) { let ${n} = q8 name := ${n} } }`,
    }),
  },
  field: {
    shared: "",
    one: (n, i) => ({
      body: `aggregate K${i} is optimisticallyConcurrent has crud { ${n}: string }`,
    }),
  },
  valueObjectType: {
    shared: "",
    one: (n, i) => ({
      body: `valueObject ${n} { x: int } aggregate K${i} is optimisticallyConcurrent has crud { v: ${n} }`,
    }),
  },
  enumType: {
    shared: "",
    one: (n, i) => ({
      body: `enum ${n} { Red, Blue } aggregate K${i} is optimisticallyConcurrent has crud { v: ${n} }`,
    }),
  },
  aggregateType: {
    shared: "",
    one: (n) => ({
      body: `aggregate ${n} is optimisticallyConcurrent has crud { name: string operation go() { name := "x" } }`,
    }),
  },
  eventType: {
    shared: "",
    one: (n, i) => ({
      body: `event ${n} { k: K${i} id } aggregate K${i} is optimisticallyConcurrent { name: string operation go() { emit ${n} { k: id } } }`,
    }),
  },
  payloadType: {
    shared: "aggregate Zq8 is optimisticallyConcurrent { name: string }",
    one: (n, i) => ({
      body: `payload ${n} { x: int } queryHandler Q${i}(): ${n} { return ${n} { x: 1 } }`,
      route: `route GET "/q${i}" -> C.Q${i}`,
    }),
  },
};

/** The slots that take a type's name; the rest take a value's. */
export const isTypeSlot = (slot: string): boolean => slot.endsWith("Type");

/** Whether the grammar takes `name` in `slot`: a join's alias is a plain
 *  identifier, where no keyword of any rule parses. */
export const slotTakes = (slot: string, name: string): boolean =>
  slot !== "joinAlias" || !isGrammarKeyword(name);

export function nameModel(slot: string, names: readonly string[]): string {
  const { shared, one } = NAME_SLOTS[slot]!;
  const parts = names.map((n, i) => one(n, i));
  return system({
    body: [shared, ...parts.map((p) => p.body)].join("\n    "),
    routes: parts.flatMap((p) => p.route ?? []).join("\n"),
    user: true,
  });
}

/** The name the harvest models bind: any that no emitter writes. */
export const NEUTRAL_NAME = "zz9";
export const NEUTRAL_TYPE = "Zz9";

/** The names the slots themselves bind beside the one under test. */
const SLOT_NAMES = new Set(["q8", "q9", NEUTRAL_NAME]);

const BINDINGS =
  /\b(?:const|let|function|class)\s+([A-Za-z_]\w*)|\((\w+)(?:,\s*(\w+))?\)\s*=>|\bcatch \((\w+)\)|^import (?:type )?\{([^}]*)\}|^import (\w+)|^import \* as (\w+)/gm;

/** Top-level declarations, exported or not. */
const DECLARATIONS =
  /^(?:export )?(?:declare )?(?:type|interface|class|abstract class|enum) (\w+)/gm;

const EXPORTS =
  /^export (?:declare )?(?:async )?(?:const|let|function|class|interface|type|enum|abstract class) (\w+)/gm;

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../kit/node");

/** What the modules of the node runtime kit export. */
function kitExports(): string[] {
  const files = fs.readdirSync(KIT, { recursive: true, encoding: "utf8" });
  return files
    .filter((f) => f.endsWith(".ts"))
    .flatMap((f) => [...fs.readFileSync(path.join(KIT, f), "utf8").matchAll(EXPORTS)])
    .map((m) => m[1]!);
}

const bindingsOf = (text: string): string[] =>
  [...text.matchAll(BINDINGS)].flatMap((m) =>
    m
      .slice(1)
      .flatMap((group) => group?.split(",") ?? [])
      .map((spec) =>
        spec
          .replace(/\btype /, "")
          .split(" as ")
          .pop()!
          .trim(),
      ),
  );

/** The names the emitters write, from one harvest project per slot: `values`
 *  are bound in the modules the slots' code lands in, `types` are bound or
 *  declared anywhere.  A type name found only in projects of one host model is
 *  built from the model's own names (`HRepository`) and is not an emitter's. */
export function harvestNames(projects: ReadonlyMap<string, ReadonlyMap<string, string>>): {
  readonly values: string[];
  readonly types: string[];
} {
  const values = new Set<string>();
  const types = new Map<string, Set<string>>();
  for (const [slot, files] of projects) {
    for (const [f, text] of files) {
      if (!f.endsWith(".ts")) continue;
      const bound = bindingsOf(text);
      const lands = /(routes|workflows|dispatch)\.ts$/.test(f) || text.includes(NEUTRAL_NAME);
      if (lands && !isTypeSlot(slot)) for (const n of bound) values.add(n);
      const own = [EXPORTS, DECLARATIONS].flatMap((re) => [...text.matchAll(re)]).map((m) => m[1]!);
      for (const n of [...bound, ...own])
        types.set(n, (types.get(n) ?? new Set()).add(NAME_SLOTS[slot]!.shared));
    }
  }
  const kit = kitExports();
  // An author cannot use a name the grammar keeps for itself.
  const usable = (n: string): boolean => isSoftKeyword(n) || !isGrammarKeyword(n);
  const lower = [...values, ...kit].filter(
    (n) => /^[a-z]\w*$/.test(n) && usable(n) && !SLOT_NAMES.has(n),
  );
  const upper = [...[...types].filter(([, hosts]) => hosts.size > 1).map(([n]) => n), ...kit];
  return {
    values: [...new Set(lower)].sort(),
    types: [...new Set(upper.filter((n) => /^[A-Z]\w*$/.test(n) && n !== NEUTRAL_TYPE))].sort(),
  };
}
