// How generated node code opens a repository.  Every emitter writes it through here, so
// what a repository is opened with changes in one place.

import { spellMarkers } from "../_imports/symbol.js";
import { refType, tsNamed } from "../_imports/ts.js";
import { authModule, NODE_MODULES } from "./layout.js";
import { T, TT } from "./ts-symbols.js";

/** Open `repository` (its class, as the file spells it) in code that is handed no `work`
 *  yet: over the bridge, for whoever the ambient frame names, on `handle` and raising
 *  through `dispatcher`.  All three are expressions in the emitted code.  The module it
 *  lands in stands on `ON_THE_BRIDGE` (`store-imports.ts`). */
export function openRepository(repository: string, handle: string, dispatcher: string): string {
  return openOnWork(repository, `${T.ambientWork}(${handle}, ${dispatcher})`);
}

/** Open `repository` on `work`, an expression: the same caller, in the same
 *  transaction. */
export function openOnWork(repository: string, work = "work"): string {
  return `new ${repository}(${work})`;
}

/** A repository opened by the first-boot seed: `insert`, for the app itself, and nothing
 *  else.  Every other member asks whose rows it is about, which the system cannot say. */
export const openForSeed = (repository: string, work = "work"): string =>
  `${repository}.forSeed(${work})`;

/** The static member behind `openForSeed`.  The cast is the only one: a `StoreCaller` that
 *  admitted the system would admit it to every read. */
export function seedMember(repository: string): string {
  return [
    `  /** For \`host/seed.ts\`: the system inserts, and reads or changes nothing. */`,
    `  static forSeed(work: ${refType(tsNamed(NODE_MODULES.work, "Work"))}<${TT.SystemScope}>): Pick<${repository}, "insert"> {`,
    `    return new ${repository}(work as never);`,
    `  }`,
  ].join("\n");
}

/** The type of the `work` a repository is opened on. */
export const STORE_WORK = `${refType(tsNamed(NODE_MODULES.work, "Work"))}<${refType(tsNamed(authModule("callers"), "StoreCaller"))}>`;

/** The member of a repository that holds its `work`, and the constructor that takes it:
 *  on `database`, in an app with several (`databaseOfContext`). */
export function workMember(database: string | undefined): string[] {
  const own = database === undefined ? "work" : `work.on(${JSON.stringify(database)})`;
  return [
    `  private readonly work: ${STORE_WORK};`,
    `  constructor(work: ${STORE_WORK}) {`,
    `    this.work = ${own};`,
    `  }`,
  ];
}

/** The local a converted read holds its database handle in.  Reserved, as every local
 *  beside the parameters of a `find`: the model may call one `conn` or `handle`. */
export const CONN = "__conn";

/** A rendered repository method whose body reads `CONN`, run on its `work` in one
 *  store call.  The body keeps its text. */
export function onWork(method: string, handle: string): string {
  const [signature, ...rest] = method.split("\n");
  const body = rest.slice(0, -1).map((l) => (l === "" ? l : `  ${l}`));
  return [
    signature,
    `    return this.work.run(async (__handle) => {`,
    `      const ${CONN} = ${T.sqlOf}<${handle}>(__handle);`,
    ...body,
    "    });",
    rest.at(-1),
  ].join("\n");
}

type Lines = readonly (string | false | null | undefined)[];

/** A statement at `pad` that runs `body` (over `tx`) in a transaction of `this.work`;
 *  `head` stands before it (`return `, `const x = `).  `then` runs in the same
 *  transaction, on its `work`.  `body` and `then` bring their own indent. */
export function inWork(
  handle: string,
  pad: string,
  head: string,
  body: Lines,
  then: Lines = [],
): string[] {
  const text = (ls: Lines): string[] => ls.filter((l): l is string => typeof l === "string");
  return [
    `${pad}${head}await this.work.transaction(async (work) => {`,
    `${pad}  ${then.length > 0 ? "await" : "return"} work.run(async (handle) => {`,
    `${pad}    const tx = ${T.sqlOf}<${handle}>(handle);`,
    ...text(body),
    `${pad}  });`,
    ...text(then),
    `${pad}});`,
  ];
}

/** The caller a repository's own reads are scoped for. */
export const OWN_CALLER = "this.work.caller";

/** Raise `pending` on `work`, for the row `row` of `agg`. */
export function raiseLine(
  agg: { readonly name: string },
  rowTenant: string | undefined,
  pending: string,
  id: string,
): string {
  return `await work.raise(${T.raisedBy}(work.caller, ${pending}, ${rowTenant ?? "undefined"}, { aggregate: ${JSON.stringify(agg.name)}, id: ${id} }));`;
}

/** `#query`, for a repository whose reads are single statements: one read on its
 *  `work`.  Empty when the class, `body`, never calls it. */
export function queryMember(handle: string, body?: string): string[] {
  if (body !== undefined && !body.includes("this.#query(")) return [];
  return [
    `  #query<R>(read: (db: ${handle}) => Promise<R>): Promise<R> {`,
    `    return this.work.run(async (handle) => read(${T.sqlOf}<${handle}>(handle)));`,
    `  }`,
    "",
  ];
}

/** `text` with its symbols spelled, `userOf` alone kept as one: the operators of a
 *  predicate are imported off the text, and the module that names its caller imports
 *  that. */
export const spelledForCaller = (text: string): string =>
  text.split(T.userOf).map(spellMarkers).join(T.userOf);

/** The user of a repository's caller. */
export const WORK_USER = `${T.userOf}(${OWN_CALLER})`;
