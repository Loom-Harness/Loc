// What the hand-written files of a node project may not do: the import table of
// the generated modules (`restricted-imports.ts`), the aggregate's own class, a
// cast to a row mark, and hono, the only way to answer past the kit.
// `ddd generate system` runs it over the `extern` implementations and whatever
// hand-written file they import, and refuses before it writes anything.
//
// `tsc` holds the types; it cannot forbid an import, and it advises the cast that
// gets past a mark.  This stops mistakes, not a determined author: `as any` and a
// cast through the author's own alias pass.
//
// The table goes by the kind of module a path names, which the generator chooses
// for its own files.  A hand-written file is of no kind, whatever it is called: a
// `x.store.ts` of the user's is no store.

import { diagMessage } from "../../diagnostics/messages.js";
import { blankTsLiterals } from "../../util/ts-scan.js";
import { authModule, isGatesFile, isStoreFile, NODE_MODULES, obsModule } from "./layout.js";
import {
  RESTRICTED_IMPORTS,
  type Reach,
  type RestrictedImport,
  reachesOf,
  takenBy,
} from "./restricted-imports.js";

export interface HandWrittenProject {
  /** What this run generates, by path from the project's folder. */
  readonly generated: ReadonlyMap<string, string>;
  /** The `extern` implementations the model calls for, by the same paths. */
  readonly roots: readonly string[];
  /** A hand-written file's text; undefined when there is none at the path. */
  read(path: string): string | undefined;
}

export interface HandWrittenRefusal {
  readonly path: string;
  readonly line: number;
  readonly code: string;
  readonly message: string;
}

/** What to write instead, as the slug of the message that says so. */
type Instead = "work" | "database" | "caller" | "act" | "answer" | "settled";

/** Every name the table restricts; `hand-written-check.test.ts` holds it complete. */
export const INSTEAD: Readonly<Record<string, Instead>> = {
  own: "work",
  storeWork: "work",
  keep: "work",
  kept: "work",
  onUndone: "work",
  endsWithBody: "work",
  keptBelow: "work",
  keepLoaded: "work",
  keepSaved: "work",
  asRead: "work",
  updateRoot: "work",
  setOf: "work",
  removeAsRead: "work",
  sendsByLists: "work",
  noteRead: "work",
  readOf: "work",
  wasJudgedByLists: "work",
  withWork: "work",
  testing: "work",
  actingAs: "work",
  actingAsMember: "work",
  seated: "work",
  holdWork: "caller",
  sqlOf: "database",
  // The tables, whatever they are called.
  "*": "database",
  principalScope: "caller",
  reactionScope: "caller",
  anonymousScope: "caller",
  tenantScope: "caller",
  systemScope: "caller",
  systemFor: "caller",
  systemPrincipalFor: "caller",
  principalOf: "caller",
  reacting: "caller",
  inTenant: "caller",
  asPrincipal: "caller",
  requestCaller: "caller",
  reactionTo: "caller",
  callerOf: "caller",
  bindCallerLookups: "caller",
  requestContext: "caller",
  requestContextStore: "caller",
  raisedIn: "caller",
  gatedAsync: "act",
  judgedByLists: "act",
  pass: "act",
  change: "act",
  instanceOf: "act",
  acted: "act",
  asLoaded: "act",
  loadedTenant: "act",
  storedTenant: "act",
  LostRow: "act",
  admitted: "act",
  readingAside: "act",
  saved: "act",
  stored: "act",
  removed: "act",
  mayWrite: "act",
  refusedTo: "act",
  payloadFor: "act",
  viewerOf: "answer",
  wire: "answer",
  snapshot: "answer",
  release: "answer",
  answerRedirect: "answer",
  answerAuthError: "answer",
  answerProbeRefusal: "answer",
  answerText: "answer",
  answerReplay: "answer",
  storedAnswer: "answer",
  afterwards: "settled",
  onceSettled: "settled",
};

/** The modules that say who a request runs for.  Generated modules of any kind read them,
 *  so the table has no rule for them; a hand-written file is handed its caller. */
const WHO_RUNS: readonly RestrictedImport[] = [
  ...["middleware", "callers", "verifier"].map(authModule),
  obsModule("als"),
].map((module) => ({
  from: (target) => `~/${target}` === module,
  names: "*",
  only: [],
  typesFree: true,
  why: "a hand-written file is handed its caller",
}));
/** What such a module has for everybody. */
const FOR_EVERYBODY: ReadonlySet<string> = new Set(["requestLog"]);

/** Hono, imported as a value: a type answers nothing. */
const HONO =
  /^\s*(?:import|export)\s+(?!type\b)[^;"'`]*?\s*from\s*["']((?:hono|@hono)(?:\/[^"']*)?)["']|\b(?:import|require)\s*\(\s*["'`]((?:hono|@hono)(?:\/[^"'`]*)?)["'`]/gm;

