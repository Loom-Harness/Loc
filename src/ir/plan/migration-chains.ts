// The migration chains a system records — the units the migration builder
// derives a generation for, the snapshot store keys a baseline by, and the
// system orchestrator hands each backend.
//
// Every needsDb backend deployable records, in its own databases
// (`src/ir/util/databases.ts`):
//
//   - one CONTEXT chain per context it hosts, named after the context: every
//     table stamped with that context's schema (aggregates, parts, joins,
//     value collections, workflow state, projections, the `<ctx>_events` log,
//     the context's audit and provenance records);
//   - one DEPLOYABLE chain, named after the deployable: every table with no
//     context schema (`_outbox`, `_inbox`, `_timer`).
//
// A context chain is applied in its context's database; the deployable chain
// in every database of the deployable, so each has its own outbox, inbox and
// ledger (`ChainHistory.databases`).
//
// Each chain keeps its own migration history: a context chain's in the
// context's schema, the deployable chain's in the deployable's system-table
// schema (`systemTablesOf(...).historySchema`; `public` on a frozen target)
// (`chainHistorySchema`), so a context's chain can move to another
// deployable whole.  A backend applies its deployable chain first, then its
// context chains in declaration order, each after the chains it moves tables
// in from (`chainHistories`).  Where no order of whole chains replays them (a
// context split off and referenced again afterwards), a live backend goes
// back and forth between the chains, a run of generations at a time
// (`chainPasses`).
//
// The deployable chain is a unit whenever the deployable hosts a context,
// whether or not it has runtime tables: which runtime tables exist is a fact
// of the schema derivation (`src/system/migrations-builder.ts`), which this
// layer cannot reach, and a unit with no tables derives no steps and records
// no entry — the same as a context with no tables.
//
// Every context is hosted by exactly one backend deployable
// (`loom.deployable-shares-context`), so a context chain's host is that
// deployable.  Every consumer that asks "which chains exist, and whose tables
// does each derive" reads this fact, so the builder, the drift check and the
// chain the backends render cannot disagree on the set.
// `test/system/migration-chains-census.test.ts` refuses a re-derivation in
// the migration pipeline.

import { snake } from "../../util/naming.js";
import type {
  EnrichedBoundedContextIR,
  EnrichedSubdomainIR,
  EnrichedSystemIR,
} from "../types/loom-ir.js";
import type { FKShape, MigrationStep, MigrationsIR } from "../types/migrations-ir.js";
import type { DeclaredSystemIR, SystemIR } from "../types/system.js";
import { contextDatabase, databaseOf, databasesOf } from "../util/databases.js";
import { resolveContextSchema } from "../util/resolve-datasource.js";
import { FROZEN_SYSTEM_TABLES, systemTablesOfHost } from "./system-tables.js";

/** Which tables a chain records: one context's, or its host's runtime
 *  tables. */
export type MigrationChainKind = "context" | "deployable";

/** One recorded migration chain. */
export interface MigrationChainUnit {
  readonly kind: MigrationChainKind;
  /** The chain's name — the context's or the deployable's.  What
   *  `MigrationsIR.module` and a chain entry's `module` carry. */
  readonly name: string;
  /** The backend deployable whose database the chain migrates. */
  readonly host: string;
  /** The contexts whose tables the chain derives: the context itself, or
   *  every context the deployable hosts (whose declarations decide which
   *  runtime tables exist). */
  readonly contexts: readonly EnrichedBoundedContextIR[];
  /** The same contexts as the subdomain view the schema derivation reads
   *  (`schemaFromModule`), named after the chain. */
  readonly module: EnrichedSubdomainIR;
}

/** The key a chain's baseline is stored and looked up under, unique across
 *  both kinds (a context and a deployable may share a name). */
export function chainKey(kind: MigrationChainKind, name: string): string {
  return `${kind}:${name}`;
}

/** The system's migration chains: per needsDb deployable in declaration
 *  order, its deployable chain first, then its context chains in context
 *  declaration order. */
export function migrationChains(
  sys: Pick<EnrichedSystemIR, "subdomains" | "deployables">,
): MigrationChainUnit[] {
  const units: MigrationChainUnit[] = [];
  const claimed = new Set<string>();
  for (const d of sys.deployables) {
    if (!databaseOf(sys, d)) continue;
    const hosted = new Set(d.contextNames);
    const pairs = sys.subdomains.flatMap((sd) =>
      sd.contexts
        .filter((c) => hosted.has(c.name) && !claimed.has(c.name))
        .map((ctx) => ({ sd, ctx })),
    );
    if (pairs.length === 0) continue;
    for (const { ctx } of pairs) claimed.add(ctx.name);
    const contexts = pairs.map((p) => p.ctx);
    units.push({
      kind: "deployable",
      name: d.name,
      host: d.name,
      contexts,
      module: { ...pairs[0]!.sd, name: d.name, contexts, migrationsOwner: d.name },
    });
    for (const { sd, ctx } of pairs) {
      units.push({
        kind: "context",
        name: ctx.name,
        host: d.name,
        contexts: [ctx],
        module: { ...sd, name: ctx.name, contexts: [ctx], migrationsOwner: d.name },
      });
    }
  }
  return units;
}

