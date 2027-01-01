// Which generated modules may import what: one table, from an import to the
// kinds of module allowed to write it.  `TsOutputMap` refuses any other as it
// writes the file, because `tsc` cannot: nothing in one TypeScript project
// forbids an import.
//
// A rule guards the door its type leans on.  The kit's `wire` mark says "a
// serializer made this for its caller", which holds only while a serializer is
// the only module that can write it.
//
// The claim is "only these modules can make one".  A serializer that exports a
// function calling `wire` is what a serializer is; exporting `wire` itself, under
// any name, is refused.

import { dropTsComments } from "../../util/ts-scan.js";
import {
  authFile,
  authModule,
  isGatesFile,
  isSerializerFile,
  isStoreFile,
  NODE_FILES,
  NODE_MODULES,
  obsFile,
  obsModule,
} from "./layout.js";

/** Modules that are not stores and keep the tables for good. */
const WIRING: ReadonlySet<string> = new Set([
  // They open the connection with the schema.
  NODE_FILES.hostIndex,
  NODE_FILES.seedCli,
  NODE_FILES.mikroConfig,
  // It creates the tables, and compares the database with them.
  NODE_FILES.migrate,
  // First-boot rows, written before anyone can call.
  NODE_FILES.seed,
]);

/** Modules that start work, so they say who it is for. */
const ENTRIES: ReadonlySet<string> = new Set([
  NODE_FILES.callerLookups,
  NODE_FILES.claimDelivery,
  NODE_FILES.everyTenant,
  NODE_FILES.hostApp,
  NODE_FILES.hostBoot,
  NODE_FILES.idempotency,
  NODE_FILES.inboxPurge,
  NODE_FILES.outbox,
  NODE_FILES.purgeAudit,
  NODE_FILES.purgeTenant,
  NODE_FILES.rateLimit,
  NODE_FILES.reactions,
  NODE_FILES.scheduler,
  NODE_FILES.seed,
  NODE_FILES.sendOnce,
  NODE_FILES.sendResultPurge,
  NODE_FILES.uploadCleanup,
  NODE_FILES.testWork,
]);

const base = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

const SHARED_UNITS: ReadonlySet<string> = new Set(["host", "platform", "kernel", "migrations"]);

/** An api unit's modules, its routes and its request and response schemas: they
 *  hold HTTP code, and no context folder has one. */
const isApiUnitFile = (path: string): boolean =>
  /(^|\/)(?:(?:[^/]+\.)?routes|[^/]+\.schemas)(?:\.ts)?$/.test(path);

/** What a context lets an api unit read: its entries, its records, its published names,
 *  and its serializers, the form in which it lets a value out. */
const ENTRY_POINT =
  /^(?:public|ids|events|dispatch|value-objects|record-wires)$|\.(?:query|wire|workflow)$/;

/** Whether `module` is inside a context, and no entry to it. */
function insideContext(module: string): boolean {
  const [unit, ...rest] = module.split("/");
  const file = rest.join("/");
  if (file === "") return false;
  if (SHARED_UNITS.has(unit!))
    return unit === "host" && /^(?:schema|entities|repository-ports|read-scopes)$/.test(file);
  return !ENTRY_POINT.test(file) && !isApiUnitFile(module);
}

/** What only a workflow's body reaches: the repositories, commands and services of a
 *  context.  The tables have a rule of their own. */
function inAWorkflowBody(module: string): boolean {
  const [unit, ...rest] = module.split("/");
  const file = rest.join("/");
  if (file === "" || SHARED_UNITS.has(unit!)) return false;
  return !/^(?:public|ids|events|value-objects|schema|entities)$|\.workflow$/.test(file);
}

