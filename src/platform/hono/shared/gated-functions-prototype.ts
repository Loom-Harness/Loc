// PROTOTYPE for #7878 step 9; not wired into `generate system`.
//
// Option (b) of `gate-prototype.ts` taken through the cases that one left open:
// the merge-patch update, `remove`, an event-sourced create, gates that query
// the database, reactors and list fields.  Every act on a row is a generated
// function; a loaded row is read-only.
//
//   newNote(caller, input)                 → `insert` takes only its result
//   shipOrder(caller, order, "DHL")        an operation
//   updateNote(caller, note, { size: 3 })  judged on the merged values
//   notes.remove(destroyNote(caller, note)) the store takes only its result
//   await relabelNote(caller, db, note, …) a gate with `exists`
//
// The call sites are rewritten by a post-pass over the finished tree, so the
// shared builders stay untouched; `tsc` on the result is what proves none was
// missed.

import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import { contextFiles, nodeModuleResolver } from "../../../generator/typescript/layout.js";
import { renderTsExpr, renderTsType } from "../../../generator/typescript/render-expr.js";
import { TsOutputMap } from "../../../generator/typescript/ts-output.js";
import {
  destroyLadder,
  type GateCheck,
  ladderGates,
  operationLadder,
} from "../../../ir/plan/gate-ladder.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  OperationIR,
} from "../../../ir/types/loom-ir.js";
import { canonicalCreate, canonicalDestroy } from "../../../ir/util/canonical-lifecycle.js";
import { isMergePatchUpdate } from "../../../ir/util/merge-patch.js";
import {
  gateReadsParam,
  lifecycleGates,
  operationBodyUsesCurrentUser,
  operationGates,
  type RequiresStmtIR,
} from "../../../ir/util/op-gates.js";
import { gateForAnyPrincipal } from "../../../ir/util/row-scope.js";
import { walkExprDeep } from "../../../ir/util/walk.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst, upperFirst } from "../../../util/naming.js";

/** The model-independent half, one file per deployable. */
export const GATED_KIT = `// Auto-generated.
import type { User } from "./auth/user-types";
import type { PrincipalScope, ReactionScope } from "./store";

/** Someone a gate can judge: a signed-in user, or the system user of a reaction. */
export type SignedIn = PrincipalScope<User> | ReactionScope<User>;

declare class LoadedMark {
  private readonly loaded: true;
}
declare class NewMark {
  private readonly fresh: true;
}
declare class RemovableMark {
  private readonly removable: true;
}
/** A row a store loaded: the only kind \`save\` takes. */
export type Loaded<Row> = Row & LoadedMark;
/** A row whose create gate has passed: the only kind \`insert\` takes. */
export type New<Row> = Row & NewMark;
/** A loaded row whose destroy gate has passed: the only kind \`remove\` takes. */
export type Removable<Row> = Loaded<Row> & RemovableMark;

/** \`Row\` without \`Writes\`, its fields and lists read-only. */
export type ReadOnlyRow<Row, Writes extends keyof Row> = {
  readonly [K in Exclude<keyof Row, Writes>]: Row[K] extends readonly (infer E)[]
    ? readonly E[]
    : Row[K];
};

const running = new WeakMap<object, string>();

/** Runs an act whose gate has to wait for the database.  Until it settles its
 *  row cannot be saved, so a call without \`await\` fails instead of storing the
 *  row as it was. */
export function gatedAsync<T>(row: object, act: string, run: () => Promise<T>): Promise<T> {
  running.set(row, act);
  const result = run().finally(() => running.delete(row));
  result.catch(() => {}); // the caller's \`await\` still sees the refusal
  return result;
}

/** Refuses a row with an act still running on it. */
export function assertSettled(row: object): void {
  const act = running.get(row);
  if (act !== undefined) throw new Error(\`\${act} was not awaited before the row was saved\`);
}
`;

const method = (op: OperationIR): string => DOMAIN_NAMES.ts.method(lowerFirst(op.name));
const publicOps = (agg: EnrichedAggregateIR): OperationIR[] =>
  agg.operations.filter((o) => o.visibility === "public");
const runName = (act: string, A: string): string => `${lowerFirst(act)}${A}`;
const mayName = (act: string, A: string): string => `may${upperFirst(act)}${A}`;

/** The gates of an act: those a route runs before the load, and the rest. */
interface Gates {
  readonly early: readonly RequiresStmtIR[];
  readonly late: readonly RequiresStmtIR[];
}
const rungs = (ladder: readonly GateCheck[]): Gates => ({
  early: ladderGates(ladder, "requires"),
  late: ladderGates(ladder, "row-requires"),
});
const gatesOf = (op: OperationIR): Gates => rungs(operationLadder(op, { readsIfMatch: false }));
const destroyGates = (agg: EnrichedAggregateIR): Gates =>
  rungs(destroyLadder(canonicalDestroy(agg), { readsIfMatch: false }));