/** The host deployable of each context that has a context chain. */
export function contextHosts(
  sys: Pick<EnrichedSystemIR, "subdomains" | "deployables">,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const u of migrationChains(sys)) if (u.kind === "context") out.set(u.name, u.host);
  return out;
}

/** The Postgres schema a frozen target's deployable chain keeps its migration
 *  history in, beside its unqualified runtime tables. */
export const DEPLOYABLE_HISTORY_SCHEMA = FROZEN_SYSTEM_TABLES.historySchema;

/** The Postgres schema a chain keeps its migration history in: a context
 *  chain's is the context's own schema (where every table it records lives),
 *  so the history moves with the context; a deployable chain's is its host's
 *  system-table schema. */
function chainHistorySchema(
  unit: Pick<MigrationChainUnit, "kind" | "contexts" | "host">,
  sys: Pick<SystemIR, "dataSources" | "deployables">,
): string {
  if (unit.kind === "deployable") return systemTablesOfHost(sys, unit.host).historySchema;
  return resolveContextSchema(unit.contexts[0]!, sys as DeclaredSystemIR);
}

/** The databases a chain is applied in, when its host has more than one: a
 *  context chain's own database, every database for the deployable chain. */
function chainDatabases(
  unit: Pick<MigrationChainUnit, "kind" | "contexts" | "host">,
  sys: Pick<SystemIR, "dataSources" | "deployables">,
): string[] | undefined {
  // A caller with the whole system carries its storages; one without them
  // sees a single database per deployable.
  const bindings = sys as Pick<SystemIR, "dataSources" | "deployables"> &
    Partial<Pick<SystemIR, "storages">>;
  const host = sys.deployables.find((d) => d.name === unit.host);
  if (!host) return undefined;
  const all = databasesOf(bindings, host);
  if (all.length < 2) return undefined;
  if (unit.kind === "deployable") return all.map((db) => db.name);
  const own = contextDatabase(bindings, host, unit.contexts[0]!.name);
  return own ? [own.name] : undefined;
}

/** One chain a backend applies at boot, with its own migration history. */
export interface ChainHistory {
  readonly kind: MigrationChainKind;
  /** The chain's name — the context's or the deployable's. */
  readonly name: string;
  /** The schema its history table lives in ({@link chainHistorySchema}). */
  readonly schema: string;
  /** The chain's generations that carry steps, in version order. */
  readonly migrations: readonly MigrationsIR[];
  /** The databases of its host the chain is applied in: a context chain's
   *  one database, and every database for a deployable chain.  Absent when
   *  the host has one database (or no system is known): the chain goes in
   *  that one. */
  readonly databases?: readonly string[];
}

/** Thrown when two context chains each need a table of the other: no order
 *  applies either chain whole before the other, so a backend that applies its
 *  chains whole cannot replay them on a fresh database.  Recording and
 *  `generate system` turn it into their refusal (`MigrationMoveCycleError`,
 *  `loom.migration-move-cycle`) before any backend renders a chain. */
export class ChainOrderCycle extends Error {
  constructor(
    readonly first: string,
    readonly second: string,
  ) {
    super(`the chains of contexts '${first}' and '${second}' each need a table of the other`);
    this.name = "ChainOrderCycle";
  }
}

/** The chains a deployable applies, from the generations it renders, in apply
 *  order: its deployable chain first, then its context chains in context
 *  declaration order — except that a chain whose generations move a table IN
 *  from another context's chain (a `renameTable` with a `fromSchema`) applies
 *  after that source chain, because each runner applies a chain whole before
 *  the next, and on a fresh database the move needs the table the source
 *  chain creates.  Two chains that each need a table of the other have no such
 *  order: `ChainOrderCycle` (a live backend applies them in `chainPasses`).  A chain
 *  whose generations carry no step is left out — it has nothing to apply and
 *  keeps no history.  Every backend's runner reads this one answer, so the
 *  set, the order and the history schemas cannot disagree across backends.
 *
 *  Without a system (an emitter driven by hand-built generations), the
 *  context chains are declared in the order of their first version and a
 *  context's history schema is the default one, `snake(<context>)`. */