/** The kinds of module a rule can admit.  A module may be of several. */
const KINDS = {
  /** `*.store.ts`, `*.repository.ts`: reads and writes its rows. */
  store: isStoreFile,
  /** `host/files.store.ts`: asks whether the caller may read a stored object. */
  filesStore: (path) => path === NODE_FILES.filesStore,
  /** `*.wire.ts`, `record-wires.ts`: turns a row into an answer. */
  serializer: isSerializerFile,
  /** `*.gates.ts`: acts on an aggregate's row. */
  gates: isGatesFile,
  /** `platform/gate.ts`: what each row has passed. */
  gateRecords: (path) => path === NODE_FILES.gate,
  /** `platform/kept-rows.ts`: the rows below a root, from its load to its save. */
  keptRows: (path) => path === NODE_FILES.keptRows,
  /** `platform/cache/by-id-cache.ts`: a copy of the rows, kept elsewhere. */
  byIdCache: (path) => path === NODE_FILES.byIdCache,
  /** The tables, their barrels, and the row scopes stores filter by. */
  tables: (path) => ["read-scopes.ts", "schema.ts", "entities.ts"].includes(base(path)),
  /** Opens the connection, or writes before anyone can call. */
  wiring: (path) => WIRING.has(path),
  /** The request-key middleware, which replays a stored answer. */
  idempotency: (path) => path === NODE_FILES.idempotency,
  /** The sign-in modules: they redirect, and refuse with a plain body. */
  auth: (path) => path.startsWith(authFile("x").slice(0, -"x.ts".length)),
  /** The host app: its probes, metrics and test hooks answer for no context. */
  hostApp: (path) => path === NODE_FILES.hostApp,
  /** `<context>/read-recorder.ts`: writes what the read observers leave. */
  readRecorder: (path) => base(path) === "read-recorder.ts",
  /** Starts work: a request, a tick, a delivered event. */
  entry: (path) => ENTRIES.has(path),
  /** Runs a body or a fold for a delivered event. */
  dispatcher: (path) => path === NODE_FILES.workflows || path === NODE_FILES.projections,
  /** Says who a request, a reaction or a `with` block runs as. */
  callers: (path) => path === authFile("callers"),
  /** Asks the stores who may work for whom, and with which role. */
  callerLookups: (path) => path === NODE_FILES.callerLookups,
  /** The store of the request keys, which reads a stored answer. */
  idempotencyStore: (path) => path === NODE_FILES.idempotencyStore,
  /** Opens the `work` of a generated test. */
  testWork: (path) => path === NODE_FILES.testWork,
  /** The generated project's own tests.  One runs as the user it names (`test/work.ts`): it
   *  can make no other caller, so no test is a way around a gate. */
  test: (path) => path.endsWith(".test.ts"),
  /** Runs the bodies of handlers and workflows, whose `with` blocks work for another
   *  caller. */
  withBlocks: (path) => /^[^/]+\/(?:dispatch|[^/]+\.workflow)\.ts$/.test(path),
  /** The log's frame: ids, the logger and the running command. */
  obs: (path) => path.startsWith(obsFile("x").slice(0, -"x.ts".length)),
} as const satisfies Record<string, (path: string) => boolean>;

type ModuleKind = keyof typeof KINDS;

export interface RestrictedImport {
  /** Whether a project path (no extension) is the module that declares the names. */
  readonly from: (module: string) => boolean;
  readonly names: readonly string[] | "*";
  /** `import type` is let through: it names nothing at run time. */
  readonly typesFree?: true;
  readonly only: readonly ModuleKind[];
  /** The kinds that may hand the names on.  Nobody by default: whoever may write
   *  an import could otherwise open it to every module. */
  readonly handedOnBy?: readonly ModuleKind[];
  readonly why: string;
}

const kit =
  (file: keyof typeof NODE_MODULES) =>
  (module: string): boolean =>
    `~/${module}` === NODE_MODULES[file];
const callersModule = (module: string): boolean => `~/${module}` === authModule("callers");

