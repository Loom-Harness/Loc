import { OUTBOX_RELAY, WORKFLOW_RUN_SWEEP } from "../../../generator/_channels/delivery-policy.js";
import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { LogEvents } from "../../../generator/_obs/log-events.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import { TS_RUNTIME } from "../../../generator/_symbols/runtime-names/ts.js";
import type { WorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import { authModule } from "../../../generator/typescript/layout.js";
import { renderTsType } from "../../../generator/typescript/render-expr.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { EFFECT_KEY_SEPARATOR } from "../../../ir/plan/effect-key.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { CREATE_HANDLER, type RunStep } from "../../../ir/plan/workflow-run.js";
import {
  STEP_PROBLEM_MEMBER,
  sendEffectStep,
  sendsIn,
  type WorkflowStep,
} from "../../../ir/plan/workflow-steps.js";
import { variantTag } from "../../../ir/stdlib/unions.js";
import type {
  ExprIR,
  FieldIR,
  PayloadIR,
  TypeIR,
  WorkflowStmtIR,
} from "../../../ir/types/loom-ir.js";

// ---------------------------------------------------------------------------
// Workflow `send` and `step` → Hono.
//
// Every decision comes from the plan (`workflowSteps`: a step's mode and
// compensation; `sendPrincipal`: whose `currentUser` the dispatch is given):
//
//   own-commit  the unit runs on a handle no transaction of this body holds.  A
//               lone send is the record's `dispatch<Record>`, which opens and
//               commits its own transaction and announces its events after it.
//               A `step` block opens ONE transaction at `{` and commits it at
//               `}`; each send inside dispatches on that transaction handle
//               with a buffering dispatcher, so the handler's own commit only
//               releases a savepoint and its events go out once the block has
//               committed.
//   joins       the send / block dispatches on the handle and dispatcher the
//               enclosing scope runs on: nothing commits here.
//
// `undo { … }` is a closure pushed on the body's undo stack once its own-commit
// step has committed; the body runs the stack newest first when something
// after it fails.  Its sends run as one transaction of their own.
// ---------------------------------------------------------------------------

export { STEP_PROBLEM_MEMBER };

/** One saved undo input, as an object member keyed by its binding name: a
 *  state field is read off the body's state row. */
function savedInput(i: RunStep["undoInputs"][number]): string {
  const key = DOMAIN_NAMES.ts.binding(i.name);
  return i.source === "state" ? `${key}: state.${i.name}` : key;
}

/** The database handle an undo function and the run helpers take. */
const RUN_DB_TYPE = "NodePgDatabase<typeof schema>";
/** The principal an undo function's sends are checked against. */
const RUN_USER_TYPE = `import("${authModule("user-types")}").User`;

/** The record a send dispatches to: its declared fields and whether its
 *  `dispatch<Record>` takes the caller's user. */
export interface SentRecord {
  /** The dispatch module (`~/http/<context>-dispatch`) and its function. */
  readonly module: string;
  readonly fn: string;
  readonly usesUser: boolean;
  readonly fields: readonly FieldIR[];
  /** The database the record's context keeps its state in, on a deployable
   *  with several; absent with one. */
  readonly database?: string;
  /** The TypeScript type of the handler's declared result, with each payload
   *  and error record spelled as its fields (node declares no type for them). */
  readonly resultTs?: string;
}

/** `t` as a TypeScript type in which a `payload` / `error` record is its own
 *  fields, inline: the dispatch answers the record as a plain tagged object. */
export function structuralResultTs(t: TypeIR, records: readonly PayloadIR[]): string {
  const own = (v: TypeIR): string | undefined => {
    if (v.kind !== "entity") return undefined;
    const rec = records.find((r) => r.name === v.name && !r.variants);
    return rec
      ? `{ ${rec.fields.map((f) => `${f.name}: ${structuralResultTs(f.type, records)}`).join("; ")} }`
      : undefined;
  };
  if (t.kind === "union")
    return `(${t.variants
      .map((v) => {
        const tag = JSON.stringify(variantTag(v));
        if (v.kind === "none") return `{ type: "none" }`;
        const inline = own(v);
        if (inline) return `({ type: ${tag} } & ${inline})`;
        if (v.kind === "entity" || v.kind === "valueobject")
          return `({ type: ${tag} } & ${renderTsType(v)})`;
        return `{ type: ${tag}; value: ${renderTsType(v)} }`;
      })
      .join(" | ")})`;
  return own(t) ?? renderTsType(t);
}

/** A handle and the dispatcher that buffers or delivers its events. */
export interface RunScope {
  readonly handle: string;
  readonly events: string;
}

/** How a body that keeps a run (`workflowRun`) records its steps. */
export interface RunRendering {
  /** The in-memory run variable of the body. */
  readonly variable: string;
  /** The recorded steps, by statement. */
  readonly steps: ReadonlyMap<WorkflowStmtIR, RunStep>;
  /** The module function that runs a step's undo, and the hoisted
   *  declarations it is collected into. */
  readonly undoFunction: (step: RunStep) => string;
  readonly hoisted: string[];
  /** The `let` result types a send binds, by binding name. */
  readonly letTypes: Map<string, string>;
}

export interface StepRendering {
  readonly workflow: string;
  /** The step plan of the body being rendered, by statement. */
  readonly plan: ReadonlyMap<WorkflowStmtIR, WorkflowStep>;
  /** The handle and dispatcher the body itself runs on. */
  readonly body: RunScope;
  /** The handle and dispatcher an own-commit unit runs on: not a transaction
   *  of this body. */
  readonly fresh: RunScope;
  readonly usingMikro: boolean;
  /** The body's undo stack variable. */
  readonly undoStack: string;
  /** `<context>.<record>` → the record's dispatch entry. */
  readonly records: ReadonlyMap<string, SentRecord>;
  /** Present when the body keeps a run. */
  readonly run?: RunRendering;
  /** The database the body runs on, on a deployable with several: a send to
   *  a record of another database is an `own-database` send (`sendDelivery`). */
  readonly database?: string;
}

/** True when `sent`, sent from a body running on `database`, is a send to
 *  another database of the deployable (`sendDelivery` → `own-database`; the
 *  validator refuses one that would join a transaction). */
function crossesDatabase(
  sent: SentRecord | undefined,
  database: string | undefined,
): boolean {
  return sent?.database !== undefined && database !== undefined && sent.database !== database;
}

/** The variables a body that sends to another database keys its sends with:
 *  the effect-key base (`EFFECT_KEY_BASES`, rendered by the caller as `base`)
 *  and the position of the next such send. */
export function sendKeyLines(
  statements: readonly WorkflowStmtIR[],
  cx: Pick<StepRendering, "records" | "database">,
  base: string,
  indent: string,
): string[] {
  const crosses = sendsIn(statements).some((s) =>
    crossesDatabase(cx.records.get(`${s.context}.${s.record}`), cx.database),
  );
  return crosses
    ? [`${indent}const __sendBase: string = ${base};`, `${indent}let __sendPosition = 0;`]
    : [];
}

/** `sendOnDatabase`: one send to another database of the deployable, as one
 *  transaction there.  It first claims its effect key in the database's
 *  `sendResult` table: a key already there answers the stored result and runs
 *  nothing; otherwise the handler runs on the transaction and its result is
 *  stored under the key before it commits.  The handler's events go out once
 *  it has committed. */
export function sendOnDatabaseLines(tables: SystemTables): string[] {
  const t = tables.ref("sendResult");
  return [
    `/** Run one send on database \`database\` under its effect key \`key\`, or answer the`,
    ` *  result a run under the same key stored. */`,
    `async function sendOnDatabase<T>(database: ${TT.DatabaseName}, key: string, events: DomainEventDispatcher, send: (tx: NodePgDatabase<typeof schema>, events: DomainEventDispatcher) => Promise<T>): Promise<T> {`,
    `  const deferred = deferredDispatcher(events);`,
    `  const done = await ${T.databaseHandle}(database).transaction(async (tx) => {`,
    `    const claimed = await tx.execute(${T.sql}\`insert into ${t} (key) values (\${key}) on conflict do nothing returning key\`);`,
    `    if (claimed.rows.length === 0) {`,
    `      const stored = await tx.execute(${T.sql}\`select result from ${t} where key = \${key}\`);`,
    `      return { ran: false, result: (stored.rows[0]?.result ?? undefined) as T };`,
    `    }`,
    `    const result = await send(tx as unknown as NodePgDatabase<typeof schema>, deferred);`,
    `    await tx.execute(${T.sql}\`update ${t} set result = \${JSON.stringify(result ?? null)}::jsonb where key = \${key}\`);`,
    `    return { ran: true, result };`,
    `  });`,
    `  if (done.ran) await deferred.flush();`,
    `  return done.result;`,
    `}`,
  ];
}

/** Module-level helpers `runStep` / `runUndos` / `StepFailedError`. */
export function stepHelperLines(): string[] {
  const failed = (step: string, error: string) =>
    renderHonoStoreLogCall("stepFailed", `workflow, step: ${step}, error: ${error}`);
  return [
    `/** A failure inside a workflow step: the failure itself, and the step it happened in. */`,
    `class StepFailedError extends Error {`,
    `  readonly step: string;`,
    `  readonly failure: unknown;`,
    `  constructor(step: string, failure: unknown) {`,
    `    super(failure instanceof Error ? failure.message : String(failure));`,
    `    this.step = step;`,
    `    this.failure = failure;`,
    `  }`,
    `}`,
    ``,
    `/** Run one step.  A step that commits on its own logs \`step_committed\`; a failure is`,
    ` *  logged and rethrown; a failure inside a named step block carries the name of the block. */`,
    `async function runStep<T>(workflow: string, step: string, commits: boolean, named: boolean, run: () => Promise<T>): Promise<T> {`,
    `  try {`,
    `    const result = await run();`,
    `    if (commits) ${renderHonoStoreLogCall("stepCommitted", "workflow, step")}`,
    `    return result;`,
    `  } catch (err) {`,
    `    ${failed("step", "err instanceof Error ? err.message : String(err)")}`,
    `    throw named && !(err instanceof StepFailedError) ? new StepFailedError(step, err) : err;`,
    `  }`,
    `}`,
    ``,
    `/** Run the undos of the committed steps, newest first.  One that fails is logged and stops the rest: an older undo never overtakes a newer one, so the run sweep takes over from there.  True when every undo ran. */`,
    `async function runUndos(workflow: string, undos: { step: string; run: () => Promise<void> }[]): Promise<boolean> {`,
    `  for (const undo of undos.splice(0).reverse()) {`,
    `    try {`,
    `      await undo.run();`,
    `    } catch (err) {`,
    `      ${failed("undo.step", "err instanceof Error ? err.message : String(err)")}`,
    `      return false;`,
    `    }`,
    `  }`,
    `  return true;`,
    `}`,
  ];
}

/** The `send` and `step` leaves of the Hono workflow statement target. */
export function honoStepLeaves(
  cx: StepRendering,
  renderArg: (e: ExprIR) => string,
): Required<Pick<WorkflowStmtTarget, "send" | "step">> {
  const scopes: RunScope[] = [cx.body];
  const hoisted = new Set<string>();
  let seq = 0;
  const current = (): RunScope => scopes[scopes.length - 1]!;
  const txMethod = cx.usingMikro ? "transactional" : "transaction";
  const wf = JSON.stringify(cx.workflow);

  /** The record literal a send builds: its given fields, the declared
   *  default of an omitted one, `null` for an omitted optional one. */
  const recordLiteral = (st: Extract<WorkflowStmtIR, { kind: "send" }>, sent: SentRecord) => {
    const given = new Map(st.fields.map((f) => [f.name, f.value]));
    const parts = sent.fields.flatMap((f) => {
      const v = given.get(f.name);
      if (v) return [`${f.name}: ${renderArg(v)}`];
      if (f.default) return [`${f.name}: ${renderArg(f.default)}`];
      return f.optional || f.type.kind === "optional" ? [`${f.name}: null`] : [];
    });
    return `{ ${parts.join(", ")} }`;
  };

  /** `let` a block's sends bind, hoisted so the statements after the block
   *  (and an `undo` closure) see them. */
  const hoistLets = (body: readonly WorkflowStmtIR[], indent: string): string[] =>
    body.flatMap((s) => {
      if (s.kind !== "send" || !s.result) return [];
      const name = DOMAIN_NAMES.ts.binding(s.result.name);
      hoisted.add(name);
      const resultTs = cx.records.get(`${s.context}.${s.record}`)?.resultTs;
      return [`${indent}let ${name}!: ${resultTs ?? renderTsType(s.result.type)};`];
    });

  /** One transaction on `fresh`: `inner` runs against `{tx, events}`.  With
   *  `record`, the transaction ends by recording the step on the body's run
   *  (`advanceRun`), and the run takes the recorded state once it commits. */
  const ownTransaction = (
    indent: string,
    tag: string,
    inner: (at: string) => string[],
    scopeFor: (s: RunScope) => void,
    record?: string,
  ): string[] => {
    const tx = `__${tag}Tx${seq}`;
    const ev = `__${tag}Events${seq}`;
    const next = `__${tag}Run${seq}`;
    scopeFor({ handle: tx, events: ev });
    const run = cx.run?.variable;
    const lines =
      record !== undefined && run !== undefined
        ? [
            `${indent}const ${ev} = deferredDispatcher(${cx.fresh.events});`,
            `${indent}const ${next} = await ${cx.fresh.handle}.${txMethod}(async (${tx}) => {`,
            ...inner(`${indent}  `),
            `${indent}  return await advanceRun(${tx}, ${run}, ${record});`,
            `${indent}});`,
            `${indent}settleRun(${run}, ${next});`,
            `${indent}await ${ev}.flush();`,
          ]
        : [
            `${indent}const ${ev} = deferredDispatcher(${cx.fresh.events});`,
            `${indent}await ${cx.fresh.handle}.${txMethod}(async (${tx}) => {`,
            ...inner(`${indent}  `),
            `${indent}});`,
            `${indent}await ${ev}.flush();`,
          ];
    scopes.pop();
    return lines;
  };

  /** The step a run records: its name, and the values its undo saves. */
  const recordOf = (rs: RunStep): string => {
    const name = JSON.stringify(rs.name);
    if (rs.compensation !== "undo") return `{ step: ${name} }`;
    const saved = rs.undoInputs.map(savedInput).join(", ");
    return `{ step: ${name}, undo: { ${saved} } }`;
  };

  return {
    send: (st, indent) => {
      const sent = cx.records.get(`${st.context}.${st.record}`);
      if (!sent) {
        throw new Error(
          `workflow send of ${st.context}.${st.record}: the record has no dispatch entry (its one catcher is a workflow create or a paged handler)`,
        );
      }
      const step = cx.plan.get(st);
      const unit = step?.mode === "own-commit" ? cx.fresh : current();
      const dispatch = ref(tsNamed(sent.module, sent.fn));
      const user = sent.usesUser ? ", currentUser" : "";
      const recorded = cx.run?.steps.get(st);
      if (crossesDatabase(sent, cx.database)) {
        // A send to another database commits there by itself, under its
        // effect key (`sendOnDatabase`).  It never joins a transaction of the
        // body: the validator refuses that (`loom.workflow-step-cross-storage`).
        if (step?.mode !== "own-commit" || cx.usingMikro)
          throw new Error(
            `workflow send of ${st.context}.${st.record}: a send to another database runs only as a lone send on drizzle`,
          );
        seq += 1;
        const key = `__sendKey${seq}`;
        const sep = JSON.stringify(
          `${EFFECT_KEY_SEPARATOR}${sendEffectStep(st)}${EFFECT_KEY_SEPARATOR}`,
        );
        const call = `sendOnDatabase(${JSON.stringify(sent.database)}, ${key}, ${cx.fresh.events}, (__tx, __events) => ${dispatch}(__tx, __events, ${recordLiteral(st, sent)}${user}))`;
        const keyLine = `${indent}const ${key} = __sendBase + ${sep} + __sendPosition++;`;
        const resultTs = sent.resultTs ?? (st.result ? renderTsType(st.result.type) : undefined);
        const bind = (value: string): string[] => {
          if (!st.result) return [];
          const name = DOMAIN_NAMES.ts.binding(st.result.name);
          const typed = `${value} as unknown as ${resultTs}`;
          return [
            hoisted.has(name)
              ? `${indent}${name} = ${typed};`
              : `${indent}const ${name} = ${typed};`,
          ];
        };
        if (recorded && cx.run) {
          // The run records the step in its own database once the send has
          // committed; a re-run under the run's key answers the stored result.
          const result = `__sendResult${seq}`;
          const next = `__sendRun${seq}`;
          return [
            keyLine,
            `${indent}let ${result}: unknown;`,
            `${indent}await runStep(${wf}, ${JSON.stringify(step.name)}, true, false, async () => {`,
            `${indent}  ${result} = await ${call};`,
            `${indent}  const ${next} = await ${cx.fresh.handle}.${txMethod}(async (__runTx) => await advanceRun(__runTx, ${cx.run.variable}, ${recordOf(recorded)}));`,
            `${indent}  settleRun(${cx.run.variable}, ${next});`,
            `${indent}});`,
            ...bind(result),
          ];
        }
        const run = `await runStep(${wf}, ${JSON.stringify(step.name)}, true, false, () => ${call})`;
        return st.result ? [keyLine, ...bind(`(${run})`)] : [keyLine, `${indent}${run};`];
      }
      if (step && recorded) {
        // A lone send a run records: its dispatch and the step's record
        // commit in one transaction.
        seq += 1;
        const result = `__sendResult${seq}`;
        const body = ownTransaction(
          `${indent}  `,
          "send",
          (at) => {
            const s = current();
            return [
              `${at}${result} = await ${dispatch}(${s.handle}, ${s.events}, ${recordLiteral(st, sent)}${user});`,
            ];
          },
          (s) => scopes.push(s),
          recordOf(recorded),
        );
        const run = [
          `${indent}let ${result}: unknown;`,
          `${indent}await runStep(${wf}, ${JSON.stringify(step.name)}, true, false, async () => {`,
          ...body,
          `${indent}});`,
        ];
        if (!st.result) return run;
        const name = DOMAIN_NAMES.ts.binding(st.result.name);
        const value = `${result} as unknown as ${sent.resultTs ?? renderTsType(st.result.type)}`;
        return [
          ...run,
          hoisted.has(name) ? `${indent}${name} = ${value};` : `${indent}const ${name} = ${value};`,
        ];
      }
      const call = `${dispatch}(${unit.handle}, ${unit.events}, ${recordLiteral(st, sent)}${user})`;
      // A send outside a block is a step of its own, named after its record.
      const run = step
        ? `await runStep(${wf}, ${JSON.stringify(step.name)}, ${step.mode === "own-commit"}, false, () => ${call})`
        : `await ${call}`;
      if (!st.result) return [`${indent}${run};`];
      const name = DOMAIN_NAMES.ts.binding(st.result.name);
      const value = `(${run}) as unknown as ${sent.resultTs ?? renderTsType(st.result.type)}`;
      return [
        hoisted.has(name) ? `${indent}${name} = ${value};` : `${indent}const ${name} = ${value};`,
      ];
    },

    step: (st, indent, render) => {
      const step = cx.plan.get(st);
      if (!step) throw new Error(`workflow step '${st.name}' has no entry in the step plan`);
      const name = JSON.stringify(st.name);
      const own = step.mode === "own-commit";
      seq += 1;
      const inner = `${indent}  `;
      const out = hoistLets(st.body, indent);
      const recorded = cx.run?.steps.get(st);
      if (own) {
        out.push(
          `${indent}await runStep(${wf}, ${name}, true, true, async () => {`,
          ...ownTransaction(
            inner,
            "step",
            (at) => render(st.body, at),
            (s) => scopes.push(s),
            recorded ? recordOf(recorded) : undefined,
          ),
          `${indent}});`,
        );
        if (
          recorded &&
          cx.run &&
          recorded.compensation === "undo" &&
          st.compensation.kind === "undo"
        ) {
          // The undo is a module function the request and the sweep both run.
          const undo = st.compensation.body;
          seq += 1;
          const fn = cx.run.undoFunction(recorded);
          const inputs = recorded.undoInputs.map(savedInput).join(", ");
          const bodyLines = ownTransaction(
            "  ",
            "undo",
            (at) => render(undo, at),
            (s) => scopes.push(s),
          );
          // The undo leaves the run in its own transaction: the step's
          // record goes with it.
          const txIdx = bodyLines.findIndex((l) => l.includes(`.${txMethod}(async (`));
          const close = bodyLines.findIndex((l, i) => i > txIdx && l === "  });");
          const tx = /async \((\w+)\)/.exec(bodyLines[txIdx]!)![1]!;
          const withRetreat = [
            ...bodyLines.slice(0, txIdx),
            bodyLines[txIdx]!.replace("await ", "const __next = await "),
            ...bodyLines.slice(txIdx + 1, close),
            `    return await retreatRun(${tx}, run, ${JSON.stringify(recorded.name)});`,
            bodyLines[close]!,
            `  settleRun(run, __next);`,
            ...bodyLines.slice(close + 1),
          ];
          const userParam = withRetreat.some((l) => /\bcurrentUser\b/.test(l));
          const types = recorded.undoInputs
            .map(
              (i) =>
                `${DOMAIN_NAMES.ts.binding(i.name)}: ${cx.run!.letTypes.get(i.name) ?? renderTsType(i.type)}`,
            )
            .join("; ");
          const names = recorded.undoInputs.map((i) => DOMAIN_NAMES.ts.binding(i.name));
          const stateNames = recorded.undoInputs.filter((i) => i.source === "state");
          cx.run.hoisted.push(
            `/** The undo of ${cx.workflow}'s step '${recorded.name}': the request runs it after a failure, the run sweep after a crash. */`,
            `async function ${fn}(db: ${RUN_DB_TYPE}, events: DomainEventDispatcher, run: WorkflowRun, inputs: { ${types} }${userParam ? `, currentUser: ${RUN_USER_TYPE}` : ""}): Promise<void> {`,
            ...(names.length > 0 ? [`  const { ${names.join(", ")} } = inputs;`] : []),
            ...(stateNames.length > 0
              ? [
                  `  const state = { ${stateNames.map((i) => `${i.name}: ${DOMAIN_NAMES.ts.binding(i.name)}`).join(", ")} };`,
                ]
              : []),
            ...withRetreat,
            `}`,
            ``,
          );
          out.push(
            `${indent}${cx.undoStack}.push({ step: ${name}, run: () => ${fn}(db, events, ${cx.run.variable}, { ${inputs} }${userParam ? ", currentUser" : ""}) });`,
          );
          return out;
        }
        if (step.compensation === "undo" && st.compensation.kind === "undo") {
          const undo = st.compensation.body;
          seq += 1;
          out.push(
            `${indent}${cx.undoStack}.push({ step: ${name}, run: async () => {`,
            ...ownTransaction(
              inner,
              "undo",
              (at) => render(undo, at),
              (s) => scopes.push(s),
            ),
            `${indent}} });`,
          );
        }
        return out;
      }
      out.push(
        `${indent}await runStep(${wf}, ${name}, false, true, async () => {`,
        ...render(st.body, inner),
        `${indent}});`,
      );
      return out;
    },
  };
}

/** One undo the sweep can run: the workflow, the step, and how the saved
 *  inputs are read back (`input` → the typed value). */
export interface RunUndoEntry {
  readonly workflow: string;
  readonly step: string;
  readonly fn: string;
  readonly inputs: readonly { readonly name: string; readonly revive: (json: string) => string }[];
  readonly usesUser: boolean;
}

/** One reactor run the sweep can resume: the workflow, the run's handler, the
 *  reactor's resume function and how each saved value is read back. */
export interface RunResumeEntry {
  readonly workflow: string;
  readonly handler: string;
  readonly fn: string;
  readonly values: readonly { readonly name: string; readonly revive: (json: string) => string }[];
}

/** The module helpers of a file whose workflows keep runs: the in-memory run,
 *  its recording (`advanceRun` / `retreatRun` / `finishRun` / `releaseRun`,
 *  every write a compare-and-set on `seq` and the lease), the undo registry and
 *  `startRunSweep`. */
export function runHelperLines(opts: {
  /** Where the deployable keeps its system tables. */
  readonly systemTables: SystemTables;
  readonly carriesOrigin: boolean;
  readonly undos: readonly RunUndoEntry[];
  readonly resumes: readonly RunResumeEntry[];
  /** The file declares \`StepFailedError\` (it holds a send or a step). */
  readonly stepErrors: boolean;
  readonly claimSql: string;
  readonly status: Readonly<Record<string, string>>;
}): string[] {
  const t = `schema.${TS_RUNTIME.workflowRunTable}`;
  const st = opts.status;
  const log = (key: "runUndone" | "runUndoFailed" | "runParked", fields: string) =>
    `baseLogger.${LogEvents[key].level}({ event: "${LogEvents[key].event}", ${fields} });`;
  const byWorkflow = new Map<string, RunUndoEntry[]>();
  for (const u of opts.undos)
    byWorkflow.set(u.workflow, [...(byWorkflow.get(u.workflow) ?? []), u]);
  const registry = [...byWorkflow].flatMap(([wf, entries]) => [
    `  ${JSON.stringify(wf)}: {`,
    ...entries.map((u) => {
      const inputs = u.inputs
        .map((i) => `${i.name}: ${i.revive(`inputs[${JSON.stringify(i.name)}]`)}`)
        .join(", ");
      return `    ${JSON.stringify(u.step)}: (db, events, run, inputs) => ${u.fn}(db, events, run, { ${inputs} }${u.usesUser ? ", systemPrincipal()" : ""}),`;
    }),
    `  },`,
  ]);
  const resumesByWorkflow = new Map<string, RunResumeEntry[]>();
  for (const r of opts.resumes)
    resumesByWorkflow.set(r.workflow, [...(resumesByWorkflow.get(r.workflow) ?? []), r]);
  const resumeRegistry = [...resumesByWorkflow].flatMap(([wf, entries]) => [
    `  ${JSON.stringify(wf)}: {`,
    ...entries.map((r) => {
      const values = r.values
        .map(
          (v) =>
            `...(${JSON.stringify(v.name)} in saved ? { ${v.name}: ${v.revive(`saved.${v.name}`)} } : {})`,
        )
        .join(", ");
      return `    ${JSON.stringify(r.handler)}: (db, events, run, saved) => ${r.fn}(db, events, run, { ${values} }),`;
    }),
    `  },`,
  ]);
  const forward = opts.resumes.length > 0;
  return [
    `/** A committed step a run records, with the values its undo reads when it has one. */`,
    `type WorkflowRunStep = { step: string; undo?: Record<string, unknown>; resume?: Record<string, unknown> };`,
    `/** A workflow run as its body or the sweep holds it: the \`${opts.systemTables.name.workflowRun}\` row's id, its compare-and-set guard \`seq\`, its committed steps and the lease owner. */`,
    `type WorkflowRun = { id: string; workflow: string; handler: string; seq: number; steps: WorkflowRunStep[]; origin: ${opts.carriesOrigin ? "EventOrigin | null" : "null"}; owner: string };`,
    `type WorkflowRunState = { seq: number; steps: WorkflowRunStep[] };`,
    ``,
    `/** The lease owner of every run this process drives. */`,
    `const RUN_OWNER = randomUUID();`,
    `/** How long a run's lease lasts past its last recorded step. */`,
    `const runLeaseMs = (): number => Number(process.env.WORKFLOW_RUN_LEASE_MS ?? ${WORKFLOW_RUN_SWEEP.leaseMs});`,
    ``,
    `function newRun(workflow: string, handler = ${JSON.stringify(CREATE_HANDLER)}): WorkflowRun {`,
    `  return { id: randomUUID(), workflow, handler, seq: 0, steps: [], origin: ${opts.carriesOrigin ? "currentEventOrigin()" : "null"}, owner: RUN_OWNER };`,
    `}`,
    ``,
    `/** Move the run row by compare-and-set: a run another instance took over moves no row, and the transaction fails. */`,
    `async function moveRun(handle: ${RUN_DB_TYPE}, run: WorkflowRun, set: Partial<typeof ${t}.$inferInsert>): Promise<void> {`,
    `  const moved = await handle.update(${t}).set({ ...set, updatedAt: new Date() }).where(and(eq(${t}.id, run.id), eq(${t}.seq, run.seq), eq(${t}.leaseOwner, run.owner))).returning({ id: ${t}.id });`,
    `  if (moved.length === 0) throw new Error(\`workflow run \${run.id} was taken over\`);`,
    `}`,
    ``,
    `/** Record a committed step inside its own transaction: the first writes the run row, every later one moves it and renews the lease. */`,
    `async function advanceRun(tx: ${RUN_DB_TYPE}, run: WorkflowRun, step: WorkflowRunStep): Promise<WorkflowRunState> {`,
    `  const next = { seq: run.seq + 1, steps: [...run.steps, step] };`,
    `  const leaseUntil = new Date(Date.now() + runLeaseMs());`,
    `  if (run.seq === 0) {`,
    `    await tx.insert(${t}).values({ id: run.id, workflow: run.workflow, handler: run.handler, tenant: ${opts.carriesOrigin ? "run.origin?.tenant ?? null" : "null"}, origin: run.origin, status: "${st.running}", direction: "forward", seq: next.seq, steps: next.steps, leaseOwner: run.owner, leaseUntil });`,
    `  } else {`,
    `    await moveRun(tx, run, { seq: next.seq, steps: next.steps, leaseUntil });`,
    `  }`,
    `  return next;`,
    `}`,
    ``,
    ...(forward
      ? [
          `/** Record a reactor run's committed segment inside its transaction, with the values the segments after it read: the first writes the run row, every later one moves it, and the last ends the run \`${st.done}\`. */`,
          `async function recordSegment(tx: ${RUN_DB_TYPE}, run: WorkflowRun, step: string, resume: Record<string, unknown>, last: boolean): Promise<void> {`,
          `  const steps: WorkflowRunStep[] = [...run.steps.map((s) => ({ step: s.step })), { step, resume }];`,
          `  const leaseUntil = last ? null : new Date(Date.now() + runLeaseMs());`,
          `  const status = last ? "${st.done}" : "${st.running}";`,
          `  const leaseOwner = last ? null : run.owner;`,
          `  if (run.seq === 0) {`,
          `    await tx.insert(${t}).values({ id: run.id, workflow: run.workflow, handler: run.handler, tenant: ${opts.carriesOrigin ? "run.origin?.tenant ?? null" : "null"}, origin: run.origin, status, direction: "forward", seq: 1, steps, leaseOwner, leaseUntil });`,
          `  } else {`,
          `    await moveRun(tx, run, { seq: run.seq + 1, steps, status, leaseOwner, leaseUntil });`,
          `  }`,
          `  run.seq += 1;`,
          `  run.steps = steps;`,
          `}`,
          ``,
        ]
      : []),
    `/** Remove \`step\`'s record inside the transaction its undo commits in. */`,
    `async function retreatRun(tx: ${RUN_DB_TYPE}, run: WorkflowRun, step: string): Promise<WorkflowRunState> {`,
    `  const at = run.steps.map((s) => s.step).lastIndexOf(step);`,
    `  const steps = run.steps.filter((_, i) => i !== at);`,
    `  await moveRun(tx, run, { seq: run.seq + 1, steps, direction: "backward" });`,
    `  return { seq: run.seq + 1, steps };`,
    `}`,
    ``,
    `/** The run takes the state its transaction committed. */`,
    `function settleRun(run: WorkflowRun, state: WorkflowRunState): void {`,
    `  run.seq = state.seq;`,
    `  run.steps = state.steps;`,
    `}`,
    ``,
    `/** The step and the problem that turned a run backward: a failed step block, or the api-call step whose call failed for good (it names its step and status). */`,
    `function runFailure(err: unknown): { step: string | null; problem: string } {`,
    opts.stepErrors
      ? `  const step = err instanceof StepFailedError ? err.step : (err as { step?: unknown } | null)?.step;`
      : `  const step = (err as { step?: unknown } | null)?.step;`,
    `  return { step: typeof step === "string" ? step : null, problem: err instanceof Error ? err.message : String(err) };`,
    `}`,
    ``,
    `/** End the run: \`${st.done}\` in the body's own write, \`${st.failed}\` once every undo ran.  A body no step of which committed has no run row. */`,
    `async function finishRun(handle: ${RUN_DB_TYPE}, run: WorkflowRun, status: "${st.done}" | "${st.failed}", failure?: unknown): Promise<void> {`,
    `  if (run.seq === 0) return;`,
    `  await moveRun(handle, run, { seq: run.seq + 1, status, ...(failure === undefined ? {} : { failure: runFailure(failure) }), leaseOwner: null, leaseUntil: null });`,
    `  run.seq += 1;`,
    `}`,
    ``,
    `/** End a failed body's run: \`${st.failed}\` once every undo ran, else handed to the sweep.  A run another instance took over is its to finish. */`,
    `async function failRun(db: ${RUN_DB_TYPE}, run: WorkflowRun, failure: unknown, undone: boolean): Promise<void> {`,
    `  try {`,
    `    if (undone) await finishRun(db, run, "${st.failed}", failure);`,
    `    else await releaseRun(db, run, failure);`,
    `  } catch (err) {`,
    `    ${log("runUndoFailed", "workflow: run.workflow, run: run.id, attempts: 0, error: err instanceof Error ? err.message : String(err)")}`,
    `  }`,
    `}`,
    ``,
    `/** Hand a run whose undo failed to the sweep: its lease ends now, and the sweep retries the undo before any older one. */`,
    `async function releaseRun(handle: ${RUN_DB_TYPE}, run: WorkflowRun, failure: unknown): Promise<void> {`,
    `  if (run.seq === 0) return;`,
    `  await moveRun(handle, run, { seq: run.seq + 1, status: "${st.undoing}", direction: "backward", failure: runFailure(failure), leaseUntil: new Date() });`,
    `  run.seq += 1;`,
    `}`,
    ``,
    `/** The undo of each recorded step, by workflow and step: the sweep runs them with the inputs the step saved. */`,
    `const RUN_UNDOS: Record<string, Record<string, (db: ${RUN_DB_TYPE}, events: DomainEventDispatcher, run: WorkflowRun, inputs: Record<string, unknown>) => Promise<void>>> = {`,
    ...registry,
    `};`,
    ``,
    ...(forward
      ? [
          `/** The resume of each reactor run, by workflow and handler: the sweep re-enters it at the recorded position with the values the last segment saved. */`,
          `const RUN_RESUMES: Record<string, Record<string, (db: ${RUN_DB_TYPE}, events: DomainEventDispatcher, run: WorkflowRun, saved: Record<string, unknown>) => Promise<void>>> = {`,
          ...resumeRegistry,
          `};`,
          ``,
        ]
      : []),
    `/** The run sweep: claims a run whose lease expired — its process died — and undoes it, newest step first, each undo in its own transaction with the step's removal.  An undo that fails is retried with backoff; after \`maxAttempts\` the run parks as \`${st.failedToUndo}\`.${forward ? " A reactor's run goes on forward from its recorded position instead." : ""} */`,
    `export function startRunSweep(`,
    `  db: ${RUN_DB_TYPE},`,
    `  events: DomainEventDispatcher,`,
    `  opts: { intervalMs?: number; leaseMs?: number; maxAttempts?: number; owner?: string } = {},`,
    `): () => void {`,
    `  const intervalMs = opts.intervalMs ?? ${WORKFLOW_RUN_SWEEP.intervalMs};`,
    `  const maxAttempts = opts.maxAttempts ?? ${OUTBOX_RELAY.maxAttempts};`,
    `  const owner = opts.owner ?? RUN_OWNER;`,
    `  let sweeping = false;`,
    `  const resume = async (row: Record<string, unknown>): Promise<void> => {`,
    `    const run: WorkflowRun = { id: String(row.id), workflow: String(row.workflow), handler: String(row.handler), seq: Number(row.seq), steps: row.steps as WorkflowRunStep[], origin: ${opts.carriesOrigin ? "(row.origin ?? null) as EventOrigin | null" : "null"}, owner };`,
    `    const attempts = Number(row.attempts);`,
    ...(forward
      ? [
          `    const forward = RUN_RESUMES[run.workflow]?.[run.handler];`,
          `    if (forward !== undefined) {`,
          `      const saved = run.steps[run.steps.length - 1]?.resume ?? {};`,
          `      try {`,
          `        await ${opts.carriesOrigin ? "runAsEventOrigin(run.origin, () => forward(db, events, run, saved))" : "forward(db, events, run, saved)"};`,
          `      } catch (err) {`,
          `        ${`baseLogger.${LogEvents.workflowFailed.level}({ event: "${LogEvents.workflowFailed.event}", workflow: run.workflow, error: err instanceof Error ? err.message : String(err) });`}`,
          `      }`,
          `      return;`,
          `    }`,
        ]
      : []),
    `    try {`,
    `      const undoAll = async (): Promise<void> => {`,
    `        for (const s of [...run.steps].reverse()) {`,
    `          if (s.undo === undefined) continue;`,
    `          const undo = RUN_UNDOS[run.workflow]?.[s.step];`,
    `          if (undo === undefined) throw new Error(\`workflow \${run.workflow} has no undo for step \${s.step}\`);`,
    `          await undo(db, events, run, s.undo);`,
    `        }`,
    `      };`,
    `      await ${opts.carriesOrigin ? "runAsEventOrigin(run.origin, undoAll)" : "undoAll()"};`,
    `      await finishRun(db, run, "${st.failed}");`,
    `      ${log("runUndone", "workflow: run.workflow, run: run.id")}`,
    `    } catch (err) {`,
    `      const error = err instanceof Error ? err.message : String(err);`,
    `      const park = attempts >= maxAttempts;`,
    `      await db.update(${t}).set(park ? { status: "${st.failedToUndo}", leaseOwner: null, leaseUntil: null, updatedAt: new Date() } : { leaseUntil: new Date(Date.now() + Math.min(intervalMs * 2 ** attempts, ${OUTBOX_RELAY.maxBackoffMs})), updatedAt: new Date() }).where(and(eq(${t}.id, run.id), eq(${t}.leaseOwner, owner)));`,
    `      if (park) ${log("runParked", "workflow: run.workflow, run: run.id, attempts, error")}`,
    `      else ${log("runUndoFailed", "workflow: run.workflow, run: run.id, attempts, error")}`,
    `    }`,
    `  };`,
    `  const sweep = async (): Promise<void> => {`,
    `    if (sweeping) return;`,
    `    sweeping = true;`,
    `    try {`,
    `      const leaseMs = opts.leaseMs ?? runLeaseMs();`,
    `      for (;;) {`,
    `        const claimed = await db.execute(sql\`${opts.claimSql}\`);`,
    `        const row = claimed.rows[0] as Record<string, unknown> | undefined;`,
    `        if (row === undefined) break;`,
    `        await resume(row);`,
    `      }`,
    `    } catch (err) {`,
    `      baseLogger.error({ event: "${LogEvents.runUndoFailed.event}", error: err instanceof Error ? err.message : String(err) });`,
    `    } finally {`,
    `      sweeping = false;`,
    `    }`,
    `  };`,
    `  const timer = setInterval(() => void sweep(), intervalMs);`,
    `  return () => clearInterval(timer);`,
    `}`,
  ];
}
