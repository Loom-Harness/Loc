// How a handler's body acts on an aggregate's rows: through the functions of the
// aggregate's gates module, never on the row itself.
//
//   const order = await orders.getById(cmd.id);
//   const changedOrder = await shipOrder(work, order, cmd.carrier);
//   await orders.save(changedOrder);
//
// A row a function returned is what a save takes, so each save names the last act it
// persists (`announcementPlan`).  An act in a block that the save stands outside of
// leaves its row in a variable declared ahead of the body.

import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsNamed } from "../../../generator/_imports/ts.js";
import { DOMAIN_NAMES, tsRepoHandle } from "../../../generator/_symbols/plan.js";
import { savesAsRead } from "../../../generator/typescript/child-rows.js";
import {
  destroyGates,
  destroyPauses,
  gateNames,
  operationRungs,
  pausesBeforeAct,
  sentFlag,
} from "../../../generator/typescript/gates-builder.js";
import { aggregateGatesModule } from "../../../generator/typescript/layout.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import {
  type AnnouncementPlan,
  type AnnouncingSave,
  announcementPlan,
} from "../../../ir/plan/after-save.js";
import type { HoistedGate } from "../../../ir/plan/gate-ladder.js";
import { rowsReadByLists } from "../../../ir/plan/list-judged.js";
import { lookupOp } from "../../../ir/plan/operation-lookup.js";
import { mergePatchArgs } from "../../../ir/plan/request-slot.js";
import { firstStored, type PlacedSave } from "../../../ir/plan/save-order.js";
import { namesBound } from "../../../ir/plan/workflow-names.js";
import { LIVE_SAVES } from "../../../ir/plan/workflow-parent-saves.js";
import { nestedSaveScopes, type SaveEntry } from "../../../ir/plan/workflow-saves.js";
import type { BoundedContextIR, WorkflowStmtIR } from "../../../ir/types/loom-ir.js";
import { isMergePatchUpdate } from "../../../ir/util/merge-patch.js";
import type { RequiresStmtIR } from "../../../ir/util/op-gates.js";
import { upperFirst } from "../../../util/naming.js";
import { type BodyStores, bodyStores, WORK } from "./body-frame.js";

const N = DOMAIN_NAMES.ts;

type Create = Extract<WorkflowStmtIR, { kind: "factory-let" }>;
type Call = Extract<WorkflowStmtIR, { kind: "op-call" }>;
type Remove = Extract<WorkflowStmtIR, { kind: "repo-delete" }>;

/** The name `st` binds in the `i`th of its bodies (`nestedSaveScopes`): it hides a row
 *  of the same name there, and only there. */
function boundBy(st: WorkflowStmtIR, i: number): string | undefined {
  if (st.kind === "for-each") return st.var;
  if (st.kind === "if-let") return i === 0 ? st.var : undefined;
  return st.kind === "variant-match" ? st.arms[i]?.binding : undefined;
}

/** The statement `st` when it acts on a row the body holds, and the row's name. */
function actedRow(st: WorkflowStmtIR): { st: Call | Remove; name: string } | undefined {
  if (st.kind === "op-call") return { name: st.target, st };
  return st.kind === "repo-delete" && st.entity.kind === "ref"
    ? { name: st.entity.name, st }
    : undefined;
}

