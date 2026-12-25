// How a handler's body acts on an aggregate's rows: through the functions of the
// aggregate's gates module, never on the row itself.
//
//   const work = ambientWork(tx, __deferred);
//   const order = await orders.getById(cmd.id);
//   const changedOrder = await shipOrder(work, order, cmd.carrier);
//   await orders.save(changedOrder);
//
// A row a function returned is what a save takes, so each save names the last act it
// persists (`announcementPlan`).  An act in a block that the save stands outside of
// leaves its row in a variable declared ahead of the body.

import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsNamed } from "../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import {
  destroyGates,
  destroyPauses,
  gateNames,
  operationRungs,
  pausesBeforeAct,
  sentFlag,
} from "../../../generator/typescript/gates-builder.js";
import { aggregateGatesModule } from "../../../generator/typescript/layout.js";
import { openOnWork, repositoryRef } from "../../../generator/typescript/open-repository.js";
import { handedRepoRef } from "../../../generator/typescript/repository-port-builder.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import {
  type AnnouncementPlan,
  type AnnouncingSave,
  announcementPlan,
} from "../../../ir/plan/after-save.js";
import type { HoistedGate } from "../../../ir/plan/gate-ladder.js";
import { lookupOp } from "../../../ir/plan/operation-lookup.js";
import { mergePatchArgs } from "../../../ir/plan/request-slot.js";
import { namesBound } from "../../../ir/plan/workflow-names.js";
import type { SaveEntry } from "../../../ir/plan/workflow-saves.js";
import type { BoundedContextIR, ExprIR, WorkflowStmtIR } from "../../../ir/types/loom-ir.js";
import { isMergePatchUpdate } from "../../../ir/util/merge-patch.js";
import type { RequiresStmtIR } from "../../../ir/util/op-gates.js";
import { walkWorkflowStmtsDeep } from "../../../ir/util/walk.js";
import { upperFirst } from "../../../util/naming.js";

const N = DOMAIN_NAMES.ts;

type Create = Extract<WorkflowStmtIR, { kind: "factory-let" }>;
type Call = Extract<WorkflowStmtIR, { kind: "op-call" }>;
type Remove = Extract<WorkflowStmtIR, { kind: "repo-delete" }>;

/** What the body around the acts knows. */
export interface ActEnv {
  readonly ctx: BoundedContextIR;
  readonly statements: readonly WorkflowStmtIR[];
  readonly saves: readonly SaveEntry[];
  readonly params: readonly { readonly name: string }[];
  /** The handle and the dispatcher the body's repositories are opened over. */
  readonly handle: string;
  readonly events: string;
  readonly handleOf: (repoName: string) => string;
  /** The version check of the row that statement `loadIndex` loads: it runs between
   *  the gates of the act on that row and the act. */
  readonly versionCheck?: {
    readonly loadIndex: number;
    readonly lines: (pad: string) => string[];
  };
}

/** What a hoisted gate judges beside the row: the arguments it reads, by parameter, and
 *  the request field whose presence makes a masked one count. */
export interface GateArgs {
  readonly params: ReadonlyMap<string, string>;
  readonly present?: string;
}

export interface BodyActs {
  readonly plan: AnnouncementPlan;
  /** The body's `work`, and its repositories opened on it. */
  open(repos: readonly { aggName: string; repoName: string }[], indent: string): string[];
  /** The body's `work` when it asks for one and opens no repository. */
  ownWork(indent: string): string[];
  /** Declared ahead of the body.  Ask once the body is rendered. */
  declarations(indent: string): string[];
  /** The gates of later calls that run next to the load `at`, before or after it, each
   *  rung through its `may…` function.  Those of an act that directly follows its load
   *  are left to it.  With a statement in between they run here: the caller is refused
   *  before that statement is judged, and the statement stays where it proves what the
   *  act's arguments read (`precondition x.addr != null  x.tag(x.addr.city)`). */
  gatesAtLoad(
    hoisted: readonly HoistedGate[],
    after: boolean,
    argsOf: (h: HoistedGate) => GateArgs,
    indent: string,
  ): string[];
  /** The version check runs in an act, so the load is not followed by it. */
  readonly checksVersionInAct: boolean;
  create(st: Create, input: string, indent: string): string[];
  call(st: Call, args: readonly string[], indent: string): string[];
  remove(st: Remove, row: string, indent: string): string[];
  /** The save `entry` with what `at` says it persists. */
  save(entry: SaveEntry, at: AnnouncingSave | undefined, indent: string): string[];
}

