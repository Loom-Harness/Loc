import { chainKey, migrationChains } from "../ir/plan/migration-chains.js";
import type { EnrichedLoomModel } from "../ir/types/loom-ir.js";
import type { SchemaSnapshot } from "../ir/types/migrations-ir.js";
import { contextDatabase, databaseOf } from "../ir/util/databases.js";
import { inLanguageOf } from "../util/naming.js";
import { refuseUnorderedChains } from "./chain-order.js";
import {
  type ChainEntry,
  chainMigrations,
  entryChainKey,
  headSnapshots,
  type MigrationChain,
  MigrationChainError,
  MigrationContextChangesDatabaseError,
  recordGeneration,
} from "./migration-chain.js";
import {
  applyDestructivePolicy,
  buildMigrations,
  deltaPending,
  describeMigration,
  diffSchema,
  isReshapeBackup,
  type MigrationDelta,
  MigrationDestructiveError,
  type MigrationShapeChangeError,
  type MigrationWarning,
  releaseForeignKeys,
} from "./migrations-builder.js";
import { renderSystemOpenApi } from "./openapi.js";
import {
  diffOpenApi,
  type OpenApiChange,
  type OpenApiDiff,
  type OpenApiDocument,
} from "./openapi-diff.js";
import { canonicalSnapshot, memorySnapshotStore, type SnapshotStore } from "./snapshot.js";

// ---------------------------------------------------------------------------
// What a model change implies for the schema and the wire contract — the one
// derivation behind `ddd migrate add` / `status`, the toolkit's `diff`, and
// the playground's Migrations dock.  Pure and browser-safe: it reaches no
// generator, so the playground worker can import it statically.
// ---------------------------------------------------------------------------

type EnrichedDeclaredSystemIR = EnrichedLoomModel["systems"][number];

/** The model's `migration { … }` intents, as `buildMigrations` takes them.
 *  Every diff of a model passes them, or a declared rename reads as a
 *  drop + add. */
export function migrationIntents(loom: EnrichedLoomModel) {
  return {
    renameIntents: loom.renameIntents,
    tableRenameIntents: loom.tableRenameIntents,
    backfillIntents: loom.backfillIntents,
    projectionFillIntents: loom.projectionFillIntents,
    sqlSteps: loom.sqlMigrationSteps,
    enumValueRenameIntents: loom.enumValueRenameIntents,
  };
}

/** The schema changes `loom` has made since the chains' heads — one delta per
 *  migration chain of every system, empty where nothing changed.  What
 *  `ddd migrate add` records, and what `generate system` refuses to render
 *  past.  Pure: the caller reads the chain and writes the entries. */
export function pendingMigrations(
  loom: EnrichedLoomModel,
  chain: MigrationChain,
  options: {
    allowDestructive?: boolean;
    warnings?: MigrationWarning[];
    destructiveRefusals?: (MigrationDestructiveError | MigrationShapeChangeError)[];
    requireProjectionFill?: boolean;
    /** `false` never asks for the drop of a reshape's backup. */
    dropReshapeBackups?: boolean;
  } = {},
): MigrationDelta[] {
  for (const sys of loom.systems) refuseContextDatabaseMoves(sys, chain);
  // A reshape's backup holds the only copy of its rows until the operator has
  // moved them, so its drop is never pending by itself and never rides along
  // with another change: it is an acknowledged entry of its own.
  const held = derivePending(loom, chain, options, true);
  const dropAlone =
    options.allowDestructive === true &&
    options.dropReshapeBackups !== false &&
    heldReshapeBackups(chain).length > 0 &&
    !held.some(deltaPending);
  return dropAlone ? derivePending(loom, chain, { ...options, warnings: [] }, false) : held;
}

/** The backup tables earlier reshapes left behind, by qualified name, as the
 *  chains' heads record them. */
function heldReshapeBackups(chain: MigrationChain): string[] {
  const heads = new Map<string, ChainEntry>();
  for (const e of chain.entries) heads.set(entryChainKey(e), e);
  return [...heads.values()].flatMap((h) =>
    h.schema.tables
      .filter((t) => isReshapeBackup(t.name))
      .map((t) => (t.schema ? `${t.schema}.${t.name}` : t.name)),
  );
}

