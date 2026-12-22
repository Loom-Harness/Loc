// The names sweep: every local, parameter and helper the node emitters write,
// used as the author's own name in each place an author can bind one.
//
// The names are read off generated output, not listed, so a new local joins the
// sweep the day an emitter writes it.  Many names share one model — each has
// its own declaration around it — and a model that fails is split to say which
// name it was.

import { system } from "./axes.js";

interface Slot {
  /** Declarations every name of the slot shares. */
  readonly shared: string;
  /** One name's own declaration; `i` keeps two of them apart. */
  readonly one: (name: string, i: number) => { readonly body: string; readonly route?: string };
}

const HOST =
  "event E { h: H id } aggregate H has crud { name: string operation go() { emit E { h: id } } operation rename(v: string) { name := v } } criterion By(v: string) of H = name == v";

export const NAME_SLOTS: Readonly<Record<string, Slot>> = {
  workflowLet: {
    shared: HOST,
    one: (n, i) => ({
      body: `workflow W${i} { create(q9: H id) { let ${n} = H.get(q9) ${n}.rename("x") } }`,
    }),
  },
  workflowParam: {
    shared: HOST,
    one: (n, i) => ({
      body: `workflow W${i} { create(q8: H id, ${n}: string) { let q9 = H.get(q8) q9.rename(${n}) } }`,
    }),
  },
  reactorLet: {
    shared: HOST,
    one: (n, i) => ({
      body: `workflow W${i} { k: H id create(q8: E) by q8.h { let ${n} = H.get(q8.h) ${n}.rename("x") } }`,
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
  operationParam: {
    shared: "",
    one: (n, i) => ({
      body: `aggregate K${i} { name: string operation set(${n}: string) { name := ${n} } }`,
    }),
  },
  operationLet: {
    shared: "",
    one: (n, i) => ({
      body: `aggregate K${i} { name: string operation set(q8: string) { let ${n} = q8 name := ${n} } }`,
    }),
  },
  field: {
    shared: "",
    one: (n, i) => ({ body: `aggregate K${i} has crud { ${n}: string }` }),
  },
};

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

/** The names the slots themselves bind beside the one under test. */
const SLOT_NAMES = new Set(["q8", "q9", NEUTRAL_NAME]);

const BINDINGS =
  /\b(?:const|let|function|class)\s+([A-Za-z_]\w*)|\((\w+)(?:,\s*(\w+))?\)\s*=>|\bcatch \((\w+)\)|^import (?:type )?\{([^}]*)\}|^import (\w+)|^import \* as (\w+)/gm;

/** The lower-case names bound in the modules the slots' code lands in.
 *  Upper-case ones are types, which `reserved-type-names` covers. */
export function harvestNames(projects: readonly ReadonlyMap<string, string>[]): string[] {
  const out = new Set<string>();
  for (const files of projects) {
    for (const [f, text] of files) {
      if (!/(routes|workflows|dispatch)\.ts$/.test(f) && !text.includes(NEUTRAL_NAME)) continue;
      for (const m of text.matchAll(BINDINGS)) {
        for (const group of m.slice(1)) {
          for (const spec of group?.split(",") ?? []) {
            const name = spec
              .replace(/\btype /, "")
              .split(" as ")
              .pop()!
              .trim();
            if (/^[a-z]\w*$/.test(name) && !SLOT_NAMES.has(name)) out.add(name);
          }
        }
      }
    }
  }
  return [...out].sort();
}