export function bodyActs(env: ActEnv): BodyActs {
  const { ctx, statements } = env;
  const plan = announcementPlan(statements, env.saves);
  const taken = new Set(
    [...namesBound([statements]), ...env.params.map((p) => p.name)].map((n) => N.binding(n)),
  );
  for (const r of ctx.repositories) taken.add(env.handleOf(r.name));
  const free = (name: string): string => {
    let n = name;
    for (let i = 2; taken.has(n); i++) n = `${name}${i}`;
    taken.add(n);
    return n;
  };
  const work = free("work");
  // A body that opens no repository may still ask a gate.
  let declared = false;
  let used = false;
  const workLine = (indent: string): string => {
    declared = true;
    return `${indent}const ${work} = ${T.ambientWork}(${env.handle}, ${env.events});`;
  };
  const theWork = (): string => {
    used = true;
    return work;
  };

  const aggregate = (name: string) => {
    const agg = ctx.aggregates.find((a) => a.name === name);
    if (!agg) throw new Error(`internal: a body acts on '${name}', which its context lacks`);
    return agg;
  };
  const names = (agg: string) => gateNames(aggregate(agg), ctx);
  const fn = (agg: string, name: string): string => ref(tsNamed(aggregateGatesModule(agg), name));
  const type = (agg: string, name: string): string =>
    refType(tsNamed(aggregateGatesModule(agg), name));

  const creates = new Map<string, Create>();
  const calls: Call[] = [];
  for (const top of statements)
    walkWorkflowStmtsDeep(top, (s) => {
      if (s.kind === "factory-let") creates.set(s.name, s);
      if (s.kind === "op-call") calls.push(s);
    });
  /** Whether the save `at` is the one that first stores the created row `name`. */
  const inserts = (at: AnnouncingSave | undefined, name: string): boolean => {
    const create = creates.get(name);
    return create !== undefined && (at === undefined || at.writes.includes(create));
  };

  /** The variable that holds the row an act returned, for the acts a save names: the
   *  last one it persists.  When that one stands in a block the save is outside of, it
   *  may not have run, so all of the save's acts share a variable declared ahead. */
  const results = new Map<Call, string>();
  const shared = new Map<AnnouncingSave, { name: string; type: string }>();
  for (const at of new Set(calls.flatMap((st) => plan.savesOf(st)))) {
    const acts = at.writes.filter((w): w is Call => w.kind === "op-call");
    const last = acts.at(-1);
    if (last === undefined) continue;
    const name = free(`changed${upperFirst(N.binding(last.target))}`);
    if (at.lastRan) {
      results.set(last, name);
      continue;
    }
    const n = names(last.aggName);
    shared.set(at, {
      name,
      type: type(last.aggName, inserts(at, last.target) ? n.fresh : n.changed),
    });
    for (const st of acts) results.set(st, name);
  }
  /** A created row that is stored and then changed again: acts after its insert take
   *  the stored one. */
  const stored = new Map<string, string>();
  for (const st of calls)
    if (creates.has(st.target) && plan.savesOf(st).some((s) => !inserts(s, st.target)))
      if (!stored.has(st.target))
        stored.set(st.target, free(`stored${upperFirst(N.binding(st.target))}`));
  const rowOf = (st: Call): string => {
    const later = plan.savesOf(st).some((s) => !inserts(s, st.target));
    return (later ? stored.get(st.target) : undefined) ?? N.binding(st.target);
  };

  /** Each top-level act that directly follows the load by id of its row, with the
   *  load's index: it runs its gates and the load's version check itself. */
  const loads = new Map<WorkflowStmtIR, number>();
  statements.forEach((st, c) => {
    const row =
      st.kind === "op-call"
        ? st.target
        : st.kind === "repo-delete" && st.entity.kind === "ref"
          ? st.entity.name
          : undefined;
    const load = statements[c - 1];
    if (row === undefined || !pauses(st)) return;
    if (load?.kind === "repo-let" && load.op === "load" && load.name === row) loads.set(st, c - 1);
  });
  const checksIn =
    env.versionCheck && [...loads].find(([, index]) => index === env.versionCheck!.loadIndex)?.[0];

  function pauses(st: WorkflowStmtIR): boolean {
    if (st.kind === "repo-delete") return destroyPauses(aggregate(st.aggName));
    const op = st.kind === "op-call" ? lookupOp(ctx, st.aggName, st.op) : undefined;
    return op !== undefined && pausesBeforeAct(op);
  }

  /** The `onAllowed` argument of `st`, as lines after an opening text. */
  const act = (
    head: string,
    args: readonly string[],
    st: WorkflowStmtIR,
    tail: string,
    indent: string,
  ): string[] => {
    const inner = `${indent}  `;
    const after = checksIn === st ? env.versionCheck!.lines(inner) : [];
    if (after.length === 0) return [`${indent}${head}(${args.join(", ")})${tail};`];
    const wait = after.some((l) => /\bawait\b/.test(l)) ? "async " : "";
    return [`${indent}${head}(${args.join(", ")}, ${wait}() => {`, ...after, `${indent}})${tail};`];
  };

  return {
    plan,
    checksVersionInAct: checksIn !== undefined,
    open: (repos, indent) =>
      repos.length === 0
        ? []
        : [
            workLine(indent),
            ...repos.map(
              (r) =>
                `${indent}const ${env.handleOf(r.repoName)}: ${handedRepoRef(r.aggName)} = ${openOnWork(repositoryRef(r.aggName), work)};`,
            ),
          ],
    ownWork: (indent) => (used && !declared ? [workLine(indent)] : []),
    declarations: (indent) => [
      ...[...shared.values()].map((v) => `${indent}let ${v.name}: ${v.type} | undefined;`),
    ],

    gatesAtLoad: (hoisted, after, argsOf, indent) => {
      const byCall = new Map<HoistedGate["call"], HoistedGate[]>();
      for (const h of hoisted.filter((x) => !(after && loads.has(x.call))))
        byCall.set(h.call, [...(byCall.get(h.call) ?? []), h]);
      return [...byCall].flatMap(([call, own]) =>
        rungsOfCall(call).flatMap(({ name, gates, row }) => {
          const here = own.filter((h) => gates.includes(h.gate));
          if (here.length === 0) return [];
          const args = new Map<string, string>();
          for (const h of here) {
            const { params, present } = argsOf(h);
            for (const [p, text] of params) args.set(N.field(p), text);
            if (h.gate.maskWriteOf !== undefined && present !== undefined)
              args.set(sentFlag(h.gate.maskWriteOf), `${present} !== undefined`);
          }
          const given = [
            theWork(),
            ...(row ? [row] : []),
            ...(args.size > 0
              ? [`{ ${[...args].map(([k, v]) => (k === v ? k : `${k}: ${v}`)).join(", ")} }`]
              : []),
          ];
          return [`${indent}await ${fn(call.aggName, name)}(${given.join(", ")});`];
        }),
      );
    },

    create: (st, input, indent) => [
      `${indent}const ${N.binding(st.name)} = await ${fn(st.aggName, names(st.aggName).create)}(${theWork()}, ${input});`,
    ],

    call: (st, args, indent) => {
      const op = lookupOp(ctx, st.aggName, st.op)!;
      const own = names(st.aggName).operation.get(st.op)!;
      const patched = mergePatchArgs(ctx, st);
      const passed = isMergePatchUpdate(op)
        ? [
            `{ ${op.params
              .flatMap((p, i) => (patched?.[i]?.unsent ? [] : [`${N.field(p.name)}: ${args[i]}`]))
              .join(", ")} }`,
          ]
        : args;
      const held = results.get(st);
      const isShared = [...shared.values()].some((v) => v.name === held);
      const call = `await ${fn(st.aggName, own.run)}`;
      const given = [theWork(), rowOf(st), ...passed];
      if (op.returnType) {
        const result = st.result ? N.binding(st.result.name) : undefined;
        if (held && isShared) {
          const answer = free("acted");
          return [
            ...act(`const ${answer} = ${call}`, given, st, "", indent),
            `${indent}${held} = ${answer}.row;`,
            ...(result ? [`${indent}const ${result} = ${answer}.result;`] : []),
          ];
        }
        const parts = [
          ...(held ? [`row: ${held}`] : []),
          ...(result ? [result === "result" ? result : `result: ${result}`] : []),
        ];
        const bind = parts.length > 0 ? `const { ${parts.join(", ")} } = ` : "";
        return act(`${bind}${call}`, given, st, "", indent);
      }
      const bind = held ? (isShared ? `${held} = ` : `const ${held} = `) : "";
      return act(`${bind}${call}`, given, st, "", indent);
    },

    remove: (st, row, indent) =>
      act(
        `await ${env.handleOf(st.repoName)}.remove(await ${fn(st.aggName, names(st.aggName).destroy)}`,
        [theWork(), row],
        st,
        ")",
        indent,
      ),

    save: (entry, at, indent) => {
      const repo = env.handleOf(entry.repoName);
      const own = N.binding(entry.name);
      const last = [...(at?.writes ?? [])].reverse().find((w) => w.kind === "op-call");
      const held = last ? results.get(last as Call) : undefined;
      const maybe = at !== undefined && shared.has(at);
      if (inserts(at, entry.name)) {
        const row = held === undefined ? own : maybe ? `${held} ?? ${own}` : held;
        const keep = stored.get(entry.name);
        return [`${indent}${keep ? `const ${keep} = ` : ""}await ${repo}.insert(${row});`];
      }
      if (held === undefined)
        throw new Error(`internal: a body saves '${entry.name}', which no operation changed`);
      return [`${indent}${maybe ? `if (${held}) ` : ""}await ${repo}.save(${held});`];
    },
  };

  /** The functions that hold the gates of `call`, by rung, in ladder order. */
  function rungsOfCall(
    call: HoistedGate["call"],
  ): { name: string; gates: readonly RequiresStmtIR[]; row?: string }[] {
    const n = names(call.aggName);
    if (call.kind === "repo-delete") {
      const { early, late } = destroyGates(aggregate(call.aggName));
      const row = call.entity.kind === "ref" ? N.binding(call.entity.name) : undefined;
      return [
        { name: n.mayDestroy, gates: early },
        { name: n.mayDestroyRow, gates: late, row },
      ];
    }
    const { early, late } = operationRungs(lookupOp(ctx, call.aggName, call.op)!);
    const own = n.operation.get(call.op)!;
    return [
      { name: own.may, gates: early },
      { name: own.mayRow, gates: late, row: N.binding(call.target) },
    ];
  }
}
