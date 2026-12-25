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
import { AMBIENT_READERS, ON_THE_BRIDGE, UNCONVERTED } from "./store-imports.js";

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
  NODE_FILES.claimDelivery,
  NODE_FILES.hostApp,
  NODE_FILES.hostBoot,
  NODE_FILES.idempotency,
  NODE_FILES.inboxPurge,
  NODE_FILES.purgeAudit,
  NODE_FILES.purgeTenant,
  NODE_FILES.rateLimit,
  NODE_FILES.reactions,
  NODE_FILES.scheduler,
  NODE_FILES.seed,
  NODE_FILES.sendOnce,
  NODE_FILES.sendResultPurge,
  NODE_FILES.uploadCleanup,
]);

const base = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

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
  /** `<context>/history.store.ts`: what happened to the context's rows. */
  historyStore: (path) => base(path) === "history.store.ts",
  /** `<context>/read-recorder.ts`: writes what the read observers leave. */
  readRecorder: (path) => base(path) === "read-recorder.ts",
  /** Runs a request, or a delivered event, as one unit of work. */
  settles: (path) => path === NODE_FILES.hostApp || path === NODE_FILES.workflows,
  /** Starts work: a request, a tick, a delivered event. */
  entry: (path) => ENTRIES.has(path),
  /** Runs a body or a fold for a delivered event. */
  dispatcher: (path) => path === NODE_FILES.workflows || path === NODE_FILES.projections,
  /** Says who a request, a reaction or a `with` block runs as. */
  callers: (path) => path === authFile("callers"),
  /** The store of the request keys, which reads a stored answer. */
  idempotencyStore: (path) => path === NODE_FILES.idempotencyStore,
  /** Opens a `work` for code that is not handed one yet. */
  bridge: (path) => path === NODE_FILES.ambientWork,
  /** The generated project's own tests.  One runs as the user it names (`runAsUser`), and
   *  opens its `work` over the bridge for them: it can make no other caller, so no test is
   *  a way around a gate. */
  test: (path) => path.endsWith(".test.ts"),
  /** Still waits for its store. */
  unconverted: (path) => UNCONVERTED.some((u) => u.file.test(path)),
  /** Still opens its repositories for the ambient caller. */
  onTheBridge: (path) => ON_THE_BRIDGE.some((m) => m.file.test(path)),
  /** Still asks the ambient frame who the caller is. */
  ambientReader: (path) => AMBIENT_READERS.some((m) => m.file.test(path)),
  /** The log's frame: ids, the logger and the running command. */
  obs: (path) => path.startsWith(obsFile("x").slice(0, -"x.ts".length)),
} as const satisfies Record<string, (path: string) => boolean>;

type ModuleKind = keyof typeof KINDS;

interface RestrictedImport {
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
    // Marks a row as busy until its act settles; `save` refuses it until then.
    from: kit("gate"),
    names: ["gatedAsync"],
    only: ["gates"],
    why: "only a gates module (`*.gates.ts`) acts on an aggregate's row",
  },
  {
    // A body that made its own caller could pass for a reaction, whose creates run no
    // gate, or for another tenant's user.
    from: kit("store"),
    names: ["principalScope", "reactionScope", "anonymousScope"],
    only: ["callers", "bridge"],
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
    from: callersModule,
    names: ["requestCaller", "callerOf", "reactionTo", "holdWork"],
    only: ["entry"],
    why: "only a module that starts work names its caller",
  },
  {
    // Each runs a body as somebody else: in another tenant, as another principal.
    from: callersModule,
    names: ["inTenant", "asPrincipal"],
    only: ["onTheBridge"],
    why: "only a body with a `with` block runs for another caller",
  },
  {
    // Who the caller is stands on the `work`.  The frame may name somebody else.
    from: (module) => `~/${module}` === obsModule("als"),
    names: ["requestContext"],
    only: ["ambientReader", "auth", "obs", "bridge"],
    why: "the caller is the `work`'s; the list of those that read the ambient frame only shrinks",
  },
  {
    from: (module) => `~/${module}` === authModule("middleware"),
    names: ["requireCurrentUser", "currentEventOrigin"],
    only: ["ambientReader", "bridge"],
    why: "a module takes its caller from its `work`; the list of those that ask the frame only shrinks",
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
    from: kit("work"),
    names: ["unboundedWork"],
    only: ["bridge"],
    why: "only the bridge for code without an entry opens a `work` that never ends",
  },
  {
    from: kit("ambientWork"),
    names: ["ambientWork", "dispatcherOf", "inTenant", "asPrincipal"],
    only: ["onTheBridge", "test"],
    why: "a new module takes the `work` of its entry; the list of those that do not yet only shrinks",
  },
  {
    // The whole `work` behind the narrow one hand-written code holds.
    from: kit("work"),
    names: ["own"],
    only: ["store", "gates"],
    why: "only a store or a gates module takes the whole `work` back",
  },
  {
    // What a store knows about a row it holds; a body asks the store instead.
    from: kit("row"),
    names: ["storedRow", "isStored"],
    only: ["store"],
    why: "only a store module (`*.store.ts`, `*.repository.ts`) says whether a row is stored",
  },
  {
    // Its write survives a rollback, the one way around all-or-nothing.
    from: kit("settledWrites"),
    names: ["afterSettled"],
    only: ["historyStore"],
    why: "only a context's history store (`history.store.ts`) queues a write that survives a rollback",
  },
  {
    // Whoever opened the unit would decide when such writes are made.
    from: kit("settledWrites"),
    names: ["settling", "settledWrites"],
    only: ["settles"],
    why: "only the host app and the event relay (`host/workflows.ts`) run a unit of work",
  },
  {
    // The tables themselves, and the barrels that join each context's.  A type
    // import types the database handle in modules that only pass it on.
    from: (module) => /(^|\/)(schema|entities)$/.test(module),
    names: "*",
    typesFree: true,
    only: ["store", "tables", "wiring", "test", "unconverted"],
    handedOnBy: ["tables"],
    why: "only a store module (`*.store.ts`, `*.repository.ts`) names a table",
  },
];

