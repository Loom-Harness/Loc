// The names sweep: every local, parameter and helper the node emitters write,
// used as the author's own name in each place an author can bind one.
//
// The names are read off generated output and off the runtime kit's exports, not
// listed, so a new local, type or kit export joins the sweep by itself.  Many
// names share one model — each has its own declaration around it — and a model
// that fails is split to say which name it was.
//
// `LOWERED` is the same for declarations: the emitters bind an aggregate, a part,
// a workflow or a projection by its name in lower case (`schema.orders`), so each
// is named after the words JavaScript reserves and after what its modules bind.
//
// `LANDINGS` is the third part, for type names: a model per feature that puts
// an author's type in modules of its own, tried under every type name those
// modules hold, the ones built from the model's names (`HDoc`) included.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isGrammarKeyword, isSoftKeyword } from "../../src/language/soft-keywords.js";
import { reservedWords } from "../../src/util/target-identifiers.js";
import { blankTsLiterals } from "../../src/util/ts-scan.js";
import { type Point, system } from "./axes.js";

interface Slot {
  /** What `one` numbers: the helpers the emitters name after it (`loadW0`) are
   *  tried in the unit they belong to. */
  readonly unit?: string;
  /** Declarations every name of the slot shares. */
  readonly shared: string;
  /** How the host is stored, where that decides the modules the name lands in. */
  readonly stored?: Pick<Partial<Point>, "platform" | "resource">;
  /** One name's own declaration; `i` keeps two of them apart. */
  readonly one: (name: string, i: number) => { readonly body: string; readonly route?: string };
}

const HOST =
  "event E { h: H id } aggregate H is optimisticallyConcurrent has crud { name: string operation go() { emit E { h: id } } operation rename(v: string) { name := v } } command Ren { h: H id v: string } commandHandler RenH(c: Ren) { let o = H.get(c.h) o.rename(c.v) } criterion By(v: string) of H = name == v";

const criterionParam = (stored?: Slot["stored"]): Slot => ({
  unit: "Cr",
  shared: HOST,
  ...(stored ? { stored } : {}),
  one: (n, i) => ({
    body: `criterion Cr${i}(${n}: string) of H = this.name == ${n} and this.name != "" query Ask${i} { v: string } queryHandler V${i}(q8: Ask${i}): int { return H.all(Cr${i}(q8.v)).count }`,
    route: `route GET "/v${i}/{v}" send C.Ask${i}`,
  }),
});
const DOCUMENT = "shape: { H: document }";

