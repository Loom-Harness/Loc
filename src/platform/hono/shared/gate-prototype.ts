// PROTOTYPE for #7878 step 9; not wired into `generate system`.
//
// Two ways to make a gated operation impossible to run without its gate:
//
//   proof     `order.ship(mayShipOrder(caller, order), "DHL")` — the domain
//             method takes a value only the gate function can build.
//   function  `shipOrder(caller, order, "DHL")` — a loaded row has no
//             operations; the generated function checks the gate, then runs it.
//
// Both share the create half: `newOrder(caller, input)` checks the create gate
// and builds the row, `insert` takes only that, `save` only a loaded row.
//
// `renderGatesModule` emits the gates from the IR.  `applyGatePrototype` is a
// post-pass over the finished tree: it re-types the repository and rewrites the
// call sites the route, workflow and command builders emitted, so those shared
// builders stay untouched.  It throws on a call shape it does not know.

import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import { renderOperationReturnType } from "../../../generator/typescript/emit/aggregate.js";
import { contextFiles, nodeModuleResolver } from "../../../generator/typescript/layout.js";
import { renderTsExpr, renderTsType } from "../../../generator/typescript/render-expr.js";
import { TsOutputMap } from "../../../generator/typescript/ts-output.js";
import { gateReadsParam, gateReadsRow } from "../../../ir/plan/gate-ladder.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  OperationIR,
} from "../../../ir/types/loom-ir.js";
import { canonicalCreate } from "../../../ir/util/canonical-lifecycle.js";
import {
  lifecycleGates,
  operationBodyUsesCurrentUser,
  operationGates,
  type RequiresStmtIR,
} from "../../../ir/util/op-gates.js";
import { gateForAnyPrincipal } from "../../../ir/util/row-scope.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst, upperFirst } from "../../../util/naming.js";

export type GateSpelling = "proof" | "function";

/** The model-independent half, one file per deployable. */
export const GATE_KIT = `// Auto-generated.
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
/** A row a store loaded: the only kind \`save\` takes. */
export type Loaded<Row> = Row & LoadedMark;
/** A row whose create gate has passed: the only kind \`insert\` takes. */
export type New<Row> = Row & NewMark;
`;

const PROOF_KIT = `
/** A gate that passed.  Only the gates module of an aggregate builds one. */
export abstract class Proof<Row, Op extends string, Args = undefined> {
  private readonly op: Op;
  private readonly row: Row | undefined;
  private readonly args: Args;
  protected constructor(op: Op, row: Row | undefined, args: Args) {
    this.op = op;
    this.row = row;
    this.args = args;
  }
  /** The checked arguments; throws when the gate was checked on another row. */
  on(row: Row): Args {
    if (this.row !== undefined && this.row !== row)
      throw new Error(\`the gate of '\${this.op}' was checked on another row\`);
    return this.args;
  }
}
`;

const method = (op: OperationIR): string => DOMAIN_NAMES.ts.method(lowerFirst(op.name));
const publicOps = (agg: EnrichedAggregateIR): OperationIR[] =>
  agg.operations.filter((o) => o.visibility === "public");
const mayName = (op: OperationIR, agg: { name: string }): string =>
  `may${upperFirst(op.name)}${agg.name}`;
const runName = (op: OperationIR, agg: { name: string }): string =>
  `${lowerFirst(op.name)}${agg.name}`;

/** What a gate list reads, which decides the check function's parameters. */
function reads(op: OperationIR): { row: boolean; params: boolean } {
  const gates = operationGates(op);
  return { row: gates.some(gateReadsRow), params: gates.some(gateReadsParam) };
}

const typedParams = (op: OperationIR): string[] =>
  op.params.map((p) => `${p.name}: ${renderTsType(p.type)}`);

function gateLines(gates: readonly RequiresStmtIR[], thisName: string, pad: string): string[] {
  return gates.map(
    (g) =>
      `${pad}if (!(${renderTsExpr(gateForAnyPrincipal(g.expr), { thisName })})) throw new ForbiddenError(${JSON.stringify(`Forbidden: ${g.source}`)});`,
  );
}