/** What the body around the acts knows. */
export interface ActEnv {
  readonly ctx: BoundedContextIR;
  readonly statements: readonly WorkflowStmtIR[];
  readonly saves: readonly SaveEntry[];
  readonly params: readonly { readonly name: string }[];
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

export interface BodyActs extends BodyStores {
  readonly plan: AnnouncementPlan;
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
  save(entry: SaveEntry, at: AnnouncingSave, indent: string): string[];
  /** The saves of several loaded rows of one type, written together. */
  saveAll(saves: readonly PlacedSave[], indent: string): string[];
}

/** The acts of a body that is only `gates`, on the `work` it is handed. */
export const gateActs = (ctx: BoundedContextIR, gates: readonly WorkflowStmtIR[]): BodyActs =>
  bodyActs({ ctx, statements: gates, saves: [], params: [], handleOf: tsRepoHandle });

export function bodyActs(env: ActEnv): BodyActs {
  const { ctx, statements } = env;
  const plan = announcementPlan(statements, env.saves, LIVE_SAVES);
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
  const work = WORK;
  const stores = bodyStores(env.handleOf, { handed: true });

  const aggregate = (name: string) => {
    const agg = ctx.aggregates.find((a) => a.name === name);
    if (!agg) throw new Error(`internal: a body acts on '${name}', which its context lacks`);
    return agg;
  };
  const names = (agg: string) => gateNames(aggregate(agg), ctx);
  // What the body does to a row whose parts it has read is held to those parts.
  const readByLists = rowsReadByLists(statements, ctx.aggregates);
  const judged = (agg: string, row: string, indent: string): string[] =>
    readByLists.has(row) && savesAsRead(aggregate(agg))
      ? [`${indent}${T.judgedByLists}(${N.binding(row)});`]
      : [];
  const fn = (agg: string, name: string): string => ref(tsNamed(aggregateGatesModule(agg), name));
  const type = (agg: string, name: string): string =>
    refType(tsNamed(aggregateGatesModule(agg), name));

  const calls: Call[] = [];
  /** The create each act's row came from.  Two blocks beside each other may bind one
   *  name to two rows, so a name says which row only inside its statement list. */
  const createOf = new Map<Call | Remove, Create>();
  const collect = (list: readonly WorkflowStmtIR[], outer: ReadonlyMap<string, Create>): void => {
    const visible = new Map(outer);
    for (const st of list) {
      if (st.kind === "factory-let") visible.set(st.name, st);
      if (st.kind === "op-call") calls.push(st);
      const acted = actedRow(st);
      const create = acted && visible.get(acted.name);
      if (create) createOf.set(acted.st, create);
      nestedSaveScopes(st).forEach((nested, i) => {
        const inside = new Map(visible);
        const own = boundBy(st, i);
        if (own !== undefined) inside.delete(own);
        collect(nested.body, inside);
      });
    }
  };
  collect(statements, new Map());
  /** The variable that holds the row an act returned, for the acts a save names: the
   *  last one it persists.  When that one stands in a block the save is outside of, it
   *  may not have run, so all of the save's acts share a variable declared ahead. */
  const results = new Map<Call, string>();
  const shared = new Map<AnnouncingSave, { name: string; type: string }>();
  for (const at of new Set(calls.flatMap((st) => plan.savesOf(st)))) {
    const acts = at.writes.filter((w): w is Call => w.kind === "op-call");
    const last = acts.at(-1);
    if (last === undefined) continue;
    const name = free(`changed${upperFirst(last.target)}`);
    if (at.lastRan) {
      results.set(last, name);
      continue;
    }
    const n = names(last.aggName);
    shared.set(at, {
      name,
      type: type(last.aggName, firstStored(at, last.target) ? n.fresh : n.changed),
    });
    for (const st of acts) results.set(st, name);
  }
  /** A created row that is stored and then changed again or removed: acts after its
   *  insert take the stored one. */
  const stored = new Map<Create, string>();
  const changesStored = (st: Call): boolean =>
    plan.savesOf(st).some((s) => !firstStored(s, st.target));
  for (const st of calls) {
    const create = createOf.get(st);
    if (create && !stored.has(create) && changesStored(st))
      stored.set(create, free(`stored${upperFirst(st.target)}`));
  }
  for (const [st, create] of createOf) {
    if (st.kind === "repo-delete" && !stored.has(create))
      stored.set(create, free(`stored${upperFirst(create.name)}`));
  }
  const rowOf = (st: Call): string => {
    const create = createOf.get(st);
    return (create && changesStored(st) ? stored.get(create) : undefined) ?? N.binding(st.target);
  };

  /** Each top-level act that directly follows the load by id of its row, with the
   *  load's index: it runs its gates and the load's version check itself. */
  const loads = new Map<WorkflowStmtIR, number>();
  statements.forEach((st, c) => {
    const row = actedRow(st)?.name;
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
    ...stores,
    checksVersionInAct: checksIn !== undefined,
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
            work,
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
      `${indent}const ${N.binding(st.name)} = await ${fn(st.aggName, names(st.aggName).create)}(${work}, ${input});`,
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
      const given = [work, rowOf(st), ...passed];
      const decided = judged(st.aggName, st.target, indent);
      if (op.returnType) {
        const result = st.result ? N.binding(st.result.name) : undefined;
        if (held && isShared) {
          const answer = free("acted");
          return [
            ...decided,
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
        return [...decided, ...act(`${bind}${call}`, given, st, "", indent)];
      }
      const bind = held ? (isShared ? `${held} = ` : `const ${held} = `) : "";
      return [...decided, ...act(`${bind}${call}`, given, st, "", indent)];
    },

    remove: (st, row, indent) => [
      ...(st.entity.kind === "ref" ? judged(st.aggName, st.entity.name, indent) : []),
      ...act(
        `await ${env.handleOf(st.repoName)}.remove(await ${fn(st.aggName, names(st.aggName).destroy)}`,
        [work, stored.get(createOf.get(st) as Create) ?? row],
        st,
        ")",
        indent,
      ),
    ],

    // A row whose operation may not have run is `undefined`, and `saveAll` skips it.
    saveAll: (saves, indent) => [
      `${indent}await ${env.handleOf(saves[0]!.save.repoName)}.saveAll([${saves
        .map(({ save, at }) => changedRow(save, heldFor(at)))
        .join(", ")}]);`,
    ],

    save: (entry, at, indent) => {
      const repo = env.handleOf(entry.repoName);
      const own = N.binding(entry.name);
      const held = heldFor(at);
      const maybe = shared.has(at);
      const create = firstStored(at, entry.name);
      if (create) {
        const row = held === undefined ? own : maybe ? `${held} ?? ${own}` : held;
        const keep = stored.get(create);
        return [`${indent}${keep ? `const ${keep} = ` : ""}await ${repo}.insert(${row});`];
      }
      const row = changedRow(entry, held);
      return [`${indent}${maybe ? `if (${row}) ` : ""}await ${repo}.save(${row});`];
    },
  };

  /** The variable that holds the row the last operation `at` persists returned. */
  function heldFor(at: AnnouncingSave): string | undefined {
    const last = [...at.writes].reverse().find((w): w is Call => w.kind === "op-call");
    return last && results.get(last);
  }

  function changedRow(entry: SaveEntry, held: string | undefined): string {
    if (held === undefined)
      throw new Error(`internal: a body saves '${entry.name}', which no operation changed`);
    return held;
  }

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