export function chainHistories(
  sys: Pick<SystemIR, "subdomains" | "deployables" | "dataSources"> | undefined,
  migrations: readonly MigrationsIR[],
): ChainHistory[] {
  const declared = declaredHistories(sys, migrations);
  return [
    ...declared.filter((h) => h.kind === "deployable"),
    ...afterTheirMoveSources(declared.filter((h) => h.kind === "context")),
  ];
}

/** One run of consecutive generations of a chain, applied before the next
 *  pass starts. */
export interface ChainPass {
  readonly history: ChainHistory;
  /** The generations the pass applies, a slice of `history.migrations`. */
  readonly migrations: readonly MigrationsIR[];
  /** The chain has no later pass. */
  readonly last: boolean;
}

/** The chains a live backend applies, as passes over them in apply order.
 *
 *  A chain is one pass, in `chainHistories`' order, whenever that order
 *  replays the generations on a fresh database.  It does not when a generation
 *  of one chain names a table under the place another chain has moved or
 *  renamed it from, or moves it to later: `Cust` moves from A to B and A then
 *  gains a reference to `B.Cust`, so B waits on A's first generation and A's
 *  later one waits on B.  The generations then apply in the order they were
 *  recorded, which is the order an evolved database applied them in, except
 *  that one naming a table a later-numbered generation provides (two chains
 *  recorded by one `migrate add`) follows it. */
export function chainPasses(
  sys: Pick<SystemIR, "subdomains" | "deployables" | "dataSources"> | undefined,
  migrations: readonly MigrationsIR[],
): ChainPass[] {
  const declared = declaredHistories(sys, migrations);
  const whole = (h: ChainHistory): ChainPass => ({
    history: h,
    migrations: h.migrations,
    last: true,
  });
  const deployables = declared.filter((h) => h.kind === "deployable").map(whole);
  const contexts = declared.filter((h) => h.kind === "context");
  const waits = generationWaits(contexts);
  const inOrder = wholeOrder(contexts);
  if (inOrder && replays(inOrder, waits)) return [...deployables, ...inOrder.map(whole)];
  return [...deployables, ...recordedOrder(contexts, waits)];
}

/** Each chain once, in the order its last pass applies. */
export function passHistories(passes: readonly ChainPass[]): ChainHistory[] {
  return passes.filter((p) => p.last).map((p) => p.history);
}

/** Every chain with a step to apply, with its history: the deployable chain
 *  and the context chains in declaration order, not yet in apply order. */
function declaredHistories(
  sys: Pick<SystemIR, "subdomains" | "deployables" | "dataSources"> | undefined,
  migrations: readonly MigrationsIR[],
): ChainHistory[] {
  const withSteps = migrations.filter((m) => m.steps.length > 0);
  const ownOf = (kind: MigrationChainKind, name: string): MigrationsIR[] =>
    withSteps
      .filter((m) => m.chain === kind && m.module === name)
      .sort((a, b) => compareVersions(a.version, b.version));
  const declared: ChainHistory[] = [];
  if (sys) {
    // Only names and contexts are read, which an un-enriched system carries.
    for (const u of migrationChains(sys as Pick<EnrichedSystemIR, "subdomains" | "deployables">)) {
      const own = ownOf(u.kind, u.name);
      if (own.length === 0) continue;
      const databases = chainDatabases(u, sys);
      declared.push({
        kind: u.kind,
        name: u.name,
        schema: chainHistorySchema(u, sys),
        migrations: own,
        ...(databases ? { databases } : {}),
      });
    }
    // A removed context's chain has no unit: its generations (create and the
    // closing drop) are still applied, in the schema its tables lived in.
    const liveKeys = new Set(
      migrationChains(sys as Pick<EnrichedSystemIR, "subdomains" | "deployables">).map((u) =>
        chainKey(u.kind, u.name),
      ),
    );
    const removed = new Set<string>();
    for (const m of withSteps) {
      const key = chainKey(m.chain, m.module);
      if (m.chain !== "context" || liveKeys.has(key) || removed.has(key)) continue;
      removed.add(key);
      const own = ownOf("context", m.module);
      declared.push({
        kind: "context",
        name: m.module,
        schema:
          own
            .flatMap((g) => [...(g.baseline?.tables ?? []), ...g.next.tables])
            .find((t) => t.schema)?.schema ?? snake(m.module),
        migrations: own,
      });
    }
  } else {
    const seen = new Set<string>();
    const byFirstVersion = [...withSteps].sort((a, b) => compareVersions(a.version, b.version));
    for (const kind of ["deployable", "context"] as const) {
      for (const m of byFirstVersion) {
        const key = chainKey(m.chain, m.module);
        if (m.chain !== kind || seen.has(key)) continue;
        seen.add(key);
        declared.push({
          kind,
          name: m.module,
          schema: kind === "deployable" ? DEPLOYABLE_HISTORY_SCHEMA : snake(m.module),
          migrations: ownOf(kind, m.module),
        });
      }
    }
  }
  return declared;
}