export const NAME_SLOTS: Readonly<Record<string, Slot>> = {
  workflowLet: {
    unit: "W",
    shared: HOST,
    one: (n, i) => ({
      body: `workflow W${i} { create(q9: H id) { let ${n} = H.get(q9) send Ren { h: ${n}.id, v: ${n}.name } } }`,
    }),
  },
  workflowParam: {
    unit: "W",
    shared: HOST,
    one: (n, i) => ({
      body: `workflow W${i} { create(q8: H id, ${n}: string) { let q9 = H.get(q8) send Ren { h: q9.id, v: ${n} } } }`,
    }),
  },
  reactorLet: {
    unit: "W",
    shared: HOST,
    one: (n, i) => ({
      body: `workflow W${i} { k: H id create(q8: E) by q8.h { let ${n} = H.get(q8.h) send Ren { h: ${n}.id, v: ${n}.name } } }`,
    }),
  },
  commandHandlerLet: {
    unit: "DoH",
    shared: HOST,
    one: (n, i) => ({
      body: `command Do${i} { h: H id } commandHandler DoH${i}(q8: Do${i}) { let ${n} = H.get(q8.h) ${n}.rename("x") }`,
      route: `route POST "/do${i}" send C.Do${i}`,
    }),
  },
  handlerParam: {
    unit: "G",
    shared: HOST,
    one: (n, i) => ({
      body: `command Go${i} { h: H id v: string } commandHandler G${i}(${n}: Go${i}) { let q9 = H.get(${n}.h) q9.rename(${n}.v) }`,
      route: `route POST "/g${i}/{h}" send C.Go${i}`,
    }),
  },
  queryHandlerLet: {
    unit: "R",
    shared: HOST,
    one: (n, i) => ({
      body: `query Row${i} { h: H id } queryHandler R${i}(q8: Row${i}): string { let ${n} = H.get(q8.h) return ${n}.name }`,
      route: `route GET "/r${i}/{h}" send C.Row${i}`,
    }),
  },
  listLet: {
    unit: "L",
    shared: HOST,
    one: (n, i) => ({
      body: `query List${i} { v: string } queryHandler L${i}(q8: List${i}): int { let ${n} = H.all(By(q8.v)) return ${n}.count }`,
      route: `route GET "/l${i}" send C.List${i}`,
    }),
  },
  pagedHandlerParam: {
    unit: "L",
    shared: HOST,
    one: (n, i) => ({
      body: `query List${i} { v: string } queryHandler L${i}(${n}: List${i}): H paged { let q9 = H.all(By(${n}.v)) return q9 }`,
      route: `route GET "/l${i}" send C.List${i}`,
    }),
  },
  criterionParam: criterionParam(),
  criterionParamDocument: criterionParam({ resource: DOCUMENT }),
  criterionParamMikro: criterionParam({ platform: "node { persistence: mikroorm }" }),
  criterionParamMikroDocument: criterionParam({
    platform: "node { persistence: mikroorm }",
    resource: DOCUMENT,
  }),
  joinAlias: {
    shared: "aggregate H has crud { name: string } aggregate J has crud { one: H id two: H id }",
    one: (n, i) => ({
      body: `projection P${i} { one: string two: string from J as q8 join H as q9 on q8.one join H as ${n} on q8.two select one = q9.name, two = ${n}.name }`,
    }),
  },
  operationParam: {
    unit: "K",
    shared: "",
    one: (n, i) => ({
      body: `aggregate K${i} is optimisticallyConcurrent { name: string operation set(${n}: string) { name := ${n} } }`,
    }),
  },
  operationLet: {
    unit: "K",
    shared: "",
    one: (n, i) => ({
      body: `aggregate K${i} is optimisticallyConcurrent { name: string operation set(q8: string) { let ${n} = q8 name := ${n} } }`,
    }),
  },
  field: {
    unit: "K",
    shared: "",
    one: (n, i) => ({
      body: `aggregate K${i} is optimisticallyConcurrent has crud { ${n}: string }`,
    }),
  },
  partField: {
    unit: "K",
    shared: "",
    one: (n, i) => ({
      body: `aggregate K${i} is optimisticallyConcurrent has crud { name: string contains lines: Line${i}[] entity Line${i} { ${n}: string } }`,
    }),
  },
  operationName: {
    unit: "K",
    shared: "",
    one: (n, i) => ({
      body: `aggregate K${i} is optimisticallyConcurrent { name: string operation ${n}(q8: string) { name := q8 } }`,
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
      body: `payload ${n} { x: int } query Ask${i} { } queryHandler Q${i}(q: Ask${i}): ${n} { return ${n} { x: 1 } }`,
      route: `route GET "/q${i}" send C.Ask${i}`,
    }),
  },
};

/** The slots that declare a member of an entity class. */
export const isMemberSlot = (slot: string): boolean =>
  slot === "field" || slot === "partField" || slot === "operationName";

/** The slots that take a type's name; the rest take a value's. */
export const isTypeSlot = (slot: string): boolean => slot.endsWith("Type");

/** An author cannot use a name the grammar keeps for itself. */
const usable = (n: string): boolean => isSoftKeyword(n) || !isGrammarKeyword(n);

const lowered = (n: string): string => n[0]!.toLowerCase() + n.slice(1);

/** One name's declaration where the emitters bind it in lower case. */
interface Lowered {
  /** What every name of the model shares. */
  readonly shared?: Partial<Point>;
  readonly one: (
    name: string,
    i: number,
  ) => {
    readonly body: string;
    readonly route?: string;
    readonly shape?: "document" | "embedded";
    readonly adapter?: string;
    readonly plural?: readonly [term: string, plural: string];
  };
}

const TABLED = (n: string): string =>
  `aggregate ${n} is optimisticallyConcurrent has crud { name: string contains lines: L${n}[] entity L${n} { t: string } operation go() { name := "x" } }`;

