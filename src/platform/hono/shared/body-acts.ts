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
  destroyEntryGates,
  destroyPauses,
  gateNames,
  operationEntryGates,
  pausesBeforeAct,
} from "../../../generator/typescript/gates-builder.js";
import { aggregateGatesModule } from "../../../generator/typescript/layout.js";
import { openOnWork } from "../../../generator/typescript/open-repository.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import {
  type AnnouncementPlan,
  type AnnouncingSave,
  announcementPlan,
} from "../../../ir/plan/after-save.js";
import { gateReadsParam, type HoistedGate } from "../../../ir/plan/gate-ladder.js";
import { lookupOp } from "../../../ir/plan/operation-lookup.js";
import { mergePatchArgs } from "../../../ir/plan/request-slot.js";
import { namesBound } from "../../../ir/plan/workflow-names.js";
import { parentFirstSaves } from "../../../ir/plan/workflow-parent-saves.js";
import { nestedSaveScopes, type SaveEntry } from "../../../ir/plan/workflow-saves.js";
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

export interface BodyActs {
  readonly plan: AnnouncementPlan;
  /** The body's `work`, and its repositories opened on it. */
  open(repos: readonly { aggName: string; repoName: string }[], indent: string): string[];
  /** The body's `work` when it asks for one and opens no repository. */
  ownWork(indent: string): string[];
  /** Declared ahead of the body.  Ask once the body is rendered. */
  declarations(indent: string): string[];
  /** The gates of later calls that run next to the load `at`, before or after it.
   *  Those an act runs itself, with nothing in between, are left to it; `inline`
   *  renders one its function does not hold. */
  gatesAtLoad(
    hoisted: readonly HoistedGate[],
    after: boolean,
    render: (e: ExprIR) => string,
    inline: (h: HoistedGate) => string,
    indent: string,
  ): string[];
  /** The statement stands between a load and the act on its row, and the act runs it
   *  after its gates. */
  runsInAct(st: WorkflowStmtIR): boolean;
  /** The version check runs in an act, so the load is not followed by it. */
  readonly checksVersionInAct: boolean;
  create(st: Create, input: string, indent: string): string[];
  call(st: Call, args: readonly string[], between: Between, indent: string): string[];
  remove(st: Remove, row: string, between: Between, indent: string): string[];
  /** The save `entry` with what `at` says it persists. */
  save(entry: SaveEntry, at: AnnouncingSave | undefined, indent: string): string[];
}

/** Each save of a body with the statement list it stands in and those around it: what
 *  such a list did before the save has run by then. */
function saveLists(
  body: readonly WorkflowStmtIR[],
  saves: readonly SaveEntry[],
  plan: AnnouncementPlan,
): Map<AnnouncingSave, readonly (readonly WorkflowStmtIR[])[]> {
  const out = new Map<AnnouncingSave, readonly (readonly WorkflowStmtIR[])[]>();
  const visit = (
    list: readonly WorkflowStmtIR[],
    owed: readonly SaveEntry[],
    around: readonly (readonly WorkflowStmtIR[])[],
  ): void => {
    const lists = [list, ...around];
    const { before, remaining } = parentFirstSaves(list, owed);
    for (const at of [
      ...[...before.values()].flat().map((e) => plan.early(e)),
      ...remaining.map((e) => plan.atEnd(list, e.name)),
    ])
      if (at) out.set(at, lists);
    for (const st of list)
      for (const scope of nestedSaveScopes(st)) visit(scope.body, scope.saves, lists);
  };
  visit(body, saves, []);
  return out;
}