const tableKey = (schema: string | null | undefined, name: string): string =>
  `${schema ?? ""}.${name}`;

/** The tables a step provides, takes away and names, by qualified name.  Only
 *  a name another chain can also use matters: the target of a foreign key into
 *  another context, and a table that changes place. */
function tablesOfStep(step: MigrationStep): { gives?: string; takes?: string; mentions: string[] } {
  const target = (fk: FKShape | undefined): string[] =>
    fk?.refSchema ? [tableKey(fk.refSchema, fk.refTable)] : [];
  switch (step.op) {
    case "createTable":
      return {
        gives: tableKey(step.table.schema, step.table.name),
        mentions: step.table.foreignKeys.flatMap(target),
      };
    case "dropTable":
      return { takes: tableKey(step.schema, step.name), mentions: [] };
    case "renameTable": {
      const from = tableKey(
        step.fromSchema === undefined ? step.schema : step.fromSchema,
        step.from,
      );
      return { gives: tableKey(step.schema, step.to), takes: from, mentions: [from] };
    }
    case "addColumn":
      return { mentions: [tableKey(step.schema, step.table), ...target(step.fk)] };
    case "addForeignKey":
      return { mentions: [tableKey(step.schema, step.table), ...target(step.fk)] };
    case "addIndex":
      return { mentions: [tableKey(step.schema, step.index.table)] };
    case "addCheck":
      return { mentions: [tableKey(step.schema, step.check.table)] };
    case "dropColumn":
    case "renameColumn":
    case "alterColumnNullable":
    case "alterColumnType":
    case "alterColumnDefault":
    case "backfillColumn":
    case "dropIndex":
    case "dropCheck":
      return { mentions: [tableKey(step.schema, step.table)] };
    // A key that is gone already, with its table or without, is no error.
    case "dropForeignKey":
    case "renameIndex":
    case "sqlComment":
    case "sqlExec":
      return { mentions: [] };
  }
}

/** Each generation → the generations of these chains that apply before it: its
 *  chain's previous one, the ones that put the tables it names where it names
 *  them, and, when it takes a table away, every earlier one that names it. */
function generationWaits(
  contexts: readonly ChainHistory[],
): Map<MigrationsIR, ReadonlySet<MigrationsIR>> {
  const recorded = contexts
    .flatMap((h) => h.migrations)
    .sort((a, b) => compareVersions(a.version, b.version));
  const facts = recorded.map((m) => m.steps.map(tablesOfStep));
  const at = new Map(recorded.map((m, i) => [m, i] as const));
  const gives = (i: number, t: string): boolean => facts[i]!.some((f) => f.gives === t);
  const takes = (i: number, t: string): boolean => facts[i]!.some((f) => f.takes === t);
  const names = (i: number, t: string): boolean => facts[i]!.some((f) => f.mentions.includes(t));
  const waits = new Map<MigrationsIR, Set<MigrationsIR>>(recorded.map((m) => [m, new Set()]));
  for (const h of contexts) {
    h.migrations.forEach((m, n) => {
      if (n > 0) waits.get(m)!.add(h.migrations[n - 1]!);
    });
  }
  for (const [m, i] of at) {
    const wait = (j: number): void => {
      if (j !== i) waits.get(m)!.add(recorded[j]!);
    };
    for (const t of new Set(facts[i]!.flatMap((f) => f.mentions))) {
      if (gives(i, t)) continue;
      // The latest generation up to here that moved the table in or out: in,
      // it is the provider; out, or none, the next one that provides it is
      // (a chain of the same `migrate add`, numbered after this one).
      let j = i - 1;
      while (j >= 0 && !gives(j, t) && !takes(j, t)) j--;
      if (j < 0 || !gives(j, t)) {
        j = i + 1;
        while (j < recorded.length && !gives(j, t)) j++;
      }
      if (j < recorded.length) wait(j);
    }
    for (const f of facts[i]!) {
      if (f.takes === undefined) continue;
      for (let j = 0; j < i; j++) if (names(j, f.takes) || gives(j, f.takes)) wait(j);
    }
  }
  return waits;
}