/** The create `<Agg>.create` runs: an event-sourced one may be named. */
const createOf = (agg: EnrichedAggregateIR): OperationIR | undefined =>
  canonicalCreate(agg) ?? (agg.persistedAs === "eventLog" ? agg.creates?.[0] : undefined);

/** Whether a gate asks the database. */
function queries(gates: readonly RequiresStmtIR[]): boolean {
  return gates.some((g) => {
    let found = false;
    walkExprDeep(g.expr, (e) => {
      if (e.kind === "exists") found = true;
    });
    return found;
  });
}

/** Whether a body calls for `Repo.remove`: the store then has a `delete`. */
const DELETE = /async delete\(id: ([\w.]+)\): Promise<void> \{/;

function check(
  g: RequiresStmtIR,
  thisName: string,
  pad: string,
  paramExpr?: (n: string) => string,
  /** The act takes a patch: a masked field is judged only when it is sent. */
  patch = false,
): string {
  const rendered = renderTsExpr(gateForAnyPrincipal(g.expr), {
    thisName,
    ...(paramExpr ? { paramExpr } : {}),
  }).replaceAll(", events)", ", noEvents)");
  const when =
    patch && g.maskWriteOf !== undefined ? `patch.${g.maskWriteOf} !== undefined && ` : "";
  // Widened: a refused role would otherwise narrow the principal, and a second
  // gate that compares another role would not compile.
  return `${pad}if (${when}!((${rendered}) as boolean)) throw new ForbiddenError(${JSON.stringify(`Forbidden: ${g.source}`)});`;
}

/** `<context>/<agg>.gates.ts`: the only module that acts on a row. */
export function renderGatedFunctions(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  /** Members of the emitted class and store the post-pass read off the tree. */
  emitted: {
    readonly writes: readonly string[];
    readonly deletes: boolean;
    readonly creates: boolean;
  },
): string {
  const A = agg.name;
  const row = lowerFirst(A);
  const acts = publicOps(agg);
  const body: string[] = [
    `/** ${A} as a body holds it: everything to read, nothing to change. */`,
    `type ReadOnly${A} = ReadOnlyRow<${A}, ${[...acts.map(method), ...emitted.writes].map((w) => JSON.stringify(w)).join(" | ")}>;`,
    `export type Loaded${A} = Loaded<ReadOnly${A}>;`,
    `export type New${A} = New<ReadOnly${A}>;`,
  ];
  if (acts.length > 0)
    body.push(
      `const writable = (${row}: Loaded${A} | New${A}): ${A} => ${row} as unknown as ${A};`,
    );

  const may = (act: string, early: readonly RequiresStmtIR[], params: string[]): void => {
    if (early.length === 0) return;
    const async = queries(early);
    body.push(
      "",
      `/** What is checked before the row is loaded, so a refused caller cannot tell whether it exists. */`,
      `export ${async ? "async " : ""}function ${mayName(act, A)}(${[...(early.some(usesUser) ? ["caller: SignedIn"] : []), ...(async ? ["db: Handle"] : []), ...params].join(", ")}): ${async ? "Promise<void>" : "void"} {`,
      ...(early.some(usesUser) ? [`  const currentUser = caller.user;`] : []),
      ...early.map((g) => check(g, row, "  ")),
      `}`,
    );
  };

  const create = createOf(agg);
  if (emitted.creates) {
    const gates = lifecycleGates(create);
    const async = queries(gates);
    // An input a request may leave out reaches a gate as null, as the row holds it.
    const optional = new Set(
      (create?.params ?? []).filter((p) => p.type.kind === "optional").map((p) => p.name),
    );
    const optionalInput = (n: string): string =>
      optional.has(n) ? `(input.${n} ?? null)` : `input.${n}`;
    body.push(
      "",
      `export ${async ? "async " : ""}function new${A}(${[
        ...(gates.length ? ["caller: SignedIn"] : []),
        ...(async ? ["db: Handle"] : []),
        `input: Parameters<typeof ${A}.create>[0]`,
      ].join(", ")}): ${async ? `Promise<New${A}>` : `New${A}`} {`,
      ...(gates.length
        ? [
            // A reaction's create runs no gate until #7742 / #4856.
            `  if (caller.kind === "principal") {`,
            `    const currentUser = caller.user;`,
            ...gates.map((g) => check(g, "this", "    ", optionalInput)),
            `  }`,
          ]
        : []),
      `  return ${A}.create(input) as unknown as New${A};`,
      `}`,
    );
  }

  for (const op of acts) {
    const g = gatesOf(op);
    const all = [...g.early, ...g.late];
    const patch = isMergePatchUpdate(op);
    const params = op.params.map((p) => `${p.name}: ${renderTsType(p.type)}`);
    const args = op.params.map((p) => p.name);
    const needsUser = operationBodyUsesCurrentUser(op);
    may(op.name, g.early, g.early.some(gateReadsParam) ? params : []);
    const async = queries(all);
    if (patch)
      body.push(
        "",
        `/** The fields to change; one left out keeps its value. */`,
        `export interface ${A}${upperFirst(op.name)} {`,
        ...op.params.map((p) => `  ${p.name}?: ${renderTsType(p.type)} | undefined;`),
        `}`,
      );
    const ret = op.returnType ? `ReturnType<${A}["${method(op)}"]>` : "void";
    const run = [
      ...(all.some((x) => usesUser(x)) ? [`const currentUser = caller.user;`] : []),
      ...(patch
        ? op.params.map(
            (p) =>
              `const ${p.name} = patch.${p.name} === undefined ? writable(${row}).${p.name} : patch.${p.name};`,
          )
        : []),
      ...all.map((x) => check(x, row, "", undefined, patch)),
      ...(g.late.length ? [`onAllowed?.();`] : []),
      `${ret === "void" ? "" : "return "}writable(${row}).${method(op)}(${[...args, ...(needsUser ? ["caller.user"] : [])].join(", ")});`,
    ];
    const sig = [
      ...(all.some(usesUser) || needsUser ? ["caller: SignedIn"] : []),
      ...(async ? ["db: Handle"] : []),
      `${row}: Loaded${A} | New${A}`,
      ...(patch ? [`patch: ${A}${upperFirst(op.name)}`] : params),
      ...(g.late.length ? ["onAllowed?: () => void"] : []),
    ].join(", ");
    const name = runName(op.name, A);
    body.push(
      "",
      ...(async
        ? [
            `export function ${name}(${sig}): Promise<${ret}> {`,
            `  return gatedAsync(${row}, ${JSON.stringify(name)}, async () => {`,
            ...run.map((l) => `    ${l}`),
            `  });`,
          ]
        : [`export function ${name}(${sig}): ${ret} {`, ...run.map((l) => `  ${l}`)]),
      `}`,
    );
  }

  if (emitted.deletes) {
    const g = destroyGates(agg);
    const all = [...g.early, ...g.late];
    const async = queries(all);
    const type = `Removable<ReadOnly${A}>`;
    may("destroy", g.early, []);
    body.push(
      "",
      `export type Removable${A} = ${type};`,
      `/** What the store's \`remove\` takes: a row this has let go. */`,
      `export ${async ? "async " : ""}function destroy${A}(${[
        ...(all.some(usesUser) ? ["caller: SignedIn"] : []),
        ...(async ? ["db: Handle"] : []),
        `${row}: Loaded${A}`,
        ...(g.late.length ? ["onAllowed?: () => void"] : []),
      ].join(", ")}): ${async ? `Promise<${type}>` : type} {`,
      ...(all.some(usesUser) ? [`  const currentUser = caller.user;`] : []),
      ...all.map((x) => check(x, row, "  ")),
      ...(g.late.length ? [`  onAllowed?.();`] : []),
      `  return ${row} as unknown as ${type};`,
      `}`,
    );
  }
  // The workflow kit tells rows by their class, which only this module names.
  body.push("", `export const is${A} = (v: unknown): v is Loaded${A} => v instanceof ${A};`);

  const text = lines(...body);
  const uses = (n: string): boolean => new RegExp(`\\b${n}\\b`).test(text);
  const vos = [...ctx.valueObjects, ...ctx.enums].map((v) => v.name).filter(uses);
  const kit = [
    ...["Loaded", "New", "ReadOnlyRow", "Removable", "SignedIn"]
      .filter(uses)
      .map((t) => `type ${t}`),
    ...(uses("gatedAsync") ? ["gatedAsync"] : []),
  ];
  return `${lines(
    "// Auto-generated.",
    uses("Decimal") ? `import Decimal from "decimal.js";` : null,
    uses("ForbiddenError") ? `import { ForbiddenError } from "~/kernel/errors";` : null,
    `import { ${kit.join(", ")} } from "~/platform/gate";`,
    uses("Ids") ? `import * as Ids from "~@ids";` : null,
    vos.length ? `import { ${vos.join(", ")} } from "~@value-objects";` : null,
    `import { ${A} } from "~@aggregate/${A}";`,
    uses("Handle") ? `import type { ${A}Repository } from "~@repository/${A}";` : null,
    "",
    uses("Handle") ? `type Handle = ConstructorParameters<typeof ${A}Repository>[0];` : null,
    uses("noEvents") ? `/** An \`exists\` read publishes nothing. */` : null,
    uses("noEvents") ? `const noEvents = { dispatch: async () => {} };` : null,
    text,
  )}\n`;
}

function usesUser(g: RequiresStmtIR): boolean {
  return /\bcurrentUser\b/.test(renderTsExpr(gateForAnyPrincipal(g.expr), { thisName: "row" }));
}

const USER = `import("../platform/auth/user-types").User`;

/** Rewrites one generated deployable (paths without the deployable folder),
 *  every concrete aggregate of `ctx`. */
export function applyGatedFunctions(
  files: ReadonlyMap<string, string>,
  ctx: EnrichedBoundedContextIR,
): Map<string, string> {
  const out = new Map(files);
  out.set(
    "platform/gate.ts",
    files.has("platform/auth/user-types.ts")
      ? GATED_KIT
      : GATED_KIT.replace(/import type \{ User \}.*\n/, "").replace(
          "\n/** Someone",
          "\n/** This model declares no user. */\ntype User = Record<string, never>;\n\n/** Someone",
        ),
  );
  for (const agg of ctx.aggregates) if (!agg.isAbstract) convert(out, ctx, agg);
  for (const [path, text] of out)
    if (/const caller = \w+Scope</.test(text)) out.set(path, dropIdleCallers(text));
  return out;
}

/** Removes the caller of an entry that ended up needing none. */
function dropIdleCallers(text: string): string {
  const src = text.split("\n");
  const isCaller = (l: string): boolean => /^\s*const caller = \w+Scope</.test(l);
  return src
    .filter((l, i) => {
      if (!isCaller(l)) return true;
      const rest = src.slice(i + 1);
      const end = rest.findIndex(
        (x) => isCaller(x) || /^(export |async function )|^ {2}app\.openapi\(/.test(x),
      );
      return (end < 0 ? rest : rest.slice(0, end)).some((x) => /\bcaller\b/.test(x));
    })
    .join("\n");
}

function convert(
  out: Map<string, string>,
  ctx: EnrichedBoundedContextIR,
  agg: EnrichedAggregateIR,
): void {
  const A = agg.name;
  const f = contextFiles(ctx.name);
  const edit = (path: string, change: (text: string) => string): void => {
    const before = out.get(path);
    if (before === undefined) throw new Error(`gate prototype: no ${path}`);
    out.set(path, change(before));
  };
  const swap = (text: string, from: string | RegExp, to: string): string => {
    const next = text.replaceAll(from instanceof RegExp ? new RegExp(from, "g") : from, to);
    if (next === text) throw new Error(`gate prototype: '${from}' not found for ${A}`);
    return next;
  };
  const classText = out.get(f.aggregate(A))!;
  const root = classText.slice(classText.indexOf(`export class ${A} `));
  const writes = ["pullEvents", "_applyVersion", "_streamVersion"].filter((m) =>
    new RegExp(`^  (?!private).*\\b${m}\\b`, "m").test(root),
  );
  const deletes = DELETE.test(out.get(f.repository(A))!);

  const gatesPath = `${f.dir}/${lowerFirst(A)}.gates.ts`;
  const sink = new TsOutputMap("gate prototype", nodeModuleResolver([ctx]));
  sink.set(
    gatesPath,
    renderGatedFunctions(agg, ctx, {
      writes,
      deletes,
      creates: /^ {2}static create\(/m.test(root),
    }),
  );
  out.set(gatesPath, sink.get(gatesPath)!);

  const gates = `./${lowerFirst(A)}.gates`;
  const types = [`Loaded${A}`, `New${A}`, ...(deletes ? [`Removable${A}`] : [])];
  const rowTypes = `import type { ${types.join(", ")} } from "${gates}";`;
  const typePosition = new RegExp(`\\b${A}\\b(?= \\| null|\\[\\]|>)`);

  edit(f.repository(A), (t0) => {
    const make = agg.persistedAs === "eventLog" ? "_fromEvents" : "_rehydrate";
    let t = swap(t0, `${A}.${make}(`, "loadedRow(");
    t = swap(t, typePosition, `Loaded${A}`);
    t = swap(
      t,
      new RegExp(
        `async save\\(aggregate: ${A}(, expectedVersion\\?: number)?\\): Promise<void> \\{`,
      ),
      `async insert(row: New${A}): Promise<void> {\n    await this.save(row as unknown as Loaded${A});\n  }\n\n  async save(row: Loaded${A}$1): Promise<void> {\n    assertSettled(row);\n    const aggregate = row as unknown as ${A};`,
    );
    t = t.replace(
      DELETE,
      `async remove(row: Removable${A}): Promise<void> {\n    const id = row.id;`,
    );
    t = t.replace(`toWire(root: ${A})`, `toWire(root: Loaded${A} | New${A})`);
    t = t.replace(`toWireMasked(root: ${A},`, `toWireMasked(root: Loaded${A} | New${A},`);
    return t.replace(
      "\ntype Db =",
      `${rowTypes}\nimport { assertSettled } from "../platform/gate";\n\nconst loadedRow = (...from: Parameters<typeof ${A}.${make}>): Loaded${A} =>\n  ${A}.${make}(...from) as unknown as Loaded${A};\n\ntype Db =`,
    );
  });
  edit(f.repositoryPorts, (t0) => {
    const at = t0.indexOf(`export interface ${A}RepositoryPort`);
    const end = t0.indexOf("\n}", at);
    let own = swap(
      t0.slice(at, end),
      `save(aggregate: ${A}`,
      `insert(row: New${A}): Promise<void>;\n  save(row: Loaded${A}`,
    );
    own = own.replace(/delete\(id: [\w.]+\)/, `remove(row: Removable${A})`);
    const t = (t0.slice(0, at) + own + t0.slice(end)).replace(
      new RegExp(typePosition, "g"),
      `Loaded${A}`,
    );
    return t.replace(`import type { ${A} } from "./${lowerFirst(A)}";`, rowTypes);
  });
  edit(f.aggregateWire(A), (t) =>
    t
      .replace(new RegExp(`\\(root: ${A}(?=[,)])`, "g"), `(root: Loaded${A} | New${A}`)
      .replace(
        new RegExp(`^import type \\{([^}]*)\\} from "\\./${lowerFirst(A)}";`, "m"),
        (_l, names: string) => {
          const rest = names
            .split(",")
            .map((x) => x.trim())
            .filter((x) => x && x !== A);
          const own = `import type { Loaded${A}, New${A} } from "${gates}";`;
          return rest.length
            ? `${own}\nimport type { ${rest.join(", ")} } from "./${lowerFirst(A)}";`
            : own;
        },
      ),
  );
  // An event-sourced create's gate leaves the creation fold for `new<Agg>`.
  if (agg.persistedAs === "eventLog")
    edit(f.aggregate(A), (t) => {
      const at = t.indexOf("private _init(");
      const end = t.indexOf("\n  }", at);
      return `${t.slice(0, at)}${t.slice(at, end).replace(/^\s*if .*throw new ForbiddenError.*\n/gm, "")}${t.slice(end)}`;
    });

  const others = new Set(
    ctx.aggregates.filter((a) => a !== agg).flatMap((a) => publicOps(a).map(method)),
  );
  const ownNames = new Set(
    publicOps(agg)
      .map(method)
      .filter((m) => !others.has(m)),
  );
  for (const [path, text] of [...out]) {
    if (path.endsWith("-handler-impl.ts") || !path.endsWith(".ts")) continue;
    if (path === f.repository(A) || path === f.aggregate(A) || path === gatesPath) continue;
    if (!text.includes(`new ${A}Repository(`)) continue;
    const from = path.startsWith(`${f.dir}/`) ? gates : `../${f.dir}/${lowerFirst(A)}.gates`;
    out.set(path, rewriteCallers(text, agg, from, ownNames));
  }
}

/** Top-level comma split of an argument list. */
function splitArgs(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if ("([{".includes(s[i]!)) depth++;
    else if (")]}".includes(s[i]!)) depth--;
    else if (s[i] === "," && depth === 0) {
      out.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = s.slice(start).trim();
  return last ? [...out, last] : out;
}

function lastIndex(xs: readonly string[], is: (x: string) => boolean): number {
  let at = -1;
  xs.forEach((x, i) => {
    if (is(x)) at = i;
  });
  return at;
}

interface Act {
  readonly pad: string;
  /** What the call is called, its gates, and its call text after the rewrite. */
  readonly name: string;
  readonly gates: Gates;
  readonly mayArgs: string[];
  readonly call: (onAllowed: string | undefined) => string;
}

function rewriteCallers(
  text: string,
  agg: EnrichedAggregateIR,
  gatesModule: string,
  /** Operation names no other aggregate of the context has. */
  ownNames: ReadonlySet<string>,
): string {
  const A = agg.name;
  // A workflow stages its deletes until it commits: the gate is judged at the
  // statement, and what it returns is removed later.
  const staged = `staged${A}`;
  let stagedRemove = (_gone: string): string => "";
  const src = text
    .replace(
      new RegExp(
        `^( *)(\\w+)\\.push\\(async \\(tx\\) => \\{\\n *await new ${A}Repository\\(tx, (\\w+)\\)\\.delete\\((\\w+)\\.id\\);\\n *\\}\\);$`,
        "gm",
      ),
      (_m, pad, list, events, row) => {
        stagedRemove = (gone) =>
          `${list}.push((tx) => new ${A}Repository(tx, ${events}).remove(${gone}));`;
        return `${pad}await ${staged}.delete(${row}.id);`;
      },
    )
    .split("\n");
  const imports = new Set<string>();
  /** The handle a repository local was built over, and the rows it loaded. */
  const handles = new Map<string, string>();
  const rows = new Map<string, string>();

  const actAt = (line: string): Act | undefined => {
    const del = /^(\s*)await (\w+)\.delete\((\w+)\.id\);$/.exec(line);
    if (del && (handles.has(del[2]!) || del[2] === staged)) {
      const gates = destroyGates(agg);
      const all = [...gates.early, ...gates.late];
      const asks = queries(all);
      return {
        pad: del[1]!,
        name: "destroy",
        gates,
        mayArgs: [],
        call: (cb) => {
          const gone = `${asks ? "await " : ""}destroy${A}(${[...(all.some(usesUser) ? ["caller"] : []), ...(asks ? [handles.get(del[2]!) ?? "db"] : []), del[3], ...(cb ? [cb] : [])].join(", ")})`;
          return del[2] === staged
            ? `${del[1]}const ${del[3]}Gone = ${gone};\n${del[1]}${stagedRemove(`${del[3]}Gone`)}`
            : `${del[1]}await ${del[2]}.remove(${gone});`;
        },
      };
    }
    for (const op of publicOps(agg)) {
      const m = new RegExp(
        `^(\\s*(?:const \\w+ = |return )?)(\\w+)\\.${method(op)}\\((.*)\\);$`,
      ).exec(line);
      if (!m || !(rows.has(m[2]!) || (ownNames.has(method(op)) && m[2] !== "this"))) continue;
      const gates = gatesOf(op);
      const all = [...gates.early, ...gates.late];
      const async = queries(all);
      const given = splitArgs(m[3]!).slice(0, op.params.length);
      const args = isMergePatchUpdate(op)
        ? [
            `{ ${op.params
              .map((p, i) => {
                const merged = /^\((\S+) === undefined \? \S+ : (\S+)\)$/.exec(given[i]!);
                return `${p.name}: ${merged ? merged[2] : given[i]}`;
              })
              .join(", ")} }`,
          ]
        : given;
      const user = all.some(usesUser) || operationBodyUsesCurrentUser(op);
      return {
        pad: /^\s*/.exec(line)![0],
        name: op.name,
        gates,
        mayArgs: gates.early.some(gateReadsParam) ? given : [],
        call: (cb) =>
          `${m[1]}${async ? "await " : ""}${runName(op.name, A)}(${[...(user ? ["caller"] : []), ...(async ? [rows.get(m[2]!) ?? "db"] : []), m[2], ...args, ...(cb ? [cb] : [])].join(", ")});`,
      };
    }
    return undefined;
  };
  const createAt = (line: string) =>
    new RegExp(`^(\\s*)const (\\w+) = ${A}\\.create\\((.*)\\);$`).exec(line);
  const sources = new Set(
    [
      ...publicOps(agg).flatMap(operationGates),
      ...lifecycleGates(createOf(agg)),
      ...lifecycleGates(canonicalDestroy(agg)),
    ].map((g) => JSON.stringify(`Forbidden: ${g.source}`)),
  );
  const isGate = (line: string): boolean => {
    const m = /^\s*if \(.*\) throw new ForbiddenError\((.*)\);$/.exec(line);
    return m !== null && sources.has(m[1]!);
  };
  const note = (line: string): void => {
    const repo = new RegExp(`const (\\w+) = (?:ownCopies\\()?new ${A}Repository\\((\\w+),`).exec(
      line,
    );
    if (repo) handles.set(repo[1]!, repo[2]!);
    const load = /const (\w+) = await (\w+)\.(?:getById|findById)\(/.exec(line);
    if (load && handles.has(load[2]!)) rows.set(load[1]!, handles.get(load[2]!)!);
  };

  const out: string[] = [];
  const fresh = new Set<string>();
  const emitAct = (act: Act, cb: string | undefined): void => {
    imports.add(runName(act.name, A));
    out.push(act.call(cb));
  };
  for (let i = 0; i < src.length; i++) {
    const line = src[i]!;
    if (/^export |^async function |^ {2}app\.openapi\(/.test(line)) {
      fresh.clear();
      rows.clear();
      handles.clear();
    }
    note(line);
    if (/^\s*const currentUser = /.test(line)) {
      out.push(line);
      if (!/const caller = /.test(src[i + 1] ?? "")) {
        const pad = /^\s*/.exec(line)![0];
        out.push(
          line.includes("systemPrincipal()")
            ? `${pad}const caller = reactionScope<${USER}>(currentUser, null, "a reaction");`
            : `${pad}const caller = principalScope<${USER}>(currentUser, null);`,
        );
      }
      continue;
    }
    if (/^\s*currentUser,$/.test(line)) {
      out.push(line.replace("currentUser", "caller"));
      continue;
    }
    if (isGate(line)) {
      // Everything from the first gate to the act it guards.
      const between: string[] = [];
      let j = i;
      let act: Act | undefined;
      for (; j < src.length; j++) {
        note(src[j]!);
        act = actAt(src[j]!);
        if (act || createAt(src[j]!) || /^\}/.test(src[j]!) || /^ {2}app\./.test(src[j]!)) break;
        if (!isGate(src[j]!)) between.push(src[j]!);
      }
      if (!act) {
        if (!createAt(src[j] ?? "")) {
          // The same gate text on another aggregate, or on a read.
          out.push(line);
          continue;
        }
        out.push(...between);
        i = j - 1; // the create is rewritten on its own line
        continue;
      }
      const loadAt = lastIndex(between, (l) => /await \w+\.(getById|findById)\(/.test(l));
      if (loadAt >= 0 && act.gates.early.length > 0) {
        const name = mayName(act.name, A);
        imports.add(name);
        const asks = queries(act.gates.early);
        out.push(
          `${/^\s*/.exec(line)![0]}${asks ? "await " : ""}${name}(${[...(act.gates.early.some(usesUser) ? ["caller"] : []), ...(asks ? [[...handles.values()][0] ?? "db"] : []), ...act.mayArgs].join(", ")});`,
        );
      }
      out.push(...between.slice(0, loadAt + 1));
      const rest = between.slice(loadAt + 1);
      // What the entry still reads after the act (an audit's copy of the row
      // as it was) is taken before it.
      const end = src.findIndex((l, at) => at > j && /^(\}| {2}\);)/.test(l));
      const later = src.slice(j + 1, end < 0 ? undefined : end).join("\n");
      for (let k = 0; k < rest.length; ) {
        const name = /^\s*const (\w+) = /.exec(rest[k]!)?.[1];
        if (name && new RegExp(`\\b${name}\\b`).test(later)) out.push(rest.splice(k, 1)[0]!);
        else k++;
      }
      const opensTry = rest.at(-1)?.trim() === "try {" ? [rest.pop()!] : [];
      if (act.gates.late.length > 0 && rest.length > 0) {
        out.push(...opensTry);
        emitAct(act, [`() => {`, ...rest.map((l) => `  ${l}`), `${act.pad}}`].join("\n"));
      } else {
        out.push(...rest, ...opensTry);
        emitAct(act, undefined);
      }
      i = j;
      continue;
    }
    const create = createAt(line);
    if (create) {
      const gates = lifecycleGates(createOf(agg));
      imports.add(`new${A}`);
      fresh.add(create[2]!);
      const repo = [...handles.values()][0]!;
      rows.set(create[2]!, repo);
      const back = out.slice(lastIndex(out, (l) => /^\S/.test(l)));
      // An event-sourced create carries no gate today, so its entry was given
      // no principal; the builder has to pass one.
      if (gates.length && !back.some((l) => /const caller = /.test(l)))
        out.push(`${create[1]}const caller = principalScope<${USER}>(requireCurrentUser(), null);`);
      const async = queries(gates);
      out.push(
        `${create[1]}const ${create[2]} = ${async ? "await " : ""}new${A}(${[...(gates.length ? ["caller"] : []), ...(async ? [repo] : []), create[3]].join(", ")});`,
      );
      continue;
    }
    const seed = new RegExp(`^(\\s*await \\w+)\\.save\\(${A}\\.create\\((.*)\\)\\);$`).exec(line);
    if (seed) {
      const gates = lifecycleGates(createOf(agg));
      imports.add(`new${A}`);
      const caller = `reactionScope<${USER}>({ isSystem: true } as ${USER}, null, "seed")`;
      out.push(
        `${seed[1]}.insert(${queries(gates) ? "await " : ""}new${A}(${[...(gates.length ? [caller] : []), ...(queries(gates) ? ["db"] : []), seed[2]].join(", ")}));`,
      );
      continue;
    }
    const act = actAt(line);
    if (act) {
      emitAct(act, undefined);
      continue;
    }
    const save = /^(.*)\.save\((\w+)\);$/.exec(line);
    if (save && fresh.has(save[2]!)) {
      out.push(`${save[1]}.insert(${save[2]});`);
      continue;
    }
    out.push(
      line.replace(new RegExp(`\\(row\\): row is ${A} => row instanceof ${A}`), () => {
        imports.add(`is${A}`);
        return `is${A}`;
      }),
    );
  }

  const flat = out.join("\n").split("\n");
  let next = flat.join("\n");
  const count = (n: string): number => next.match(new RegExp(`\\b${n}\\b`, "g"))?.length ?? 0;
  const names = [
    ...[...imports].sort(),
    ...(next.includes(`Loaded${A}`) ? [`type Loaded${A}`] : []),
  ];
  const has = (n: string, spec: string): boolean =>
    new RegExp(`import \\{[^}]*\\b${n}\\b[^}]*\\} from "${spec}"`).test(next);
  const added = [
    ...(names.length ? [`import { ${names.join(", ")} } from "${gatesModule}";`] : []),
    ...["principalScope", "reactionScope"]
      .filter((n) => flat.some((l) => l.includes(`${n}<${USER}>`)) && !has(n, "../platform/store"))
      .map((n) => `import { ${n} } from "../platform/store";`),
    ...(next.includes("(requireCurrentUser()") &&
    !has("requireCurrentUser", "../platform/auth/middleware")
      ? [`import { requireCurrentUser } from "../platform/auth/middleware";`]
      : []),
  ];
  if (count("ForbiddenError") === 1) next = next.replace(/^\s*ForbiddenError,\n/m, "");
  next = next.replace(new RegExp(`^import \\{ ${A} \\} from .*\\n`, "m"), (l) => {
    const code = next.replace(l, "").replace(/"(?:[^"\\]|\\.)*"|`[^`]*`|\/\/.*/g, '""');
    return new RegExp(`\\b${A}\\b`).test(code) ? l : "";
  });
  const at = next.indexOf("import ");
  return `${next.slice(0, at)}${added.join("\n")}${added.length ? "\n" : ""}${next.slice(at)}`;
}

/** The modules that start a body, and so may say who it runs for. */
const ENTRY =
  /^(host\/(workflows|scheduler|seed|app)|platform\/auth\/middleware|.*\/dispatch|.*(^|[/.])routes)\.ts$/;
const CALLER_MAKERS = ["principalScope", "reactionScope"];

/** What would make (b) only a type veil, as `file: what`: a module that names
 *  an aggregate's class at run time, or makes a caller, without being one of
 *  the kinds that may.  Hand-written files are read like generated ones. */
export function refusedImports(
  files: ReadonlyMap<string, string>,
  ctx: EnrichedBoundedContextIR,
): string[] {
  const f = contextFiles(ctx.name);
  const out: string[] = [];
  for (const [path, text] of files) {
    if (!path.endsWith(".ts") || path.endsWith(".test.ts")) continue;
    for (const m of text.matchAll(
      /^(?:import|export)\s+(type\s+)?([^;"]*?)\s+from\s+"(\.[^"]+)"/gm,
    )) {
      if (m[1]) continue;
      const target = new URL(`${m[3]}.ts`, `http://x/${path}`).pathname.slice(1);
      const whole = !m[2]!.includes("{");
      const names = m[2]!
        .replace(/[{}]/g, "")
        .split(",")
        .map((n) => n.trim())
        .filter((n) => n && !n.startsWith("type "))
        .map((n) => n.split(/\s+as\s+/)[0]!);
      for (const agg of ctx.aggregates) {
        const own = [f.repository(agg.name), `${f.dir}/${lowerFirst(agg.name)}.gates.ts`];
        if (
          target === f.aggregate(agg.name) &&
          !own.includes(path) &&
          (whole || names.includes(agg.name))
        )
          out.push(`${path}: imports the class ${agg.name}`);
      }
      if (target === "platform/store.ts" && !ENTRY.test(path) && !path.endsWith(".store.ts"))
        for (const n of CALLER_MAKERS)
          if (whole || names.includes(n)) out.push(`${path}: makes a caller with ${n}`);
    }
  }
  return out;
}