/** Renders the statements an act runs between its gates and itself. */
type Between = (st: WorkflowStmtIR, indent: string) => string[];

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
  for (const [at, lists] of saveLists(statements, env.saves, plan)) {
    const acts = at.writes.filter((w): w is Call => w.kind === "op-call");
    const last = acts.at(-1);
    if (last === undefined) continue;
    const name = free(`changed${upperFirst(N.binding(last.target))}`);
    if (lists.some((list) => list.includes(last))) {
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

  /** Per top-level act on a row a statement of the body loads by id: what stands
   *  between the two, all of which the act can run after its gates. */
  const between = new Map<WorkflowStmtIR, readonly WorkflowStmtIR[]>();
  const loads = new Map<WorkflowStmtIR, number>();
  statements.forEach((st, c) => {
    const row =
      st.kind === "op-call"
        ? st.target
        : st.kind === "repo-delete" && st.entity.kind === "ref"
          ? st.entity.name
          : undefined;
    if (row === undefined || !pauses(st)) return;
    let l = c - 1;
    while (l >= 0) {
      const s = statements[l]!;
      if (s.kind === "repo-let" && s.name === row) break;
      if (s.kind !== "requires" && s.kind !== "precondition") return;
      l--;
    }
    const load = statements[l];
    if (load?.kind !== "repo-let" || load.op !== "load") return;
    between.set(st, statements.slice(l + 1, c));
    loads.set(st, l);
  });
  const moved = new Set([...between.values()].flat());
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
    render: Between,
    tail: string,
    indent: string,
  ): string[] => {
    const inner = `${indent}  `;
    const after = [
      ...(checksIn === st ? env.versionCheck!.lines(inner) : []),
      ...(between.get(st) ?? []).flatMap((s) => render(s, inner)),
    ];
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
                `${indent}const ${env.handleOf(r.repoName)} = ${openOnWork(`${r.aggName}Repository`, work)};`,
            ),
          ],
    runsInAct: (st) => moved.has(st),
    ownWork: (indent) => (used && !declared ? [workLine(indent)] : []),
    declarations: (indent) => [
      ...[...shared.values()].map((v) => `${indent}let ${v.name}: ${v.type} | undefined;`),
    ],

    gatesAtLoad: (hoisted, after, render, inline, indent) => {
      const byCall = new Map<HoistedGate["call"], RequiresStmtIR[]>();
      for (const h of hoisted.filter((x) => !(after && between.has(x.call))))
        byCall.set(h.call, [...(byCall.get(h.call) ?? []), h.gate]);
      return [...byCall].flatMap(([call, gates]) => {
        const early = callEntryGates(call);
        // A gate of a patch judges merged values, which only the act has.
        const patch =
          call.kind === "op-call" && isMergePatchUpdate(lookupOp(ctx, call.aggName, call.op)!);
        const whole =
          early.gates.length > 0 &&
          !(patch && early.takesParams) &&
          early.gates.every((g) => gates.includes(g));
        const rest = gates.filter((g) => !whole || !early.gates.includes(g));
        return [
          ...(whole
            ? [
                `${indent}await ${fn(call.aggName, early.name)}(${[
                  theWork(),
                  ...(call.kind === "op-call" && early.takesParams ? call.args.map(render) : []),
                ].join(", ")});`,
              ]
            : []),
          ...rest.map((gate) => inline({ gate, call })),
        ];
      });
    },

    create: (st, input, indent) => [
      `${indent}const ${N.binding(st.name)} = await ${fn(st.aggName, names(st.aggName).create)}(${theWork()}, ${input});`,
    ],

    call: (st, args, render, indent) => {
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
            ...act(`const ${answer} = ${call}`, given, st, render, "", indent),
            `${indent}${held} = ${answer}.row;`,
            ...(result ? [`${indent}const ${result} = ${answer}.result;`] : []),
          ];
        }
        const parts = [
          ...(held ? [`row: ${held}`] : []),
          ...(result ? [result === "result" ? result : `result: ${result}`] : []),
        ];
        const bind = parts.length > 0 ? `const { ${parts.join(", ")} } = ` : "";
        return act(`${bind}${call}`, given, st, render, "", indent);
      }
      const bind = held ? (isShared ? `${held} = ` : `const ${held} = `) : "";
      return act(`${bind}${call}`, given, st, render, "", indent);
    },

    remove: (st, row, render, indent) =>
      act(
        `await ${env.handleOf(st.repoName)}.remove(await ${fn(st.aggName, names(st.aggName).destroy)}`,
        [theWork(), row],
        st,
        render,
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

  /** The function that holds the row-independent gates of `call`, and which. */
  function callEntryGates(call: HoistedGate["call"]): {
    name: string;
    gates: readonly RequiresStmtIR[];
    takesParams: boolean;
  } {
    const n = names(call.aggName);
    if (call.kind === "repo-delete")
      return {
        name: n.mayDestroy,
        gates: destroyEntryGates(aggregate(call.aggName)),
        takesParams: false,
      };
    const op = lookupOp(ctx, call.aggName, call.op)!;
    const gates = operationEntryGates(op);
    return {
      name: n.operation.get(call.op)!.may,
      gates,
      takesParams: gates.some(gateReadsParam),
    };
  }
}