/** `<context>/<agg>.gates.ts`: the only module that runs a gated act. */
export function renderGatesModule(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  spelling: GateSpelling,
): string {
  const A = agg.name;
  const row = lowerFirst(A);
  const body: string[] = [];

  if (spelling === "proof") {
    body.push(
      `export type Loaded${A} = Loaded<${A}>;`,
      `export type New${A} = New<${A}>;`,
      "",
      // Not exported, so nothing outside this file can write `new Checked(…)`.
      `class Checked<Op extends string, Args = undefined> extends Proof<${A}, Op, Args> {`,
      `  constructor(op: Op, row: ${A} | undefined, args: Args) { super(op, row, args); }`,
      `}`,
    );
  } else {
    const writes = [
      ...publicOps(agg).map(method),
      "pullEvents",
      ...(rowVersionMember(agg) ? ["_applyVersion"] : []),
    ];
    body.push(
      `/** ${A} without its operations: what a body holds. */`,
      `type ReadOnly${A} = Omit<${A}, ${writes.map((w) => JSON.stringify(w)).join(" | ")}>;`,
      `export type Loaded${A} = Loaded<ReadOnly${A}>;`,
      `export type New${A} = New<ReadOnly${A}>;`,
      `const writable = (${row}: Loaded${A} | New${A}): ${A} => ${row} as unknown as ${A};`,
    );
  }

  const create = canonicalCreate(agg);
  if (create && agg.persistedAs !== "eventLog") {
    const gates = lifecycleGates(create);
    const paramExpr = (n: string): string => `input.${n}`;
    const checks = gates.map(
      (g) =>
        `    if (!(${renderTsExpr(g.expr, { thisName: "this", paramExpr })})) throw new ForbiddenError(${JSON.stringify(`Forbidden: ${g.source}`)});`,
    );
    body.push(
      "",
      `export function new${A}(${checks.length ? "caller: SignedIn, " : ""}input: Parameters<typeof ${A}.create>[0]): New${A} {`,
      ...(checks.length
        ? [
            // A reaction's create runs no gate until #7742 / #4856.
            `  if (caller.kind === "principal") {`,
            `    const currentUser = caller.user;`,
            ...checks,
            `  }`,
          ]
        : []),
      `  return ${A}.create(input) as unknown as New${A};`,
      `}`,
    );
  }

  for (const op of publicOps(agg)) {
    const gates = operationGates(op);
    const r = reads(op);
    const params = typedParams(op);
    const args = op.params.map((p) => p.name);
    const needsUser = operationBodyUsesCurrentUser(op);
    const checkParams = [
      "caller: SignedIn",
      ...(r.row ? [spelling === "proof" ? `${row}: ${A}` : `${row}: Loaded${A} | New${A}`] : []),
      ...(r.params ? params : []),
    ].join(", ");
    if (spelling === "proof") {
      if (gates.length === 0) continue; // an ungated operation keeps its signature
      const proofArgs = r.params ? `{ ${params.join("; ")} }` : undefined;
      const type = `Checked<${JSON.stringify(op.name)}${proofArgs ? `, ${proofArgs}` : ""}>`;
      body.push(
        "",
        `export type ${upperFirst(mayName(op, agg))} = ${type};`,
        `export function ${mayName(op, agg)}(${checkParams}): ${upperFirst(mayName(op, agg))} {`,
        `  const currentUser = caller.user;`,
        ...gateLines(gates, row, "  "),
        `  return new Checked(${JSON.stringify(op.name)}, ${r.row ? row : "undefined"}, ${r.params ? `{ ${args.join(", ")} }` : "undefined"});`,
        `}`,
      );
      continue;
    }
    if (gates.length > 0) {
      body.push(
        "",
        `/** The gate alone, for an entry that must refuse before it loads or compares versions. */`,
        `export function ${mayName(op, agg)}(${checkParams}): void {`,
        `  const currentUser = caller.user;`,
        ...gateLines(gates, row, "  "),
        `}`,
      );
    }
    const ret = op.returnType ? renderOperationReturnType(op.returnType, ctx) : "void";
    const callArgs = [...args, ...(needsUser ? ["caller.user"] : [])].join(", ");
    body.push(
      "",
      `export function ${runName(op, agg)}(${[
        ...(gates.length > 0 || needsUser ? ["caller: SignedIn"] : []),
        `${row}: Loaded${A} | New${A}`,
        ...params,
      ].join(", ")}): ${ret} {`,
      ...(gates.length > 0
        ? [
            `  ${mayName(op, agg)}(${["caller", ...(r.row ? [row] : []), ...(r.params ? args : [])].join(", ")});`,
          ]
        : []),
      `  ${ret === "void" ? "" : "return "}writable(${row}).${method(op)}(${callArgs});`,
      `}`,
    );
  }

  const text = lines(...body);
  const uses = (n: string): boolean => new RegExp(`\\b${n}\\b`).test(text);
  const vos = [...ctx.valueObjects, ...ctx.enums].map((v) => v.name).filter(uses);
  const kitTypes = ["Loaded", "New", ...(uses("SignedIn") ? ["SignedIn"] : [])].map((t) =>
    spelling === "proof" ? `type ${t}` : t,
  );
  return `${lines(
    "// Auto-generated.",
    uses("Decimal") ? `import Decimal from "decimal.js";` : null,
    uses("ForbiddenError") ? `import { ForbiddenError } from "~/kernel/errors";` : null,
    spelling === "proof"
      ? `import { ${[...kitTypes, "Proof"].join(", ")} } from "~/platform/gate";`
      : `import type { ${kitTypes.join(", ")} } from "~/platform/gate";`,
    uses("Ids") ? `import * as Ids from "~@ids";` : null,
    vos.length ? `import { ${vos.join(", ")} } from "~@value-objects";` : null,
    `import { ${A} } from "~@aggregate/${A}";`,
    "",
    text,
  )}\n`;
}