function derivePending(
  loom: EnrichedLoomModel,
  chain: MigrationChain,
  options: Parameters<typeof pendingMigrations>[2] & {},
  holdReshapeBackups: boolean,
): MigrationDelta[] {
  return releaseForeignKeys([
    ...loom.systems.flatMap((sys) =>
      buildMigrations(sys, headSnapshots(chain), {
        ...migrationIntents(loom),
        allowDestructive: options.allowDestructive,
        warnings: options.warnings,
        destructiveRefusals: options.destructiveRefusals,
        requireProjectionFill: options.requireProjectionFill,
        holdReshapeBackups,
      }),
    ),
    ...removedContextDeltas(loom.systems, chain, options),
  ]);
}

/** Refuses a context whose recorded chain lives in one database of its
 *  deployable and which the model now puts in another
 *  (`MigrationContextChangesDatabaseError`).  A move to another deployable is
 *  the move arrow's, not this rule's. */
function refuseContextDatabaseMoves(sys: EnrichedDeclaredSystemIR, chain: MigrationChain): void {
  const heads = new Map<string, ChainEntry>();
  for (const e of chain.entries) heads.set(entryChainKey(e), e);
  for (const u of migrationChains(sys)) {
    if (u.kind !== "context") continue;
    const head = heads.get(chainKey(u.kind, u.name));
    const host = sys.deployables.find((d) => d.name === u.host);
    if (!head || !host || head.host !== u.host) continue;
    const first = databaseOf(sys, host)?.name;
    const was = head.database ?? first;
    const now = contextDatabase(sys, host, u.name)?.name;
    if (was === undefined || now === undefined || was === now) continue;
    throw new MigrationContextChangesDatabaseError(u.name, u.host, was, now);
  }
}

/** The generation that drops every table of a removed context's chain, judged
 *  by the destructive gate like any table drop. */
function dropChainDelta(
  module: string,
  storageName: string,
  host: string | undefined,
  schema: SchemaSnapshot,
  options: {
    allowDestructive?: boolean;
    warnings?: MigrationWarning[];
    destructiveRefusals?: (MigrationDestructiveError | MigrationShapeChangeError)[];
  },
): MigrationDelta {
  const next: SchemaSnapshot = { ...schema, tables: [] };
  const raw = diffSchema(schema, next);
  const gate = (allow: boolean, warnings: MigrationWarning[] | undefined) =>
    applyDestructivePolicy(raw, schema, { allowDestructive: allow, module, warnings });
  let steps: MigrationDelta["steps"];
  try {
    steps = gate(options.allowDestructive ?? false, options.warnings);
  } catch (err) {
    if (!(err instanceof MigrationDestructiveError) || !options.destructiveRefusals) throw err;
    options.destructiveRefusals.push(err);
    steps = gate(true, undefined);
  }
  return {
    chain: "context",
    module,
    storageName,
    ...(host !== undefined ? { host } : {}),
    baseline: schema,
    next,
    steps,
    name: describeMigration(steps),
  };
}

/** The chain heads of context chains whose context no system declares any
 *  more, keyed by `chainKey`.  The chain stays in `migrations/` — an applied
 *  database still holds its history — and closes once a drop of every table is
 *  recorded. */
function removedContextHeads(
  systems: readonly Pick<EnrichedDeclaredSystemIR, "subdomains" | "deployables">[],
  chain: MigrationChain,
): Map<string, ChainEntry> {
  const live = new Set(
    systems.flatMap((sys) => migrationChains(sys).map((u) => chainKey(u.kind, u.name))),
  );
  const heads = new Map<string, ChainEntry>();
  for (const e of chain.entries) heads.set(entryChainKey(e), e);
  for (const [key, head] of heads) if (head.chain !== "context" || live.has(key)) heads.delete(key);
  return heads;
}

/** The deployable that renders each removed context's chain: the host its
 *  newest entry names.  What `generate` hands the chain's entries to. */
export function removedContextHosts(
  systems: readonly Pick<EnrichedDeclaredSystemIR, "subdomains" | "deployables">[],
  chain: MigrationChain,
): Map<string, string> {
  const hostOf = new Map<string, string>();
  for (const [key, head] of removedContextHeads(systems, chain)) {
    if (head.host) hostOf.set(key, head.host);
  }
  return hostOf;
}

/** The generations that drop every table of a context the model no longer
 *  declares, one per removed chain whose head still holds tables.  The same
 *  destructive gate as a table drop (`loom.migration-destructive`) judges
 *  them; recorded with `--allow-destructive`, they leave the chain's head
 *  empty and the chain closed.  The host that renders the drop is the one the
 *  chain's entries recorded; a chain recorded before entries named a host is
 *  rendered by the system's only database host, or refused when that is not
 *  one deployable. */
