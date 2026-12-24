// How generated node code opens a repository.  Every emitter writes it through
// here, so what a repository is opened with changes in one place
// (`test/system/open-repository-census.test.ts`).

import { T } from "./ts-symbols.js";

/** Open `repository` (its class, as the file spells it) over `handle`, raising its
 *  events through `dispatcher`; all three are expressions in the emitted code. */
export function openRepository(repository: string, handle: string, dispatcher: string): string {
  return `new ${repository}(${handle}, ${dispatcher})`;
}

/** Open `repository` on `work`, an expression: the same caller, in the same
 *  transaction. */
export function openOnWork(repository: string, work = "work"): string {
  return `new ${repository}(${work})`;
}

/** The members of a repository that uses a `work`, in place of its handle and its
 *  dispatcher.  `db` and `events` are the types its constructor takes today, and
 *  `handle` the database it lives on, as an expression over `db`.  A `work` is on it
 *  already. */
export function workMember(db: string, events: string, handle = "db"): string[] {
  return [
    `  private readonly work: ReturnType<typeof ${T.ambientWork}>;`,
    `  constructor(db: ${db} | ReturnType<typeof ${T.ambientWork}>, events?: ${events}) {`,
    `    this.work = ${T.ambientWork}(db, events${handle === "db" ? "" : `, (db: ${db}) => ${handle}`});`,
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

/** The user of a repository's caller. */
export const WORK_USER = `${T.userOf}(${OWN_CALLER})`;