/** Whether the emitted class carries `_applyVersion`. */
const rowVersionMember = (agg: EnrichedAggregateIR): boolean =>
  agg.fields.some((f) => f.name === "rowVersion" || f.name === "version");

const USER = `import("../platform/auth/user-types").User`;

/** Rewrites one generated deployable (paths without the deployable folder). */
export function applyGatePrototype(
  files: ReadonlyMap<string, string>,
  ctx: EnrichedBoundedContextIR,
  aggName: string,
  spelling: GateSpelling,
): Map<string, string> {
  const agg = ctx.aggregates.find((a) => a.name === aggName)!;
  const f = contextFiles(ctx.name);
  const out = new Map(files);
  const edit = (path: string, change: (text: string) => string): void => {
    const before = out.get(path);
    if (before === undefined) throw new Error(`gate prototype: no ${path}`);
    out.set(path, change(before));
  };
  const swap = (text: string, from: string | RegExp, to: string): string => {
    const next = text.replaceAll(from instanceof RegExp ? new RegExp(from, "g") : from, to);
    if (next === text) throw new Error(`gate prototype: '${from}' not found`);
    return next;
  };

  const gatesPath = `${f.dir}/${lowerFirst(aggName)}.gates.ts`;
  const sink = new TsOutputMap("gate prototype", nodeModuleResolver([ctx]));
  sink.set(gatesPath, renderGatesModule(agg, ctx, spelling));
  out.set(gatesPath, sink.get(gatesPath)!);
  out.set("platform/gate.ts", GATE_KIT + (spelling === "proof" ? PROOF_KIT : ""));

  const gates = `./${lowerFirst(aggName)}.gates`;
  const rowTypes = `import type { Loaded${aggName}, New${aggName} } from "${gates}";`;
  const typePosition = new RegExp(`\\b${aggName}\\b(?= \\| null|\\[\\]|>)`);

  // The repository: what it loads is marked, `save` takes only that, and
  // `insert` only a checked new row.
  edit(f.repository(aggName), (t0) => {
    let t = swap(t0, `${aggName}._rehydrate(`, "loadedRow(");
    t = swap(t, typePosition, `Loaded${aggName}`);
    t = swap(
      t,
      `async save(aggregate: ${aggName}, expectedVersion?: number): Promise<void> {`,
      lines(
        `async insert(row: New${aggName}): Promise<void> {`,
        `    await this.save(row as unknown as Loaded${aggName});`,
        `  }`,
        ``,
        `  async save(row: Loaded${aggName}, expectedVersion?: number): Promise<void> {`,
        `    const aggregate = row as unknown as ${aggName};`,
      ).trimEnd(),
    );
    t = t.replace(`toWire(root: ${aggName})`, `toWire(root: Loaded${aggName})`);
    return t.replace(
      "\ntype Db =",
      `${rowTypes}\n\nconst loadedRow = (state: Parameters<typeof ${aggName}._rehydrate>[0]): Loaded${aggName} =>\n  ${aggName}._rehydrate(state) as unknown as Loaded${aggName};\n\ntype Db =`,
    );
  });
  edit(f.repositoryPorts, (t0) => {
    let t = swap(t0, typePosition, `Loaded${aggName}`);
    t = swap(
      t,
      `save(aggregate: ${aggName}, expectedVersion`,
      `insert(aggregate: New${aggName}): Promise<void>;\n  save(aggregate: Loaded${aggName}, expectedVersion`,
    );
    return t.replace(`import type { ${aggName} } from "./${lowerFirst(aggName)}";`, rowTypes);
  });
  if (spelling === "function") {
    edit(f.aggregateWire(aggName), (t) =>
      swap(t, `(root: ${aggName})`, `(root: Loaded${aggName})`).replace(
        `import type { ${aggName} } from "./${lowerFirst(aggName)}";`,
        `import type { Loaded${aggName} } from "${gates}";`,
      ),
    );
  } else {
    edit(f.aggregate(aggName), (t0) => {
      let t = t0;
      const proofs: string[] = [];
      for (const op of publicOps(agg)) {
        if (operationGates(op).length === 0) continue;
        const r = reads(op);
        const type = upperFirst(mayName(op, agg));
        proofs.push(type);
        const params = typedParams(op).join(", ");
        t = swap(
          t,
          `public ${method(op)}(${params}): void {`,
          `public ${method(op)}(${[`allowed: ${type}`, ...(r.params || !params ? [] : [params])].join(", ")}): void {\n    ${
            r.params ? `const { ${op.params.map((p) => p.name).join(", ")} } = ` : ""
          }allowed.on(this);`,
        );
      }
      return t.replace(
        "\nexport class",
        `import type { ${proofs.join(", ")} } from "${gates}";\n\nexport class`,
      );
    });
  }

  for (const [path, text] of files) {
    if (path.endsWith("-handler-impl.ts") || !path.endsWith(".ts")) continue;
    if (path === f.repository(aggName) || path === f.aggregate(aggName)) continue;
    if (!text.includes(`${aggName}Repository(`)) continue;
    const from = path.startsWith(`${f.dir}/`) ? gates : `../${f.dir}/${lowerFirst(aggName)}.gates`;
    out.set(path, rewriteCallers(text, agg, spelling, from));
  }
  return out;
}