export const RESTRICTED_IMPORTS: readonly RestrictedImport[] = [
  {
    // A route that could write `wire(domainObject)` would answer it unmasked.
    from: kit("wire"),
    names: ["wire", "snapshot"],
    only: ["serializer"],
    why: "only a serializer module (`*.wire.ts`, `record-wires.ts`) marks a value as serialized",
  },
  {
    // The mark `answerBytes` asks for: the caller may read the object.
    from: kit("wire"),
    names: ["release"],
    only: ["filesStore"],
    why: "only the files store (`host/files.store.ts`) releases a stored object",
  },
  // The answers that take a raw string: a route that could import one could
  // write `JSON.stringify(row)` past the door.
  {
    from: kit("wire"),
    names: ["answerRedirect"],
    only: ["auth"],
    why: "only a sign-in module (`platform/auth/`) redirects",
  },
  {
    from: kit("wire"),
    names: ["answerAuthError"],
    only: ["auth"],
    why: "only a sign-in module (`platform/auth/`) answers the OAuth error body: its description is a free string",
  },
  {
    from: kit("wire"),
    names: ["answerProbeRefusal"],
    only: ["hostApp"],
    why: "only the host app refuses a probe or a test hook with a plain body",
  },
  {
    from: kit("wire"),
    names: ["answerText"],
    only: ["hostApp"],
    why: "only the host app (`host/app.ts`, the metrics exposition) answers text: it takes any string",
  },
  {
    // It takes a stored body as a string, past the door.
    from: kit("wire"),
    names: ["answerReplay"],
    only: ["idempotency"],
    why: "only the request-key middleware replays a stored answer",
  },
  {
    // Whoever can mark a row can replay anything.
    from: kit("wire"),
    names: ["storedAnswer"],
    only: ["idempotencyStore"],
    why: "only the request-key store marks a row as a stored answer",
  },
  {
    from: kit("store"),
    names: ["sqlOf"],
    only: ["store"],
    why: "only a store module (`*.store.ts`, `*.repository.ts`) opens the database handle",
  },
  {
    // Records what a row has passed; a store takes it by that record.
    from: kit("gate"),
    names: ["gatedAsync", "pass", "acted", "change", "mayWrite"],
    only: ["gates"],
    why: "only a gates module (`*.gates.ts`) acts on an aggregate's row",
  },
  {
    // The class behind a row changes it past every gate.
    from: kit("gate"),
    names: ["instanceOf"],
    only: ["gates", "store"],
    why: "only a gates module (`*.gates.ts`) and a store module (`*.store.ts`, `*.repository.ts`) reach the class behind a row",
  },
  {
    // An act takes a row its own request loaded.
    from: kit("gate"),
    names: [
      "asLoaded",
      "admitted",
      "readingAside",
      "saved",
      "stored",
      "removed",
      "loadedTenant",
      "storedTenant",
    ],
    only: ["store"],
    why: "only a store module (`*.store.ts`, `*.repository.ts`) loads or stores a row",
  },
  {
    from: kit("gate"),
    names: ["judgedByLists"],
    only: ["gates", "withBlocks"],
    why: "only what acts on a row says that its parts decided the act",
  },
  {
    from: kit("keptRows"),
    names: ["sendsByLists"],
    only: ["withBlocks"],
    why: "only a workflow says that it decided by a row's parts what it sends",
  },
  {
    from: kit("gate"),
    names: ["LostRow"],
    only: ["store", "keptRows"],
    why: "only what writes a row knows that it was changed meanwhile",
  },
  {
    from: kit("gate"),
    names: ["noteRead", "readOf", "wasJudgedByLists"],
    only: ["keptRows"],
    why: "only `platform/kept-rows.ts` says what a save is compared with",
  },
  {
    // A body that made its own caller could pass for a reaction, whose creates run no
    // gate, or for another tenant's user.
    from: kit("store"),
    names: ["principalScope", "reactionScope", "anonymousScope"],
    only: ["callers"],
    why: "only `platform/auth/callers.ts` says which user a body runs for",
  },
  {
    // Neither runs for a user, so no gate applies to what they open.
    from: kit("store"),
    names: ["tenantScope", "systemScope"],
    only: ["entry"],
    why: "only a module that starts work opens a store for a tenant or for the system",
  },
  {
    // The system, for a row no body asked for: what an observer appends, the record of an
    // override.
    from: callersModule,
    names: ["systemFor"],
    only: ["store", "readRecorder"],
    why: "only a store, or the recorder of a context's reads, creates a row of its own accord",
  },
  {
    // They decide who may enter a tenant, and with which role.
    from: callersModule,
    names: ["bindCallerLookups"],
    only: ["callerLookups"],
    why: "only `platform/caller-lookups.ts` says what is read before a body runs for another caller",
  },
  {
    from: callersModule,
    names: ["requestCaller", "callerOf", "reactionTo", "holdWork"],
    only: ["entry"],
    why: "only a module that starts work names its caller",
  },
  {
    // Each runs a body as somebody else: in another tenant, as another principal.  What
    // such a block raises keeps the block's origin.
    from: callersModule,
    names: ["inTenant", "asPrincipal", "raisedIn"],
    only: ["withBlocks"],
    why: "only a body with a `with` block runs for another caller",
  },
  {
    // The frame is the log's.  Who the caller is stands on the `work`.
    from: (module) => `~/${module}` === obsModule("als"),
    names: ["requestContext", "requestContextStore"],
    only: ["auth", "obs"],
    why: "the frame is the log's: the caller stands on the `work`",
  },
  {
    from: (module) => `~/${module}` === authModule("middleware"),
    names: ["principalOf"],
    only: ["testWork"],
    why: "only the entry of a generated test makes a user from claims",
  },
  {
    from: (module) => `~/${module}` === authModule("middleware"),
    names: ["systemPrincipalFor"],
    only: ["callers", "wiring"],
    why: "only `platform/auth/callers.ts`, and the first-boot seed, makes the system's user",
  },
  {
    from: kit("work"),
    names: ["withWork"],
    only: ["entry"],
    why: "only a module that starts work opens a `work`",
  },
  {
    // It runs its body as the system.
    from: kit("reactions"),
    names: ["reacting"],
    only: ["dispatcher"],
    why: "only a dispatcher of events runs a body as a reaction",
  },
  {
    from: kit("testWork"),
    names: ["testing", "actingAs", "actingAsMember", "seated"],
    only: ["test"],
    why: "a module takes the `work` of its entry; only a generated test makes its own",
  },
  {
    // The whole `work` behind the narrow one hand-written code holds.
    from: kit("work"),
    names: ["own"],
    only: ["store"],
    why: "only a store module (`*.store.ts`, `*.repository.ts`) takes the whole `work` back",
  },
  {
    from: kit("work"),
    names: ["storeWork"],
    only: ["gates"],
    why: "only a gates module (`*.gates.ts`) opens a store on the `work` of an act",
  },
  {
    // The rows a write is compared with say nothing of who may see them.
    from: kit("work"),
    names: ["keep", "kept", "endsWithBody"],
    only: ["keptRows"],
    why: "only `platform/kept-rows.ts` keeps rows for the write of a store",
  },
  {
    from: kit("keptRows"),
    names: [
      "keptBelow",
      "asRead",
      "keepLoaded",
      "keepSaved",
      "updateRoot",
      "setOf",
      "removeAsRead",
    ],
    only: ["store"],
    why: "only a store module (`*.store.ts`, `*.repository.ts`) keeps rows for its own writes",
  },
  {
    from: kit("work"),
    names: ["onUndone"],
    only: ["gateRecords"],
    why: "only `platform/gate.ts` hears that a savepoint is rolled back",
  },
  {
    // Each puts back what a mask hides, for the viewer it is given.
    from: kit("refusedParams"),
    names: ["refusedTo"],
    only: ["gates"],
    why: "only a gates module (`*.gates.ts`) says who a refused rule answers",
  },
  {
    from: kit("maskedPayload"),
    names: ["payloadFor"],
    only: ["store"],
    why: "only a store module (`*.store.ts`, `*.repository.ts`) reads a stored event for its caller",
  },
  {
    from: kit("maskedPayload"),
    names: ["viewerOf"],
    only: ["serializer"],
    why: "only a serializer module (`*.wire.ts`) records whom a stored event was shown to",
  },
  {
    // A step after the commit that nothing repeats when it fails: right for a copy that
    // may be forgotten, wrong for anything a body means to happen.
    from: kit("work"),
    names: ["afterwards"],
    only: ["gateRecords"],
    why: "only `platform/gate.ts` runs a step once a transaction has settled",
  },
  {
    from: kit("gate"),
    names: ["onceSettled"],
    only: ["byIdCache"],
    why: "only the by-id cache (`platform/cache/by-id-cache.ts`) waits for a row's write to settle",
  },
  {
    // The tables themselves, and the barrels that join each context's.  A type
    // import types the database handle in modules that only pass it on.
    from: (module) => /(^|\/)(schema|entities)$/.test(module),
    names: "*",
    typesFree: true,
    only: ["store", "tables", "wiring", "test"],
    handedOnBy: ["tables"],
    why: "only a store module (`*.store.ts`, `*.repository.ts`) names a table",
  },
];