export const LOWERED: Readonly<Record<string, Lowered>> = {
  aggregate: {
    one: (n, i) => ({
      body: `event E${i} { k: ${n} id } aggregate ${n} is optimisticallyConcurrent has crud { name: string subs: O${i} id[] operation go() { emit E${i} { k: id } } } aggregate O${i} is optimisticallyConcurrent has crud { k: ${n} id } criterion By${i}(v: string) of ${n} = name == v domainService S${i} { operation run(v: string): int { let r = ${n}.all(By${i}(v)) return r.count } } query Ask${i} { v: string } queryHandler Q${i}(q: Ask${i}): int { return S${i}.run(q.v) } command Go${i} { k: ${n} id } commandHandler G${i}(c: Go${i}) { let o = ${n}.get(c.k) o.go() } workflow W${i} { h: ${n} id create(e: E${i}) by e.k { } }`,
      route: `route GET "/q${i}" send C.Ask${i} route POST "/g${i}/{k}" send C.Go${i}`,
    }),
  },
  document: { one: (n) => ({ body: TABLED(n), shape: "document" }) },
  embedded: { one: (n) => ({ body: TABLED(n), shape: "embedded" }) },
  mikroorm: {
    shared: { platform: "node { persistence: mikroorm }" },
    one: (n) => ({ body: TABLED(n) }),
  },
  eventLog: {
    shared: { eventLog: true },
    one: (n, i) => ({
      body: `event E${i} { h: ${n} id f: string } aggregate ${n} persistedAs: eventLog { f: string create open(v: string) { emit E${i} { h: id, f: v } } apply(e: E${i}) { f := e.f } }`,
    }),
  },
  part: {
    one: (n, i) => ({
      body: `aggregate H${i} is optimisticallyConcurrent has crud { name: string contains lines: ${n}[] entity ${n} { t: string } operation add(t: string) { lines += ${n} { t: t } } }`,
    }),
  },
  base: {
    one: (n, i) => ({
      body: `abstract aggregate ${n} { name: string } aggregate A${i} extends ${n} is optimisticallyConcurrent has crud { x: int } aggregate B${i} extends ${n} is optimisticallyConcurrent has crud { y: int }`,
    }),
  },
  workflow: {
    shared: { body: HOST },
    one: (n) => ({ body: `workflow ${n} { h: H id n: int create(e: E) by e.h { n := 1 } }` }),
  },
  foldedProjection: {
    shared: { body: HOST },
    one: (n) => ({
      body: `projection ${n} key: h { h: H id c: int = 0 on(e: E) { c := c + 1 } }`,
    }),
  },
  queryProjection: {
    shared: { body: HOST },
    one: (n) => ({ body: `projection ${n} { f: string from H as x select f = x.name }` }),
  },
  groupedProjection: {
    shared: { body: HOST },
    one: (n) => ({
      body: `projection ${n} { f: string c: int from H as x group by x.name select f = x.name, c = count() }`,
    }),
  },
  // A repository's variable is the plural its aggregate declares.
  plural: {
    one: (n, i) => ({
      body: `aggregate T${i} is optimisticallyConcurrent has crud { name: string operation go() { name := "x" } } criterion By${i}(v: string) of T${i} = name == v domainService S${i} { operation run(v: string): int { let r = T${i}.all(By${i}(v)) return r.count } } query Ask${i} { v: string } queryHandler Q${i}(q: Ask${i}): int { return S${i}.run(q.v) } query Page${i} { v: string } queryHandler P${i}(q: Page${i}): T${i} paged { let r = T${i}.all(By${i}(q.v)) return r } command Go${i} { k: T${i} id } commandHandler G${i}(c: Go${i}) { let o = T${i}.get(c.k) o.go() }`,
      route: `route GET "/q${i}" send C.Ask${i} route GET "/p${i}" send C.Page${i} route POST "/g${i}/{k}" send C.Go${i}`,
      plural: [`T${i}`, n],
    }),
  },
  adapter: {
    one: (n, i) => {
      const op = usable(lowered(n)) ? lowered(n) : "op";
      return {
        body: `port P${i} { read ${op}(${op}: string): int } query Ask${i} { } queryHandler Q${i}(q: Ask${i}): int { let r = P${i}.${op}("x") return r }`,
        route: `route GET "/q${i}" send C.Ask${i}`,
        adapter: `${n} for C.P${i}`,
      };
    },
  },
};