/** The call sites one generated module holds, line by line. */
function rewriteCallers(
  text: string,
  agg: EnrichedAggregateIR,
  spelling: GateSpelling,
  gatesModule: string,
): string {
  const src = text.split("\n");
  const out: string[] = [];
  const imports = new Set<string>();
  const forbidden = /^\s*if \(!\(.*\)\) throw new ForbiddenError\("Forbidden: /;
  const callOf = (line: string) => {
    for (const op of publicOps(agg)) {
      const m = new RegExp(`^(\\s*)(\\w+)\\.${method(op)}\\((.*)\\);$`).exec(line);
      if (m) return { pad: m[1]!, row: m[2]!, args: m[3]!, op };
    }
    return undefined;
  };
  const createOf = (line: string) =>
    new RegExp(`^(\\s*)const (\\w+) = ${agg.name}\\.create\\((.*)\\);$`).exec(line);

  const fresh = new Set<string>();
  let usesCaller = false;
  for (let i = 0; i < src.length; i++) {
    const line = src[i]!;
    if (/^export |^ {2}app\.openapi\(/.test(line)) fresh.clear();
    if (/^\s*const currentUser = /.test(line)) {
      out.push(
        line,
        `${/^\s*/.exec(line)![0]}const caller = principalScope<${USER}>(currentUser, null);`,
      );
      usesCaller = true;
      continue;
    }
    // The wrapper of a hand-written handler hands on the caller, not the user.
    if (/^\s*currentUser,$/.test(line)) {
      out.push(line.replace("currentUser", "caller"));
      continue;
    }
    if (forbidden.test(line)) {
      // The gate of the next aggregate call below it.
      let j = i + 1;
      while (j < src.length && !callOf(src[j]!) && !createOf(src[j]!)) j++;
      const call = callOf(src[j] ?? "");
      if (!call) {
        if (createOf(src[j] ?? "")) continue; // `new<Agg>` checks it
        throw new Error(`gate prototype: a gate with no call below it: ${line.trim()}`);
      }
      const r = reads(call.op);
      const name = mayName(call.op, agg);
      const check = `${name}(${["caller", ...(r.row ? [call.row] : []), ...(r.params ? [call.args] : [])].join(", ")})`;
      if (spelling === "proof") {
        imports.add(name);
        out.push(`${/^\s*/.exec(line)![0]}const allowed = ${check};`);
      } else if (j > i + 1) {
        // Something that refuses (a load, the version check) runs in between.
        imports.add(name);
        out.push(`${/^\s*/.exec(line)![0]}${check};`);
      }
      continue;
    }
    const create = createOf(line);
    if (create) {
      const gated = lifecycleGates(canonicalCreate(agg)).length > 0;
      imports.add(`new${agg.name}`);
      fresh.add(create[2]!);
      out.push(
        `${create[1]}const ${create[2]} = new${agg.name}(${gated ? "caller, " : ""}${create[3]});`,
      );
      continue;
    }
    const call = callOf(line);
    if (call) {
      const gated = operationGates(call.op).length > 0;
      if (spelling === "function") {
        imports.add(runName(call.op, agg));
        out.push(
          `${call.pad}${runName(call.op, agg)}(${[...(gated ? ["caller"] : []), call.row, ...(call.args ? [call.args] : [])].join(", ")});`,
        );
      } else if (gated) {
        const rest = reads(call.op).params || !call.args ? [] : [call.args];
        out.push(`${call.pad}${call.row}.${method(call.op)}(${["allowed", ...rest].join(", ")});`);
      } else out.push(line);
      continue;
    }
    const save = /^(.*)\.save\((\w+)\);$/.exec(line);
    if (save && fresh.has(save[2]!)) {
      out.push(`${save[1]}.insert(${save[2]});`);
      continue;
    }
    // The workflow kit's own-copy view tells rows by their class.
    out.push(
      line.replace(
        new RegExp(`\\(row\\): row is ${agg.name} => row instanceof ${agg.name}`),
        `(row): row is Loaded${agg.name} => row instanceof ${agg.name}`,
      ),
    );
  }
  // A handler that ends up gating nothing needs no caller.
  const isCaller = (l: string): boolean => /^\s*const caller = principalScope</.test(l);
  const kept = out.filter((l, i) => {
    if (!isCaller(l)) return true;
    const rest = out.slice(i + 1);
    const end = rest.findIndex((x) => isCaller(x) || /^export |^ {2}app\.openapi\(/.test(x));
    return (end < 0 ? rest : rest.slice(0, end)).some((x) => /\bcaller\b/.test(x));
  });
  usesCaller = kept.some(isCaller);
  let next = kept.join("\n");
  const types = next.includes(`Loaded${agg.name}`) ? [`type Loaded${agg.name}`] : [];
  const names = [...[...imports].sort(), ...types];
  const added = [
    ...(names.length ? [`import { ${names.join(", ")} } from "${gatesModule}";`] : []),
    ...(usesCaller ? [`import { principalScope } from "../platform/store";`] : []),
  ];
  // Drop what the rewrite left unused.
  const count = (n: string): number => next.match(new RegExp(`\\b${n}\\b`, "g"))?.length ?? 0;
  if (count("ForbiddenError") === 1) next = next.replace(/^\s*ForbiddenError,\n/m, "");
  next = next.replace(new RegExp(`^import \\{ ${agg.name} \\} from .*\\n`, "m"), (l) =>
    count(agg.name) > 1 && new RegExp(`(new|instanceof|=>|: ) ?${agg.name}\\b`).test(next) ? l : "",
  );
  const at = next.indexOf("import ");
  return `${next.slice(0, at)}${added.join("\n")}${added.length ? "\n" : ""}${next.slice(at)}`;
}