interface Taken {
  readonly name: string;
  readonly from: string;
  readonly calls: string;
}
/** The message per slug, each key spelled out: the catalog census reads them here. */
const SAY: Readonly<Record<Instead, (p: Taken) => string>> = {
  work: (p) =>
    diagMessage("loom.handwritten-import-refused#work", {
      name: p.name,
      from: p.from,
      calls: p.calls,
    }),
  database: (p) =>
    diagMessage("loom.handwritten-import-refused#database", { name: p.name, from: p.from }),
  caller: (p) =>
    diagMessage("loom.handwritten-import-refused#caller", { name: p.name, from: p.from }),
  act: (p) =>
    diagMessage("loom.handwritten-import-refused#act", {
      name: p.name,
      from: p.from,
      calls: p.calls,
    }),
  answer: (p) =>
    diagMessage("loom.handwritten-import-refused#answer", { name: p.name, from: p.from }),
  settled: (p) =>
    diagMessage("loom.handwritten-import-refused#settled", { name: p.name, from: p.from }),
};

const MARKS = ["Changed", "New", "Removed", "Loaded"] as const;
const GATES = ".gates.ts";

/** One aggregate, as its generated gates module declares it. */
interface Gated {
  readonly name: string;
  /** `shipOrder(ctx.work, order, …)`, one per function that acts on a row. */
  readonly calls: readonly string[];
}

function gatedOf(text: string): Gated | undefined {
  const name = /^export type ReadOnly(\w+) = ReadOnlyRow</m.exec(text)?.[1];
  if (name === undefined) return undefined;
  const calls = [...text.matchAll(/^export (?:async )?function (\w+)/gm)]
    .map(([, fn]) => fn!)
    // `mayShipOrder(work)` judges and changes nothing.
    .filter((fn) => !/^may[A-Z]/.test(fn))
    .map((fn) =>
      fn === `new${name}`
        ? `${fn}(ctx.work, …)`
        : `${fn}(ctx.work, ${name[0]!.toLowerCase()}${name.slice(1)}, …)`,
    );
  return { name, calls };
}

const folder = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);
const ticked = (calls: readonly string[]): string => calls.map((c) => `\`${c}\``).join(", ");

/** Every refusal of the project's hand-written files, in path and line order. */
export function judgeHandWritten(project: HandWrittenProject): HandWrittenRefusal[] {
  /** By the gates module's path without its suffix: `sales/order`. */
  const gated = new Map<string, Gated>();
  for (const [path, text] of project.generated) {
    const facts = isGatesFile(path) ? gatedOf(text) : undefined;
    if (facts) gated.set(path.slice(0, -GATES.length), facts);
  }
  const found: HandWrittenRefusal[] = [];
  const seen = new Set<string>();
  const queue = [...project.roots];
  for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
    if (seen.has(path)) continue;
    seen.add(path);
    const text = project.read(path);
    if (text === undefined) continue;
    found.push(...judge(path, text, gated, project.generated));
    queue.push(...handWrittenImports(path, text, project));
  }
  return found.sort((a, b) => (a.path === b.path ? a.line - b.line : a.path < b.path ? -1 : 1));
}