function removedContextDeltas(
  systems: readonly EnrichedDeclaredSystemIR[],
  chain: MigrationChain,
  options: {
    allowDestructive?: boolean;
    warnings?: MigrationWarning[];
    destructiveRefusals?: (MigrationDestructiveError | MigrationShapeChangeError)[];
  },
): MigrationDelta[] {
  const hosts = [...new Set(systems.flatMap((sys) => migrationChains(sys).map((u) => u.host)))];
  const out: MigrationDelta[] = [];
  for (const [, head] of removedContextHeads(systems, chain)) {
    if (head.schema.tables.length === 0) continue;
    const host = head.host ?? (hosts.length === 1 ? hosts[0] : undefined);
    if (host === undefined) {
      throw new MigrationChainError(
        `context ${head.module} is no longer in the model, and its migrations do not say which deployable renders them. Restore the context, or record its drop from a model with one database deployable.`,
      );
    }
    out.push(dropChainDelta(head.module, head.storageName, host, head.schema, options));
  }
  return out;
}

/** Record `loom`'s schema changes since `chain`'s head as its next entries —
 *  `ddd migrate add`, the playground's Record migration and the
 *  `loom_migration_record` tool, on one core.  Throws the derivation's
 *  refusals (a destructive change without `allowDestructive`),
 *  `recordGeneration`'s (a bad or taken name) and the one `generate system`
 *  would answer the recorded chains with (`refuseUnorderedChains`); the caller writes the
 *  entries.  Empty when nothing changed. */
export function recordPendingMigrations(
  loom: EnrichedLoomModel,
  chain: MigrationChain,
  options: {
    name: string;
    now: string;
    allowDestructive?: boolean;
    warnings?: MigrationWarning[];
    dropReshapeBackups?: boolean;
  },
): ChainEntry[] {
  return inLanguageOf(loom, () => recordPendingMigrationsIn(loom, chain, options));
}

function recordPendingMigrationsIn(
  loom: EnrichedLoomModel,
  chain: MigrationChain,
  options: Parameters<typeof recordPendingMigrations>[2],
): ChainEntry[] {
  const deltas = pendingMigrations(loom, chain, {
    allowDestructive: options.allowDestructive,
    warnings: options.warnings,
    requireProjectionFill: true,
    dropReshapeBackups: options.dropReshapeBackups,
  });
  const recorded = recordGeneration(chain, deltas, {
    name: options.name,
    now: options.now,
    allowDestructive: options.allowDestructive,
  });
  const migrations = chainMigrations({ entries: [...chain.entries, ...recorded] });
  for (const sys of loom.systems) refuseUnorderedChains(sys, migrations);
  return recorded;
}

/** One migration chain's line in a migration status. */
export interface ModuleMigrationStatus {
  /** The chain's kind: a context's tables, or a deployable's runtime tables. */
  chain: "context" | "deployable";
  /** The chain's name — the context's or the deployable's. */
  module: string;
  /** The chain's newest recorded entry, if any. */
  head?: { version: string; name: string };
  /** Steps the model has that the chain does not record yet. */
  unrecordedSteps: number;
  /** The destructive gate refuses the unrecorded steps: recording them needs
   *  the explicit acknowledgement (`--allow-destructive`). */
  destructive: boolean;
  /** The gate's refusal message when `destructive`. */
  destructiveMessage?: string;
}

/** A migration refusal as the author reads it: its stable `loom.*` code (when
 *  it carries one) ahead of the catalog message, so the diagnostic is
 *  searchable and names what to declare. */
export function refusalText(err: Error & { readonly code?: unknown }): string {
  return typeof err.code === "string" ? `${err.code}: ${err.message}` : err.message;
}

/** What the chain records against what the model describes. */
export interface MigrationStatus {
  /** One line per migration chain of every system, in chain order. */
  modules: ModuleMigrationStatus[];
  /** The `loom.migration-block-applied` advisories: `migration` blocks the
   *  chain has fully applied, which the source may drop. */
  spentBlocks: string[];
  /** Backup tables of earlier reshapes, still to be dropped once their rows
   *  are copied. */
  reshapeBackups: string[];
}

/** `ddd migrate status` and the `loom_migration_status` tool, on one core:
 *  each chain's head and the steps recording would write, with the
 *  destructive gate's verdict on them.  Throws any derivation refusal other
 *  than the destructive gate. */
export function migrationStatus(loom: EnrichedLoomModel, chain: MigrationChain): MigrationStatus {
  return inLanguageOf(loom, () => migrationStatusIn(loom, chain));
}