/** A module of one kind, and what it may not import. */
export interface ModuleBound {
  readonly binds: (path: string) => boolean;
  /** Whether a project path (no extension) is out of its reach. */
  readonly from: (module: string) => boolean;
  readonly why: string;
}

/** What one kind of module leaves to others.  Any other module may import it, a
 *  hand-written one included. */
export const MODULE_BOUNDS: readonly ModuleBound[] = [
  {
    // Whoever answers a row serializes it, and so has to name the caller its mask asks
    // for.  A repository method that did it could hand out the row unmasked.
    binds: (path) => path.endsWith(".repository.ts"),
    from: (module) => /(^|\/)[^/.]+\.wire$/.test(module),
    why: "a repository answers rows; the module that shows one to a caller serializes it",
  },
  {
    // A route that opened a repository would read past the gates and masks its context's
    // entry applies.
    binds: isApiUnitFile,
    from: insideContext,
    why: "a route reaches a context through its entries (`dispatch.ts`, `*.query.ts`, `*.workflow.ts`), never its repositories or classes",
  },
  {
    // A body written beside its route would need no name and no typed record.
    binds: (path) => path === NODE_FILES.workflows,
    from: inAWorkflowBody,
    why: "a workflow's body lives in its context (`<workflow>.workflow.ts`); `host/workflows.ts` parses, calls and answers",
  },
];