/** The hand-written files `path` imports: the ones this run does not generate. */
function handWrittenImports(path: string, text: string, project: HandWrittenProject): string[] {
  // An import for its effects names nothing, and still runs the file.
  const bare = text.replace(/^(\s*)import\s*(["'])/gm, "$1import {} from $2");
  const files: string[] = [];
  for (const { target } of reachesOf(path, bare)) {
    const at = [".ts", ".tsx", ".mts", ".js", ".mjs", "/index.ts", "/index.js"].map(
      (end) => target + end,
    );
    if (at.some((p) => project.generated.has(p))) continue;
    const file = at.find((p) => project.read(p) !== undefined);
    if (file !== undefined) files.push(file);
  }
  return files;
}

function judge(
  path: string,
  text: string,
  gated: ReadonlyMap<string, Gated>,
  generated: ReadonlyMap<string, string>,
): HandWrittenRefusal[] {
  const found: HandWrittenRefusal[] = [];
  const code = blankTsLiterals(text);
  const lines = code.split("\n");
  const lineAt = (source: string, at: number): number => source.slice(0, at).split("\n").length;
  // A statement in a comment is no import: its line is blank in `code`.
  const reaches = [...reachesOf(path, text)].filter((r) =>
    /\b(?:import|export|require)\b/.test(lines[lineAt(text, r.at) - 1]!),
  );
  const inContext = [...gated].filter(([stem]) => folder(stem) === folder(path));
  // A few of them, for the shape: a context may have dozens.
  const calls = ticked(inContext.flatMap(([, g]) => g.calls).slice(0, 3));

  for (const reach of reaches) {
    const line = lineAt(text, reach.at);
    const said = new Set<Instead>();
    for (const rule of RESTRICTED_IMPORTS) {
      const taken = takenBy(rule, reach)[0];
      if (taken === undefined) continue;
      const first = rule.names === "*" ? "*" : rule.names[0]!;
      const instead = INSTEAD[rule.names === "*" || taken.name === "*" ? first : taken.name]!;
      if (said.has(instead)) continue;
      said.add(instead);
      found.push({
        path,
        line,
        code: "loom.handwritten-import-refused",
        message: SAY[instead]({ name: taken.name, from: reach.from, calls }),
      });
    }
    const who = WHO_RUNS.flatMap((rule) => takenBy(rule, reach)).find(
      (n) => !FOR_EVERYBODY.has(n.name),
    );
    if (who && !said.has("caller"))
      found.push({
        path,
        line,
        code: "loom.handwritten-import-refused",
        message: SAY.caller({ name: who.name, from: reach.from, calls }),
      });
    const own = classTaken(path, reach, gated);
    if (own)
      found.push({
        path,
        line,
        code: "loom.handwritten-import-refused",
        message: diagMessage("loom.handwritten-import-refused#class", {
          name: own.name,
          from: reach.from,
          calls: ticked(own.calls),
        }),
      });
  }

  for (const reach of reaches) {
    // A store of its own would be opened past the handler's, and answers rows a body
    // may not hold.
    const module = `${reach.target}.ts`;
    if (!isStoreFile(module) || !generated.has(module)) continue;
    const name = reach.names?.[0]?.name ?? "*";
    found.push({
      path,
      line: lineAt(text, reach.at),
      code: "loom.handwritten-import-refused",
      message: diagMessage("loom.handwritten-import-refused#store", {
        name,
        from: reach.from,
        calls: name.endsWith("Repository") ? `\`Handed${name}\`` : "",
      }),
    });
  }

  // The import statements name the marks too: `import { A as B }` is no cast.
  let body = text;
  for (const r of reaches)
    if (r.verb !== undefined)
      body =
        body.slice(0, r.at) +
        body.slice(r.at, r.at + r.length).replace(/[^\n]/g, " ") +
        body.slice(r.at + r.length);
  body = blankTsLiterals(body);
  for (const { local, aggregate } of marksOf(reaches, gated)) {
    const cast = new RegExp(
      `\\bas\\s+(?:readonly\\s+)?(?:\\w+<)*${local}\\b|(?<![\\w)\\]>])<${local}(?:<[^>]*>)?(?:\\[\\])?>\\s*[\\w(]`,
      "g",
    );
    for (const m of body.matchAll(cast))
      found.push({
        path,
        line: lineAt(body, m.index),
        code: "loom.handwritten-cast-refused",
        message: diagMessage("loom.handwritten-cast-refused", {
          type: local.replace("\\.", "."),
          calls: aggregate ? ticked(aggregate.calls) : calls,
        }),
      });
  }

  // A package is no module of the project, so no `Reach`.
  for (const m of text.matchAll(HONO)) {
    const at = m.index + m[0].length - m[0].trimStart().length;
    const line = lineAt(text, at);
    if (!/\b(?:import|export|require)\b/.test(lines[line - 1]!)) continue;
    found.push({
      path,
      line,
      code: "loom.handwritten-import-refused",
      message: diagMessage("loom.handwritten-import-refused#response", { from: m[1] ?? m[2] }),
    });
  }
  return found;
}

/** The aggregate whose class `reach` takes, as a value or a type.  An `extern`
 *  operation's file extends its own aggregate's base, and may take that one alone. */
function classTaken(
  path: string,
  reach: Reach,
  gated: ReadonlyMap<string, Gated>,
): Gated | undefined {
  const stem = reach.target.replace(/\.(?:base|extern)$/, "");
  const own = gated.get(stem);
  if (own === undefined || path === `${stem}.extern.ts`) return undefined;
  const names = [own.name, `${own.name}Base`, "default"];
  return reach.names === undefined || reach.names.some((n) => names.includes(n.name))
    ? own
    : undefined;
}

/** The row marks a file imports, under the names it gives them (as regex source): the
 *  origin decides, so a `NewCustomer` of the author's own is not one. */
function marksOf(
  reaches: readonly Reach[],
  gated: ReadonlyMap<string, Gated>,
): { readonly local: string; readonly aggregate?: Gated }[] {
  return reaches.flatMap((r) => {
    const inKit = `~/${r.target}` === NODE_MODULES.row;
    const own = r.target.endsWith(".gates")
      ? gated.get(r.target.slice(0, -".gates".length))
      : undefined;
    if (!inKit && own === undefined) return [];
    const marks: readonly string[] = MARKS.map((m) => (own ? m + own.name : m));
    const space = /\*\s+as\s+(\w+)/.exec(r.clause)?.[1];
    const locals =
      r.names?.filter((n) => marks.includes(n.name)).map((n) => n.local) ??
      (space ? marks.map((m) => `${space}\\.${m}`) : []);
    return locals.map((local) => ({ local, ...(own ? { aggregate: own } : {}) }));
  });
}