function migrationStatusIn(loom: EnrichedLoomModel, chain: MigrationChain): MigrationStatus {
  const warnings: MigrationWarning[] = [];
  const refusals: (MigrationDestructiveError | MigrationShapeChangeError)[] = [];
  const deltas = pendingMigrations(loom, chain, { warnings, destructiveRefusals: refusals });
  const modules = deltas.map((d): ModuleMigrationStatus => {
    const key = chainKey(d.chain, d.module);
    const head = chain.entries.filter((e) => entryChainKey(e) === key).at(-1);
    const messages = refusals.filter((r) => r.module === d.module).map(refusalText);
    return {
      chain: d.chain,
      module: d.module,
      ...(head ? { head: { version: head.version, name: head.name } } : {}),
      // A stored-event shape change writes no step and still has to be
      // recorded, so it counts as one.
      unrecordedSteps: d.steps.length || (deltaPending(d) ? 1 : 0),
      destructive: messages.length > 0,
      ...(messages.length > 0 ? { destructiveMessage: messages.join("\n") } : {}),
    };
  });
  const spentBlocks = warnings
    .filter((w) => w.code === "loom.migration-block-applied")
    .map((w) => w.message);
  return { modules, spentBlocks, reshapeBackups: heldReshapeBackups(chain) };
}

/** One system's evolution from a baseline to the current model. */
export interface SystemEvolution {
  /** Every chain's delta, in chain order — a chain with nothing to migrate
   *  carries an empty `steps`. */
  deltas: MigrationDelta[];
  /** Chain name → the destructive gate's refusal message(s), for every chain
   *  whose delta it refused.  Those deltas are derived with the gate off, so
   *  the caller still shows the steps the change implies. */
  destructive: ReadonlyMap<string, string>;
  /** The wire-contract diff; `null` without a baseline system, where every
   *  shape is new and the diff would be noise. */
  wire: OpenApiDiff | null;
  /** A destructive delta or a breaking wire change. */
  breaking: boolean;
}

/** Diff `curSys` against a baseline.  The schema baseline is `chainHeads`
 *  when the model has a committed chain — the migrations then are exactly
 *  what `ddd migrate add` would record — and otherwise the baseline system's
 *  own schema (none ⇒ every chain reads `Initial`), with `baseLoom`'s
 *  `migration` blocks taken as already applied to it.  The wire contract is
 *  always diffed against `baseSys`.  Throws any derivation refusal other than
 *  the destructive gate. */
export function evolveSystem(
  loom: EnrichedLoomModel,
  curSys: EnrichedDeclaredSystemIR,
  baseSys: EnrichedDeclaredSystemIR | null,
  chainHeads: SnapshotStore | null,
  baseLoom: EnrichedLoomModel | null = null,
): SystemEvolution {
  return inLanguageOf(loom, () => evolveSystemIn(loom, curSys, baseSys, chainHeads, baseLoom));
}

function evolveSystemIn(
  loom: EnrichedLoomModel,
  curSys: EnrichedDeclaredSystemIR,
  baseSys: EnrichedDeclaredSystemIR | null,
  chainHeads: SnapshotStore | null,
  baseLoom: EnrichedLoomModel | null,
): SystemEvolution {
  return evolveAgainst(
    loom,
    curSys,
    baseSys,
    chainHeads,
    baseSys ? renderSystemOpenApi(baseSys) : null,
    baseLoom,
  );
}

/** The reference artefacts of one system, as a frozen corpus stores them:
 *  each backend deployable's reference OpenAPI document (by deployable slug)
 *  and each migration chain's schema (by chain key). */
export interface SystemReferences {
  contracts: Record<string, string>;
  schema: Record<string, SchemaSnapshot>;
}

/** Render `sys`'s reference artefacts.  Neither needs a backend: both are
 *  derived from the model. */
export function renderSystemReferences(sys: EnrichedDeclaredSystemIR): SystemReferences {
  return inLanguageOf(sys, () => renderSystemReferencesIn(sys));
}

function renderSystemReferencesIn(sys: EnrichedDeclaredSystemIR): SystemReferences {
  const schema: Record<string, SchemaSnapshot> = {};
  for (const bm of buildMigrations(sys, memorySnapshotStore())) {
    schema[chainKey(bm.chain, bm.module)] = canonicalSnapshot(bm.next);
  }
  return { contracts: Object.fromEntries(renderSystemOpenApi(sys)), schema };
}