/** A module specifier in any quotes; a computed one cannot be read. */
const SPECIFIER = `["'\`]([^"'\`]+)["'\`]`;

/** Every way a module reaches another.  Group 1 is the verb and 2 the clause of a
 *  static form, 3 its specifier; 4 is the specifier of a call form, which
 *  reaches every name. */
const REACHES = new RegExp(
  `(?:(?<=^|;)\\s*(import|export)\\s+([^;"'\`]*?)\\s*from\\s*${SPECIFIER})|(?:\\b(?:import|require)\\s*\\(\\s*${SPECIFIER})`,
  "gm",
);
/** `import(path)`, `require(path)`, and a `require` made by `createRequire`: a module nobody can check.  A model may call
 *  an operation `import` or `require`, so a declaration (typed parameters, or a
 *  body after them) is not one, nor is a call of a function the module declares itself. */
const COMPUTED =
  /(?<![.\w])(?<!function )(import|require)\s*\(\s*(?!["'`)]|\w+\??\s*:|[^()]*\)\s*\{)/g;
const computesAnImport = (text: string): boolean =>
  /\bcreateRequire\b/.test(text) ||
  [...text.matchAll(COMPUTED)].some(([, verb]) => !new RegExp(`\\bfunction ${verb}\\b`).test(text));

/** The migrator loads packages a bundler must not see; it runs before any request. */
const COMPUTES_ITS_IMPORTS: ReadonlySet<string> = new Set([NODE_FILES.migrate]);

/** The project path (no extension) `specifier` names, read from the file
 *  `from`; undefined for a package and for a path outside the project.  `~/` is the emitters' own spelling of the
 *  project root. */
function projectPath(from: string, specifier: string): string | undefined {
  const root = specifier.startsWith("~/");
  if (!root && !specifier.startsWith(".")) return undefined;
  const parts = root ? [] : from.split("/").slice(0, -1);
  for (const step of (root ? specifier.slice(2) : specifier).split("/")) {
    if (step === "..") {
      // Above the project: nothing the generator knows.
      if (parts.pop() === undefined) return undefined;
    } else if (step !== "." && step !== "") parts.push(step);
  }
  return parts.join("/").replace(/\.[cm]?[jt]s$/, "");
}

export interface Specifier {
  readonly name: string;
  readonly local: string;
  readonly type: boolean;
}

/** The names an import or export clause lists, or undefined when it reaches all. */
function listed(clause: string): Specifier[] | undefined {
  const named = /\{([^}]*)\}/.exec(clause)?.[1];
  return named
    ?.split(",")
    .map((n) => n.trim())
    .filter((n) => n !== "")
    .map((n) => {
      const [name, local] = n.replace(/^type\s+/, "").split(/\s+as\s+/);
      return { name: name!, local: local ?? name!, type: /^type\s/.test(n) };
    });
}

/** The names a module hands on without importing them in the same line:
 *  `export { a }`, `export default a`, `export const b = a`. */
function handedOn(text: string): Set<string> {
  const lists = [...text.matchAll(/^\s*export\s*\{([^}]*)\}\s*(?:;|$)/gm)].flatMap(
    ([, names]) => listed(`{${names}}`)?.map((n) => n.name) ?? [],
  );
  const single = [
    ...text.matchAll(
      /^\s*export\s+(?:default|(?:const|let|var)\s+\w+(?:\s*:[^=]+)?\s*=)\s*(\w+)\s*;?$/gm,
    ),
  ].map(([, name]) => name!);
  return new Set([...lists, ...single]);
}

const isKind = (path: string, kinds: readonly ModuleKind[]): boolean =>
  kinds.some((kind) => KINDS[kind](path));

/** One way a module reaches another module of its project. */
export interface Reach {
  readonly verb: string | undefined;
  readonly clause: string;
  /** The specifier as written, and the project path (no extension) it names. */
  readonly from: string;
  readonly target: string;
  /** The names it lists; undefined when it reaches every one. */
  readonly names: Specifier[] | undefined;
  /** Where the statement or call stands in the text. */
  readonly at: number;
  readonly length: number;
}

/** Every module of its own project the module at `path` reaches. */
export function* reachesOf(path: string, text: string): Generator<Reach> {
  for (const m of text.matchAll(REACHES)) {
    const [whole, verb, clause = "", specifier, called] = m;
    const from = (specifier ?? called)!;
    const target = projectPath(path, from);
    if (target === undefined) continue;
    const lead = whole.length - whole.trimStart().length;
    // A namespace, `export *` or a call form reaches every name.
    yield {
      verb,
      clause,
      from,
      target,
      names: listed(clause),
      at: m.index + lead,
      length: whole.length - lead,
    };
  }
}

/** The names of `rule` that `reach` takes; `["*"]` when it reaches the module whole. */
export function takenBy(rule: RestrictedImport, reach: Reach): readonly Specifier[] {
  if (!rule.from(reach.target)) return [];
  const typesOnly = (type: boolean): boolean => rule.typesFree === true && type;
  if (typesOnly(/^type\b/.test(reach.clause))) return [];
  if (reach.names === undefined) {
    const local = /\*\s+as\s+(\w+)/.exec(reach.clause)?.[1] ?? "*";
    return [{ name: "*", local, type: false }];
  }
  return reach.names.filter(
    (n) => !typesOnly(n.type) && (rule.names === "*" || rule.names.includes(n.name)),
  );
}

/** Throws when the module at `path` writes an import its kind may not, or hands a
 *  restricted name on.  Reads the finalized `text`, so a hand-written import
 *  line counts as a derived one does. */
export function assertAllowedImports(path: string, source: string): void {
  const text = dropTsComments(source);
  if (computesAnImport(text) && !COMPUTES_ITS_IMPORTS.has(path))
    throw new Error(`internal: ${path} imports a module whose path is computed`);
  let exported: Set<string> | undefined;
  for (const reach of reachesOf(path, text)) {
    const { verb, target } = reach;
    const bound = MODULE_BOUNDS.find((b) => b.binds(path) && b.from(target));
    if (bound) throw new Error(`internal: ${path} imports '${target}': ${bound.why}`);
    for (const rule of RESTRICTED_IMPORTS) {
      const taken = takenBy(rule, reach);
      if (taken.length === 0) continue;
      const what = taken[0]!.name;
      if (!isKind(path, rule.only))
        throw new Error(`internal: ${path} imports '${what}' from '${target}': ${rule.why}`);
      if (isKind(path, rule.handedOnBy ?? [])) continue;
      exported ??= handedOn(text);
      if (verb === "export" || taken.some((n) => exported!.has(n.local)))
        throw new Error(`internal: ${path} hands '${what}' from '${target}' on: ${rule.why}`);
    }
  }
}