/** A module specifier in any quotes; a computed one cannot be read. */
const SPECIFIER = `["'\`]([^"'\`]+)["'\`]`;

/** Every way a module reaches another.  Group 1 is the verb and 2 the clause of a
 *  static form, 3 its specifier; 4 is the specifier of a call form, which
 *  reaches every name. */
const REACHES = new RegExp(
  `(?:(?:^|;)\\s*(import|export)\\s+([^;"'\`]*?)\\s*from\\s*${SPECIFIER})|(?:\\b(?:import|require)\\s*\\(\\s*${SPECIFIER})`,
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
 *  `from`; undefined for a package.  `~/` is the emitters' own spelling of the
 *  project root. */
function projectPath(from: string, specifier: string): string | undefined {
  const root = specifier.startsWith("~/");
  if (!root && !specifier.startsWith(".")) return undefined;
  const parts = root ? [] : from.split("/").slice(0, -1);
  for (const step of (root ? specifier.slice(2) : specifier).split("/")) {
    if (step === "..") parts.pop();
    else if (step !== "." && step !== "") parts.push(step);
  }
  return parts.join("/").replace(/\.[cm]?[jt]s$/, "");
}

interface Specifier {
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

/** Throws when the module at `path` writes an import its kind may not, or hands a
 *  restricted name on.  Reads the finalized `text`, so a hand-written import
 *  line counts as a derived one does. */
export function assertAllowedImports(path: string, source: string): void {
  const text = dropTsComments(source);
  if (computesAnImport(text) && !COMPUTES_ITS_IMPORTS.has(path))
    throw new Error(`internal: ${path} imports a module whose path is computed`);
  let exported: Set<string> | undefined;
  for (const [, verb, clause, from, called] of text.matchAll(REACHES)) {
    const target = projectPath(path, (from ?? called)!);
    if (target === undefined) continue;
    // A namespace, `export *` or a call form reaches every name.
    const names = listed(clause ?? "");
    for (const rule of RESTRICTED_IMPORTS) {
      if (!rule.from(target)) continue;
      const typesOnly = (type: boolean): boolean => rule.typesFree === true && type;
      if (typesOnly(/^type\b/.test(clause ?? ""))) continue;
      const hits = names?.filter(
        (n) => !typesOnly(n.type) && (rule.names === "*" || rule.names.includes(n.name)),
      );
      if (hits?.length === 0) continue;
      const what = hits?.[0]?.name ?? "*";
      if (!isKind(path, rule.only))
        throw new Error(`internal: ${path} imports '${what}' from '${target}': ${rule.why}`);
      if (isKind(path, rule.handedOnBy ?? [])) continue;
      exported ??= handedOn(text);
      const local = hits?.map((n) => n.local) ?? [/\*\s+as\s+(\w+)/.exec(clause ?? "")?.[1] ?? "*"];
      if (verb === "export" || local.some((n) => exported!.has(n)))
        throw new Error(`internal: ${path} hands '${what}' from '${target}' on: ${rule.why}`);
    }
  }
}