export function loweredModel(slot: string, names: readonly string[]): string {
  const { shared = {}, one } = LOWERED[slot]!;
  const parts = names.map((n, i) => ({ n, ...one(n, i) }));
  const shapes = parts.flatMap((p) => (p.shape ? [`${p.n}: ${p.shape}`] : []));
  const adapters = parts.flatMap((p) => p.adapter ?? []);
  const plurals = parts.flatMap((p) => (p.plural ? [p.plural] : []));
  return system({
    ...shared,
    body: [shared.body ?? "", ...parts.map((p) => p.body)].join("\n    "),
    routes: parts.flatMap((p) => p.route ?? []).join("\n"),
    user: true,
    ...(shapes.length ? { resource: `shape: { ${shapes.join(", ")} }` } : {}),
    ...(adapters.length ? { adapters } : {}),
    ...(plurals.length ? { plurals: Object.fromEntries(plurals) } : {}),
  });
}

/** The names a slot of `LOWERED` is tried under, read off its harvest `files`.
 *  A module that names the lower-cased declaration by itself (`const orders`, not
 *  `schema.orders`) gives every reserved word and everything else it binds.  One
 *  that builds a name on it (`ordersRoutes`) gives what the declaration would have
 *  to be called to build a name the module already binds. */
export function loweredNames(files: ReadonlyMap<string, string>): string[] {
  const neutral = NEUTRAL_TYPE.toLowerCase();
  const alone = new RegExp(`(?<![\\w.$])${neutral}(?!\\w)`);
  const built = new RegExp(`(?<![\\w.$])${neutral}([A-Z]\\w*)`, "g");
  const out = new Set<string>();
  for (const [f, text] of files) {
    if (!f.endsWith(".ts")) continue;
    const code = blankTsLiterals(text).replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
    const members = [...text.matchAll(MEMBERS)].map((m) => (m[1] ?? m[2])!);
    const bound = [...bindingsOf(text), ...members].filter(
      (n) => /^[a-z]\w*$/.test(n) && !n.toLowerCase().includes(neutral) && !/\d$/.test(n),
    );
    if (alone.test(code)) for (const n of [...reservedWords("ts"), ...bound]) out.add(n);
    for (const suffix of new Set([...code.matchAll(built)].map((m) => m[1]!)))
      for (const n of bound) if (n.endsWith(suffix)) out.add(n.slice(0, -suffix.length));
  }
  return [...out]
    .filter((n) => n.length > 0)
    .map((n) => n[0]!.toUpperCase() + n.slice(1))
    .filter(usable)
    .sort();
}

/** Whether the grammar takes `name` in `slot`: a join's alias is a plain
 *  identifier, where no keyword of any rule parses. */
export const slotTakes = (slot: string, name: string): boolean =>
  slot !== "joinAlias" || !isGrammarKeyword(name);

export function nameModel(slot: string, names: readonly string[]): string {
  const { shared, stored, one } = NAME_SLOTS[slot]!;
  const parts = names.map((n, i) => one(n, i));
  return system({
    ...stored,
    body: [shared, ...parts.map((p) => p.body)].join("\n    "),
    routes: parts.flatMap((p) => p.route ?? []).join("\n"),
    user: true,
  });
}

/** The name the harvest models bind: any that no emitter writes. */
export const NEUTRAL_NAME = "zz9";
export const NEUTRAL_TYPE = "Zz9";

const ENUM = (n: string): string => `enum ${n} { Red, Blue }`;
const PARTED = (n: string): string =>
  `${ENUM(n)} aggregate H has crud { f: ${n} contains lines: Line[] entity Line { g: ${n} } operation set(v: ${n}) { f := v } }`;
const MOVED = (n: string): string =>
  `${ENUM(n)} event E { h: H id f: ${n} } aggregate H has crud { f: ${n} operation go() { emit E { h: id, f: f } } }`;

/** Each feature whose modules an author's type reaches: the model that puts a
 *  type of the given name there. */