/** Diff `curSys` against stored reference artefacts with the classifier
 *  `ddd diff` uses: the schema through the destructive migration gate, the
 *  contracts through the OpenAPI classifier. */
export function evolveAgainstReferences(
  loom: EnrichedLoomModel,
  curSys: EnrichedDeclaredSystemIR,
  refs: SystemReferences,
): SystemEvolution {
  return inLanguageOf(loom, () => evolveAgainstReferencesIn(loom, curSys, refs));
}

function evolveAgainstReferencesIn(
  loom: EnrichedLoomModel,
  curSys: EnrichedDeclaredSystemIR,
  refs: SystemReferences,
): SystemEvolution {
  return evolveAgainst(
    loom,
    curSys,
    null,
    memorySnapshotStore(refs.schema),
    new Map(Object.entries(refs.contracts)),
  );
}

function evolveAgainst(
  loom: EnrichedLoomModel,
  curSys: EnrichedDeclaredSystemIR,
  baseSys: EnrichedDeclaredSystemIR | null,
  chainHeads: SnapshotStore | null,
  baseContracts: ReadonlyMap<string, string> | null,
  baseLoom: EnrichedLoomModel | null = null,
): SystemEvolution {
  let store = chainHeads;
  if (!store) {
    const seed: Record<string, SchemaSnapshot> = {};
    if (baseSys) {
      // An `Initial` derivation writes no data step and records each block
      // in the ledger, so the diff does not list it as pending again.
      const intents = baseLoom ? migrationIntents(baseLoom) : {};
      for (const bm of buildMigrations(baseSys, memorySnapshotStore(), intents)) {
        seed[chainKey(bm.chain, bm.module)] = bm.next;
      }
    }
    store = memorySnapshotStore(seed);
  }
  // The destructive gate decides what is breaking-for-data: every chain it
  // refuses lands in `refusals` and is derived as under `--allow-destructive`,
  // so the caller still sees the steps the change implies.
  const refusals: (MigrationDestructiveError | MigrationShapeChangeError)[] = [];
  const live = new Set(
    loom.systems.flatMap((sys) => migrationChains(sys).map((u) => chainKey(u.kind, u.name))),
  );
  const deltas = releaseForeignKeys([
    ...buildMigrations(curSys, store, {
      ...migrationIntents(loom),
      destructiveRefusals: refusals,
      holdReshapeBackups: true,
    }),
    // A context the model no longer declares: its tables drop, gated.
    ...(store.keys?.() ?? [])
      .filter((key) => key.startsWith("context:") && !live.has(key))
      .flatMap((key) => {
        const schema = store.read(key);
        return schema && schema.tables.length > 0
          ? [
              dropChainDelta(key.slice("context:".length), "", undefined, schema, {
                destructiveRefusals: refusals,
              }),
            ]
          : [];
      }),
  ]);
  const destructive = new Map<string, string>();
  for (const r of refusals) {
    const prior = destructive.get(r.module);
    const text = refusalText(r);
    destructive.set(r.module, prior ? `${prior}\n${text}` : text);
  }
  const wire = baseContracts ? diffContracts(baseContracts, renderSystemOpenApi(curSys)) : null;
  return {
    deltas,
    destructive,
    wire,
    breaking: destructive.size > 0 || (wire?.breaking ?? false),
  };
}

/** The reference OpenAPI documents of every backend deployable, classified
 *  change by change.  A deployable only one side has reads as every one of
 *  its operations removed or added. */
function diffContracts(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): OpenApiDiff {
  const slugs = [...new Set([...before.keys(), ...after.keys()])].sort();
  const read = (text: string | undefined): OpenApiDocument => (text ? JSON.parse(text) : {});
  const changes: OpenApiChange[] = [];
  for (const slug of slugs) {
    const d = diffOpenApi(read(before.get(slug)), read(after.get(slug)));
    for (const c of d.changes) {
      changes.push(
        slugs.length > 1 ? { ...c, deployable: slug, detail: `${slug}: ${c.detail}` } : c,
      );
    }
  }
  return { changes, breaking: changes.some((c) => c.breaking) };
}

/** `POST /api/orders` / `schema OrderResponse` — how a wire change names what
 *  it touches, with its deployable when the system has several. */
export function wireChangeEntity(c: OpenApiChange): string {
  const what = /^[A-Z]+ \//.test(c.subject) ? c.subject : `schema ${c.subject}`;
  return c.deployable ? `${c.deployable} ${what}` : what;
}