/** `chainHistories`' order, or `undefined` when it has none. */
function wholeOrder(contexts: readonly ChainHistory[]): ChainHistory[] | undefined {
  try {
    return afterTheirMoveSources(contexts);
  } catch (err) {
    if (err instanceof ChainOrderCycle) return undefined;
    throw err;
  }
}

/** Whether applying `order`, each chain whole, meets every wait. */
function replays(
  order: readonly ChainHistory[],
  waits: ReadonlyMap<MigrationsIR, ReadonlySet<MigrationsIR>>,
): boolean {
  const applied = new Set<MigrationsIR>();
  for (const m of order.flatMap((h) => h.migrations)) {
    for (const w of waits.get(m)!) if (!applied.has(w)) return false;
    applied.add(m);
  }
  return true;
}

/** The generations oldest first, each after the ones it waits on, as passes. */
function recordedOrder(
  contexts: readonly ChainHistory[],
  waits: ReadonlyMap<MigrationsIR, ReadonlySet<MigrationsIR>>,
): ChainPass[] {
  const left = contexts
    .flatMap((history) => history.migrations.map((m) => ({ history, m })))
    .sort((a, b) => compareVersions(a.m.version, b.m.version));
  const applied = new Set<MigrationsIR>();
  const runs: { history: ChainHistory; migrations: MigrationsIR[] }[] = [];
  while (left.length > 0) {
    const i = left.findIndex(({ m }) => [...waits.get(m)!].every((w) => applied.has(w)));
    if (i < 0) {
      const { m, history } = left[0]!;
      const on = [...waits.get(m)!].find((w) => !applied.has(w))!;
      throw new ChainOrderCycle(on.module, history.name);
    }
    const [{ history, m }] = left.splice(i, 1) as [(typeof left)[number]];
    applied.add(m);
    const run = runs.at(-1);
    if (run?.history === history) run.migrations.push(m);
    else runs.push({ history, migrations: [m] });
  }
  return runs.map((r, i) => ({
    ...r,
    last: !runs.slice(i + 1).some((x) => x.history === r.history),
  }));
}

/** The other schemas whose tables a step needs to exist already: the schema a
 *  moved table comes from, and the schema of a cross-context foreign key's
 *  target. */
function schemasStepNeeds(step: MigrationStep): string[] {
  switch (step.op) {
    case "renameTable":
      return typeof step.fromSchema === "string" ? [step.fromSchema] : [];
    case "createTable":
      return step.table.foreignKeys.flatMap((fk) => (fk.refSchema ? [fk.refSchema] : []));
    case "addColumn":
      return step.fk?.refSchema ? [step.fk.refSchema] : [];
    case "addForeignKey":
      return step.fk.refSchema ? [step.fk.refSchema] : [];
    default:
      return [];
  }
}

/** `contexts` in declaration order, each moved after every chain it needs a
 *  table from — a table moved in, a foreign key's target (a topological order
 *  over those edges; ties keep declaration order). */
function afterTheirMoveSources(contexts: readonly ChainHistory[]): ChainHistory[] {
  const bySchema = new Map(contexts.map((h) => [h.schema, h] as const));
  /** chain → the chains it moves tables in from. */
  const sources = new Map<ChainHistory, Set<ChainHistory>>();
  for (const target of contexts) {
    const from = new Set<ChainHistory>();
    for (const m of target.migrations) {
      for (const step of m.steps) {
        for (const schema of schemasStepNeeds(step)) {
          const source = bySchema.get(schema);
          if (source && source !== target) from.add(source);
        }
      }
    }
    sources.set(target, from);
  }
  const out: ChainHistory[] = [];
  const placed = new Set<ChainHistory>();
  while (out.length < contexts.length) {
    const next = contexts.find(
      (h) => !placed.has(h) && [...sources.get(h)!].every((s) => placed.has(s)),
    );
    if (!next) {
      // Every unplaced chain waits on another unplaced one: walk the waits
      // until one repeats, and name two chains of that cycle.
      let at = contexts.find((h) => !placed.has(h))!;
      const walked: ChainHistory[] = [];
      while (!walked.includes(at)) {
        walked.push(at);
        at = [...sources.get(at)!].find((s) => !placed.has(s))!;
      }
      const waitsOn = [...sources.get(at)!].find((s) => !placed.has(s))!;
      throw new ChainOrderCycle(waitsOn.name, at.name);
    }
    out.push(next);
    placed.add(next);
  }
  return out;
}

function compareVersions(a: string, b: string): number {
  const d = BigInt(a) - BigInt(b);
  return d === 0n ? 0 : d < 0n ? -1 : 1;
}