export const LANDINGS: Readonly<Record<string, (name: string) => Point>> = {
  table: (n) => ({ body: PARTED(n) }),
  document: (n) => ({ body: PARTED(n), resource: "shape: { H: document }" }),
  embedded: (n) => ({ body: PARTED(n), resource: "shape: { H: embedded }" }),
  mikroorm: (n) => ({ body: PARTED(n), platform: "node { persistence: mikroorm }" }),
  eventLog: (n) => ({
    body: `${ENUM(n)} event E { h: H id f: ${n} } aggregate H persistedAs: eventLog { f: ${n} create open(v: ${n}) { emit E { h: id, f: v } } apply(e: E) { f := e.f } }`,
    eventLog: true,
  }),
  workflow: (n) => ({
    body: `${MOVED(n)} workflow W { h: H id f: ${n} create(e: E) by e.h { f := e.f } } command Make { v: ${n} } commandHandler MakeH(cmd: Make) { let o = H.create(f: cmd.v) } workflow Run { create(v: ${n}) { send Make { v: v } } }`,
  }),
  folded: (n) => ({
    body: `${ENUM(n)} event E { h: H id } aggregate H has crud { name: string operation go() { emit E { h: id } } } projection Pj key: h { h: H id f: ${n} = Red on(e: E) { f := Blue } }`,
  }),
  queried: (n) => ({
    body: `${ENUM(n)} aggregate H has crud { f: ${n} } projection Pq { f: ${n} c: int from H as x group by x.f select f = x.f, c = count() }`,
  }),
  command: (n) => ({
    body: `${ENUM(n)} error Bad { why: string } aggregate H has crud { f: ${n} operation set(v: ${n}) { f := v } operation swap(v: ${n}): H or Bad { f := v return this } } command Do { h: H id v: ${n} } commandHandler DoH(cmd: Do) { let o = H.get(cmd.h) o.set(cmd.v) }`,
    routes: 'route POST "/do" send C.Do',
  }),
  valueObject: (n) => ({
    body: `valueObject ${n} { x: int } aggregate H has crud { f: ${n} all: ${n}[] contains lines: Line[] entity Line { g: ${n} } }`,
  }),
  aggregate: (n) => ({
    body: `event E { k: ${n} id } aggregate ${n} has crud { name: string contains lines: Line[] entity Line { t: string } operation go() { emit E { k: id } } } aggregate O has crud { k: ${n} id }`,
  }),
  event: (n) => ({
    body: `event ${n} { h: H id } aggregate H has crud { name: string operation go() { emit ${n} { h: id } } } workflow W { h: H id create(e: ${n}) by e.h { } }`,
  }),
  commandRecord: (n) => ({
    body: `aggregate H has crud { f: int operation set(v: int) { f := v } } command ${n} { h: H id v: int } commandHandler DoH(cmd: ${n}) { let o = H.get(cmd.h) o.set(cmd.v) }`,
    routes: `route POST "/do" send C.${n}`,
  }),
  record: (n) => ({
    body: `response ${n} { x: int } aggregate H has crud { name: string } query Q { h: H id }  queryHandler Q(q: Q): ${n} { let o = H.get(q.h) return ${n} { x: 1 } }`,
    routes: 'route GET "/q/{h}" send C.Q',
  }),
};

export const landingModel = (landing: string, name: string): string =>
  system({ ...LANDINGS[landing]!(name), user: true });

/** The type names of the modules that mention the neutral type: what each
 *  imports or declares, and the JavaScript class `Error` where it uses that,
 *  less the names `source` declares. */
export function landedNames(source: string, files: ReadonlyMap<string, string>): string[] {
  const own = new Set(
    [
      ...source.matchAll(
        /\b(?:enum|valueObject|aggregate|entity|event|error|response|command|commandHandler|queryHandler|workflow|projection)\s+(\w+)/g,
      ),
    ].map((m) => m[1]!),
  );
  const out = new Set<string>();
  for (const [f, text] of files) {
    if (!f.endsWith(".ts") || !new RegExp(`\\b${NEUTRAL_TYPE}\\b`).test(text)) continue;
    const declared = [...text.matchAll(DECLARATIONS)].map((m) => m[1]!);
    const globals = blankTsLiterals(text).match(/\bError\b/g) ?? [];
    for (const n of [...bindingsOf(text), ...declared, ...globals])
      if (/^[A-Z]\w*$/.test(n) && !n.includes(NEUTRAL_TYPE) && !own.has(n)) out.add(n);
  }
  return [...out].sort();
}

/** The names the slots themselves bind beside the one under test. */
const SLOT_NAMES = new Set(["q8", "q9", NEUTRAL_NAME]);

const BINDINGS =
  /\b(?:const|let|function|class)\s+([A-Za-z_]\w*)|\((\w+)(?:,\s*(\w+))?\)\s*=>|\bcatch \((\w+)\)|^import (?:type )?\{([^}]*)\}|^import (\w+)|^import \* as (\w+)/gm;

/** The members an entity class keeps for itself, under their own name or
 *  behind an underscore: an author's field, operation or part field of the
 *  same word lands beside them. */
const CLASS_MEMBERS = /\bthis\._?([a-z]\w*)|^ {2}(?:public |private |protected )?_?([a-z]\w*)\(/gm;
const membersOf = (text: string): string[] =>
  text.includes("static _rehydrate(")
    ? [...text.matchAll(CLASS_MEMBERS)].map((m) => m[1] ?? m[2]!)
    : [];

/** The methods and parameter properties of a class. */
const MEMBERS =
  /^ {2,4}(?:(?:private|protected|public|static|readonly|async) )+(\w+)|^ {2}(\w+)\(.*\{$/gm;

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

/** The parameters of every function and method with typed ones: the text up to
 *  each `name:` of a list, whatever its types hold. */
function parametersOf(text: string): string[] {
  const out: string[] = [];
  for (const head of text.matchAll(PARAMETER_LISTS)) {
    let depth = 0;
    let start = head.index + head[0].length;
    for (let at = start; at < text.length; at++) {
      const c = text[at]!;
      if ("([{<".includes(c)) depth++;
      else if (c === ")" && depth === 0) {
        out.push(text.slice(start, at));
        break;
      } else if (")]}".includes(c) || (c === ">" && text[at - 1] !== "=")) depth--;
      else if (c === "," && depth === 0) {
        out.push(text.slice(start, at));
        start = at + 1;
      }
    }
  }
  return out.flatMap(
    (p) => /^\s*(?:(?:private|public|protected|readonly)\s+)*(\w+)\??\s*:/.exec(p)?.[1] ?? [],
  );
}

const PARAMETER_LISTS =
  /\bfunction\s*\w*\s*(?:<[^(]*>)?\(|^\s+(?:(?:private|public|protected|static|async)\s+)*\w+\((?=\s*(?:(?:private|public|readonly)\s+)*\w+\??\s*:)|\basync\s*\((?=\s*\w+\??\s*:)/gm;

const bindingsOf = (text: string): string[] => [
  ...parametersOf(text),
  ...[...text.matchAll(BINDINGS)].flatMap((m) =>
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
  ),
];

/** The names the emitters write, from one harvest project per slot: `values`
 *  are bound in the modules the slots' code lands in, `types` are bound or
 *  declared anywhere.  A type name found only in projects of one host model is
 *  built from the model's own names (`HRepository`) and is not an emitter's. */
export function harvestNames(projects: ReadonlyMap<string, ReadonlyMap<string, string>>): {
  readonly values: string[];
  /** `values` plus the entity classes' own members, for the slots that
   *  declare a member. */
  readonly members: string[];
  readonly types: string[];
} {
  const values = new Set<string>();
  const members = new Set<string>();
  const types = new Map<string, Set<string>>();
  for (const [slot, files] of projects) {
    for (const [f, text] of files) {
      if (!f.endsWith(".ts")) continue;
      const bound = bindingsOf(text);
      const lands = /(routes|workflows|dispatch)\.ts$/.test(f) || text.includes(NEUTRAL_NAME);
      if (lands && !isTypeSlot(slot)) for (const n of bound) values.add(n);
      for (const n of membersOf(text)) members.add(n);
      const own = [EXPORTS, DECLARATIONS].flatMap((re) => [...text.matchAll(re)]).map((m) => m[1]!);
      for (const n of [...bound, ...own])
        types.set(n, (types.get(n) ?? new Set()).add(NAME_SLOTS[slot]!.shared));
    }
  }
  const kit = kitExports();
  const lower = [...values, ...kit].filter(
    (n) => /^[a-z]\w*$/.test(n) && usable(n) && !SLOT_NAMES.has(n),
  );
  const upper = [...[...types].filter(([, hosts]) => hosts.size > 1).map(([n]) => n), ...kit];
  return {
    values: [...new Set(lower)].sort(),
    members: [...new Set([...lower, ...[...members].filter(usable)])].sort(),
    types: [...new Set(upper.filter((n) => /^[A-Z]\w*$/.test(n) && n !== NEUTRAL_TYPE))].sort(),
  };
}
