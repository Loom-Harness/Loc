import { diagMessage } from "../diagnostics/messages.js";
import { chainKey, type MigrationChainKind } from "../ir/plan/migration-chains.js";
import type { MigrationStep, MigrationsIR, SchemaSnapshot } from "../ir/types/migrations-ir.js";
import { hasNonTransactionalSteps } from "../ir/util/migration-steps.js";
import { MIGRATIONS_DIR, utcVersionNow } from "../util/migration-naming.js";
import { snake, upperFirst } from "../util/naming.js";

export { MIGRATIONS_DIR };

import { deltaRecords, type MigrationDelta } from "./migrations-builder.js";
import {
  canonicalSnapshot,
  memorySnapshotStore,
  type RecordedColumnRename,
  type SnapshotStore,
} from "./snapshot.js";

// ---------------------------------------------------------------------------
// The migration chain — the committed record of every schema generation
// (D-MIGRATE-WORKFLOW).
//
// It lives beside the `.ddd` source in `migrations/`, one directory per chain
// (`src/ir/plan/migration-chains.ts`) — `contexts/<Context>/` for a context's
// tables, `deployables/<deployable>/` for a deployable's runtime tables — and
// one JSON file per generation of that chain: the backend-neutral steps plus
// the chain's schema AFTER them.  `ddd migrate add` appends to it;
// `ddd generate system` only reads it, rendering every backend's migration
// files from every chain, so the output tree carries no state of its own and
// can be thrown away.
//
// Each chain is ONE linear list.  Every entry names the entry of its own chain
// recorded before it; two entries naming the same parent are two heads — what
// two branches that each recorded a migration into the same chain look like
// after a merge — and the chain refuses to be read until one is re-recorded on
// top of the other.  Branches recording into different chains merge cleanly.
//
// Versions are unique across every chain, and a generation is numbered above
// every entry already recorded in any chain: a deployable's chains render
// into one migration directory per backend, ordered by version.
//
// This module is pure (no `fs`): the CLI reads and writes the directory, the
// playground keeps the same files in its VFS.
// ---------------------------------------------------------------------------

/** Version every generation is numbered from when no chain exists yet — the
 *  number an unrecorded model's initial migrations carry. */
export const BASE_VERSION = "20260101000000";

/** Version numbers reserved after a chain's INITIAL generation.  One initial
 *  can expand into many files on one backend — the Elixir emitter writes one
 *  migration per table at `version + i`, `version + N*10 + i`,
 *  `version + N*100 + i` — so the next generation is numbered above that
 *  span, never at `version + 1`, which would alias the second table.  1e6 is
 *  one day in the `YYYYMMDDHHMMSS` shape, so a reserved version still reads
 *  as a timestamp. */
export const INITIAL_RESERVATION = 1_000_000n;

/** Version numbers reserved after a generation that has a non-transactional
 *  unit (a `CREATE INDEX CONCURRENTLY`, `src/ir/util/migration-steps.ts`):
 *  the unit's Ecto migration file is numbered `version + 1`. */
const NON_TRANSACTIONAL_RESERVATION = 1n;

const CHAIN_FORMAT = 2;

/** Each chain kind's directory inside `migrations/`. */
const CHAIN_DIRS: Readonly<Record<MigrationChainKind, string>> = {
  context: "contexts",
  deployable: "deployables",
};

/** One recorded generation of one chain. */
export interface ChainEntry {
  format: typeof CHAIN_FORMAT;
  /** Decimal integer; strictly greater than the parent's, and unique across
   *  every chain. */
  version: string;
  /** Id ({@link entryId}) of the entry of the same chain recorded immediately
   *  before this one; `null` for the chain's first entry.  An id, not a
   *  version: two branches recording on top of the same head can draw the
   *  same version, and the link still has to say which entry it follows. */
  parent: string | null;
  /** The chain's kind — with `module`, which directory the entry lives in. */
  chain: MigrationChainKind;
  /** The chain's name: the context's or the deployable's. */
  module: string;
  /** PascalCase migration name — `Initial` for the chain's first entry. */
  name: string;
  storageName: string;
  /** The deployable that rendered the chain when this entry was recorded
   *  (context chains).  The host a removed context's drop is rendered by. */
  host?: string;
  /** The database of its host the entry was recorded in, when the host keeps
   *  state in several (context chains); absent, the host's first database. */
  database?: string;
  /** Present when `migrate add --allow-destructive` let a destructive step
   *  into this generation. */
  allowDestructive?: true;
  steps: MigrationStep[];
  /** The chain's schema after this generation. */
  schema: SchemaSnapshot;
}

/** Every chain's entries, in version order. */
export interface MigrationChain {
  entries: readonly ChainEntry[];
}

export const EMPTY_CHAIN: MigrationChain = { entries: [] };

/** Raised when the `migrations/` directory cannot be read as its chains. */
export class MigrationChainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MigrationChainError";
  }
}

/** Raised by `migrate add` and `generate system` when two context chains of one
 *  deployable each need a table of the other and its runner applies a chain
 *  whole before the next, so no order replays them on a fresh database. */
export class MigrationMoveCycleError extends Error {
  readonly code = "loom.migration-move-cycle";
  constructor(
    readonly first: string,
    readonly second: string,
  ) {
    super(diagMessage("loom.migration-move-cycle", { first, second }));
    this.name = "MigrationMoveCycleError";
  }
}

/** Raised when a context's chain was recorded in one database of its
 *  deployable and the model now puts the context in another: the chain would
 *  start over in an empty database and leave the rows behind. */
export class MigrationContextChangesDatabaseError extends Error {
  readonly code = "loom.migration-context-changes-database";
  constructor(
    readonly context: string,
    readonly deployable: string,
    readonly from: string,
    readonly to: string,
  ) {
    super(
      diagMessage("loom.migration-context-changes-database", { context, deployable, from, to }),
    );
    this.name = "MigrationContextChangesDatabaseError";
  }
}

/** Raised by `generate system` when the model has changed since the chains'
 *  heads and the change has not been recorded. */
export class MigrationDriftError extends Error {
  constructor(readonly chains: readonly string[]) {
    super(
      `the model has schema changes not recorded in ${MIGRATIONS_DIR}/ (${chains.join(", ")}). ` +
        "Record them with `ddd migrate add <name> <file.ddd>`, then generate again.",
    );
    this.name = "MigrationDriftError";
  }
}

/** A chain's directory inside `migrations/`: `contexts/Sales`,
 *  `deployables/api`. */
export function chainDirOf(e: Pick<ChainEntry, "chain" | "module">): string {
  return `${CHAIN_DIRS[e.chain]}/${e.module}`;
}

/** The key a chain entry's baseline is stored under (`chainKey`). */
export function entryChainKey(e: Pick<ChainEntry, "chain" | "module">): string {
  return chainKey(e.chain, e.module);
}

/** An entry's identity within its chain: `<version>_<name>`, its file name
 *  without `.json`. */
export function entryId(e: Pick<ChainEntry, "version" | "name">): string {
  return `${e.version}_${snake(e.name)}`;
}

/** An entry's path inside `migrations/`:
 *  `<contexts|deployables>/<chain>/<version>_<name>.json`. */
export function entryPath(e: Pick<ChainEntry, "chain" | "module" | "version" | "name">): string {
  return `${chainDirOf(e)}/${entryId(e)}.json`;
}

export function serializeEntry(e: ChainEntry): string {
  const payload: ChainEntry = {
    format: e.format,
    version: e.version,
    parent: e.parent,
    chain: e.chain,
    module: e.module,
    name: e.name,
    storageName: e.storageName,
    ...(e.host ? { host: e.host } : {}),
    ...(e.database ? { database: e.database } : {}),
    ...(e.allowDestructive ? { allowDestructive: true as const } : {}),
    steps: e.steps,
    schema: canonicalSnapshot(e.schema),
  };
  return JSON.stringify(payload, null, 2) + "\n";
}

/** Parse and validate the files of a `migrations/` directory.  `files` are
 *  (path relative to `migrations/`, content) pairs; files that are not `.json`
 *  are ignored. */
export function parseChain(
  files: ReadonlyArray<{ name: string; content: string }>,
): MigrationChain {
  const entries = readEntries(files);
  for (const group of byChain(entries).values()) orderChain(group);
  checkAcrossChains(entries);
  return { entries: byVersion(entries) };
}

/** One chain that splits in two after `base`: what a merge of two branches
 *  that each recorded into the chain leaves in its directory.  Each tail is in
 *  chain order; `tails[1]` is the one whose first entry was recorded later
 *  (the higher version).  A chain whose entry drew the version an entry of
 *  another chain holds — two branches that recorded into different chains in
 *  the same second — reads as a fork too: its tail from that entry on is
 *  `tails[1]`, and `tails[0]` is empty. */
export interface ChainFork {
  chain: MigrationChainKind;
  module: string;
  base: ChainEntry[];
  tails: [ChainEntry[], ChainEntry[]];
}

/** The chains of a `migrations/` directory with at least one fork: every
 *  forked chain, and the entries of the chains that read as one list. */
export interface ForkedChain {
  forks: ChainFork[];
  rest: ChainEntry[];
}

/** Read `migrations/` as forks: each forked chain split into its shared list
 *  and two tails after it.  `null` when every chain forms one list (no fork).
 *  Throws `MigrationChainError` on anything else — a broken file, a missing
 *  parent, or a chain that splits more than once. */
export function parseForkedChain(
  files: ReadonlyArray<{ name: string; content: string }>,
): ForkedChain | null {
  const forks: ChainFork[] = [];
  const lists: ChainEntry[][] = [];
  for (const group of byChain(readEntries(files)).values()) {
    const fork = forkOf(group);
    if (fork) forks.push(fork);
    else lists.push(orderChain(group));
  }
  // A version two one-list chains share: the chain sorting later by path
  // re-records from that entry on.
  const holder = new Map<string, string>();
  for (const e of forks.flatMap((f) => [...f.base, ...f.tails.flat()])) {
    holder.set(e.version, entryPath(e));
  }
  const rest: ChainEntry[] = [];
  for (const list of [...lists].sort((a, b) => (entryPath(a[0]!) < entryPath(b[0]!) ? -1 : 1))) {
    const at = list.findIndex((e) => {
      const other = holder.get(e.version);
      return other !== undefined && other !== entryPath(e);
    });
    if (at < 0) {
      for (const e of list) holder.set(e.version, entryPath(e));
      rest.push(...list);
      continue;
    }
    const base = list.slice(0, at);
    for (const e of base) holder.set(e.version, entryPath(e));
    forks.push({
      chain: list[0]!.chain,
      module: list[0]!.module,
      base,
      tails: [[], list.slice(at)],
    });
  }
  return forks.length > 0 ? { forks, rest } : null;
}

/** Resolve every fork of `forked` by dropping one tail of each: the tail on
 *  the side `pick` names (0 = the earlier-recorded, 1 = the later).  `kept`
 *  is the chain the dropped tails' changes are recorded again on top of. */
export function dropForkTails(
  forked: ForkedChain,
  pick: 0 | 1,
): { kept: MigrationChain; moved: ChainEntry[] } {
  const moved = forked.forks.flatMap((f) => f.tails[pick]);
  const kept = [...forked.rest, ...forked.forks.flatMap((f) => [...f.base, ...f.tails[1 - pick]!])];
  return { kept: { entries: byVersion(kept) }, moved: byVersion(moved) };
}

function forkOf(entries: readonly ChainEntry[]): ChainFork | null {
  const children = linkEntries(entries);
  const forks = [...children].filter(([, kids]) => kids.length > 1);
  if (forks.length === 0) return null;
  const [forkParent, kids] = forks[0]!;
  const dir = `${MIGRATIONS_DIR}/${chainDirOf(entries[0]!)}/`;
  if (forks.length > 1 || kids.length > 2) {
    throw new MigrationChainError(
      `the chain in ${dir} splits more than two ways; resolve it by hand, keeping one list.`,
    );
  }
  const walk = (from: ChainEntry | undefined): ChainEntry[] => {
    const out: ChainEntry[] = [];
    for (let e = from; e; e = children.get(entryId(e))?.[0]) out.push(e);
    return out;
  };
  const base: ChainEntry[] = [];
  for (let e = children.get(null)?.[0]; e; e = children.get(entryId(e))?.[0]) {
    base.push(e);
    if (entryId(e) === forkParent) break;
  }
  const [a, b] = [...kids].sort((x, y) =>
    x.version !== y.version
      ? BigInt(x.version) < BigInt(y.version)
        ? -1
        : 1
      : entryId(x) < entryId(y)
        ? -1
        : 1,
  );
  const tails: [ChainEntry[], ChainEntry[]] = [walk(a), walk(b)];
  if (base.length + tails[0].length + tails[1].length !== entries.length) {
    throw new MigrationChainError(`the chain in ${dir} does not form one list.`);
  }
  return { chain: entries[0]!.chain, module: entries[0]!.module, base, tails };
}

function readEntries(files: ReadonlyArray<{ name: string; content: string }>): ChainEntry[] {
  const entries: ChainEntry[] = [];
  for (const f of files) {
    if (!f.name.endsWith(".json")) continue;
    let e: ChainEntry;
    try {
      e = JSON.parse(f.content) as ChainEntry;
    } catch (err) {
      throw new MigrationChainError(
        `${MIGRATIONS_DIR}/${f.name} is not valid JSON (${err instanceof Error ? err.message : String(err)}) — an unresolved merge conflict, or a truncated write.`,
      );
    }
    if ((e as { format?: unknown })?.format === 1) {
      throw new MigrationChainError(
        `${MIGRATIONS_DIR}/${f.name} was recorded as one list across every module, which this Loom no longer reads: each context and each deployable now keeps its own chain. Delete ${MIGRATIONS_DIR}/ and record it again with \`ddd migrate add initial <file.ddd>\`.`,
      );
    }
    if (
      e?.format !== CHAIN_FORMAT ||
      typeof e.version !== "string" ||
      !/^\d+$/.test(e.version) ||
      (e.chain !== "context" && e.chain !== "deployable") ||
      typeof e.module !== "string" ||
      typeof e.name !== "string"
    ) {
      throw new MigrationChainError(`${MIGRATIONS_DIR}/${f.name} is not a Loom migration entry.`);
    }
    if (entryPath(e) !== f.name) {
      throw new MigrationChainError(
        `${MIGRATIONS_DIR}/${f.name} records version ${e.version} of ${e.chain} ${e.module}; its path must be ${MIGRATIONS_DIR}/${entryPath(e)}.`,
      );
    }
    entries.push(e);
  }
  return entries;
}

/** Entries grouped by chain, in first-seen order. */
function byChain(entries: readonly ChainEntry[]): Map<string, ChainEntry[]> {
  const out = new Map<string, ChainEntry[]>();
  for (const e of entries) {
    const key = entryChainKey(e);
    (out.get(key) ?? out.set(key, []).get(key)!).push(e);
  }
  return out;
}

function byVersion(entries: readonly ChainEntry[]): ChainEntry[] {
  return [...entries].sort((a, b) => {
    const va = BigInt(a.version);
    const vb = BigInt(b.version);
    return va < vb ? -1 : va > vb ? 1 : entryPath(a) < entryPath(b) ? -1 : 1;
  });
}

/** Check every entry's parent link and numbering within ONE chain; return
 *  each entry id's children (`null` keys the root). */
function linkEntries(entries: readonly ChainEntry[]): Map<string | null, ChainEntry[]> {
  const byId = new Map<string, ChainEntry>();
  for (const e of entries) byId.set(entryId(e), e);
  const children = new Map<string | null, ChainEntry[]>();
  for (const e of entries) {
    const parent = e.parent === null ? null : byId.get(e.parent);
    if (parent === undefined) {
      throw new MigrationChainError(
        `${MIGRATIONS_DIR}/${entryPath(e)} follows ${e.parent}, which is not in ${MIGRATIONS_DIR}/${chainDirOf(e)}/.`,
      );
    }
    if (parent !== null && BigInt(parent.version) >= BigInt(e.version)) {
      throw new MigrationChainError(
        `${MIGRATIONS_DIR}/${entryPath(e)} is numbered ${e.version}, not above ${entryPath(parent)}.`,
      );
    }
    (children.get(e.parent) ?? children.set(e.parent, []).get(e.parent)!).push(e);
  }
  return children;
}

/** One chain's entries as its one list, root first. */
function orderChain(entries: readonly ChainEntry[]): ChainEntry[] {
  if (entries.length === 0) return [];
  const children = linkEntries(entries);
  const dir = `${MIGRATIONS_DIR}/${chainDirOf(entries[0]!)}/`;
  for (const [parent, kids] of children) {
    if (kids.length > 1) {
      throw new MigrationChainError(
        `the chain in ${dir} has two heads: ${kids.map((k) => `${entryId(k)}.json`).join(" and ")} both follow ${parent === null ? "the start of the chain" : `${parent}.json`}. ` +
          "Two branches each recorded a migration into it; run `ddd migrate rebase <file.ddd>` to record the later one again on top of the other.",
      );
    }
  }
  const ordered: ChainEntry[] = [];
  let next = children.get(null)?.[0];
  while (next) {
    ordered.push(next);
    next = children.get(entryId(next))?.[0];
  }
  // Every parent resolves and no entry has two children, so a shortfall here
  // can only be a cycle the version ordering already rules out.
  if (ordered.length !== entries.length) {
    throw new MigrationChainError(`the chain in ${dir} does not form one list.`);
  }
  const names = new Set<string>();
  for (const e of ordered) {
    if (names.has(e.name)) {
      throw new MigrationChainError(`the chain in ${dir} has two migrations named ${e.name}.`);
    }
    names.add(e.name);
  }
  return ordered;
}

/** The numbering every chain shares: no two entries carry one version, and
 *  the version after a generation with a non-transactional unit stays free —
 *  the files of a deployable's chains share one migration directory per
 *  backend, ordered and recorded by version. */
function checkAcrossChains(entries: readonly ChainEntry[]): void {
  const byNumber = new Map<string, ChainEntry>();
  for (const e of entries) {
    const other = byNumber.get(e.version);
    if (other) {
      throw new MigrationChainError(
        `${MIGRATIONS_DIR}/${entryPath(other)} and ${MIGRATIONS_DIR}/${entryPath(e)} are both numbered ${e.version}; a version is unique across every chain. Two branches recorded into different chains in the same second; run \`ddd migrate rebase <file.ddd>\` to record one of them again.`,
      );
    }
    byNumber.set(e.version, e);
  }
  for (const e of entries) {
    if (!hasNonTransactionalSteps(e.steps)) continue;
    const reserved = String(BigInt(e.version) + NON_TRANSACTIONAL_RESERVATION);
    const taker = byNumber.get(reserved);
    if (taker) {
      throw new MigrationChainError(
        `${MIGRATIONS_DIR}/${entryPath(taker)} is numbered ${taker.version}, but ${MIGRATIONS_DIR}/${entryPath(e)} builds an index concurrently and reserves version ${reserved} for that step; number it above that version.`,
      );
    }
  }
}

/** The kebab-case `migrate add` name a recorded PascalCase name came from. */
export function kebabName(pascal: string): string {
  return snake(pascal).replaceAll("_", "-");
}

/** Each chain's schema at its head, keyed by `chainKey` — the baseline the
 *  next generation is diffed against. */
export function headSnapshots(chain: MigrationChain): SnapshotStore {
  const head: Record<string, SchemaSnapshot> = {};
  for (const e of chain.entries) head[entryChainKey(e)] = e.schema;
  return { ...memorySnapshotStore(head), columnRenames: () => recordedColumnRenames(chain) };
}

/** Every column rename the entries carried out, each under the place its table
 *  has at the head. */
function recordedColumnRenames(chain: MigrationChain): RecordedColumnRename[] {
  let out: RecordedColumnRename[] = [];
  for (const s of chain.entries.flatMap((e) => e.steps)) {
    if (s.op === "renameColumn") {
      out.push({ schema: s.schema, table: s.table, from: s.from, to: s.to });
    } else if (s.op === "renameTable") {
      const fromSchema = s.fromSchema === undefined ? s.schema : (s.fromSchema ?? undefined);
      out = out.map((r) =>
        r.table === s.from && r.schema === fromSchema ? { ...r, table: s.to, schema: s.schema } : r,
      );
    }
  }
  return out;
}

/** The chains as the backends consume them: one `MigrationsIR` per entry, in
 *  version order, each carrying its chain's schema before and after it. */
export function chainMigrations(chain: MigrationChain): MigrationsIR[] {
  const before = new Map<string, SchemaSnapshot>();
  return chain.entries.flatMap((e) => {
    const key = entryChainKey(e);
    const baseline = before.get(key) ?? null;
    before.set(key, e.schema);
    // An entry with no step records a stored-event shape only: no backend has
    // a migration to render for it.
    if (e.steps.length === 0) return [];
    return {
      chain: e.chain,
      module: e.module,
      storageName: e.storageName,
      ...(e.host ? { host: e.host } : {}),
      ...(e.database ? { database: e.database } : {}),
      baseline,
      next: e.schema,
      steps: e.steps,
      version: e.version,
      name: e.name,
    };
  });
}

/** A kebab-case `migrate add` name: lower-case words joined by `-`. */
function isMigrationName(name: string): boolean {
  return /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name);
}

/** Number this run's non-empty deltas as the next entries of their chains.
 *  `now` is the caller's clock as `YYYYMMDDHHMMSS`; a number at or below the
 *  newest entry of ANY chain (plus its reservation) is moved above it, so
 *  versions stay unique and increasing across every chain whatever the clock
 *  says.  Each entry's parent is its own chain's head.  A chain's first entry
 *  is named `Initial`, every other one `name` in PascalCase. */
export function recordGeneration(
  chain: MigrationChain,
  deltas: readonly MigrationDelta[],
  opts: { name: string; now: string; allowDestructive?: boolean },
): ChainEntry[] {
  if (!isMigrationName(opts.name)) {
    throw new MigrationChainError(
      `migration name "${opts.name}" must be kebab-case — lower-case words joined by "-", e.g. rename-order-qty.`,
    );
  }
  const taken = new Set(chain.entries.map((e) => `${entryChainKey(e)}\u0000${e.name}`));
  const heads = new Map<string, ChainEntry>();
  for (const e of chain.entries) heads.set(entryChainKey(e), e);
  const recorded: ChainEntry[] = [];
  let prev = chain.entries.at(-1) ?? null;
  let prevInitial = prev !== null && isInitialEntry(chain.entries, prev);
  for (const d of deltas) {
    if (!deltaRecords(d)) continue;
    const key = chainKey(d.chain, d.module);
    const name = d.baseline === null ? "Initial" : pascalName(opts.name);
    if (taken.has(`${key}\u0000${name}`)) {
      throw new MigrationChainError(
        `${d.chain} ${d.module} already has a migration named ${name}; choose another name.`,
      );
    }
    const version = nextVersion(prev, prevInitial, opts.now);
    const parent = heads.get(key);
    const entry: ChainEntry = {
      format: CHAIN_FORMAT,
      version,
      parent: parent ? entryId(parent) : null,
      chain: d.chain,
      module: d.module,
      name,
      storageName: d.storageName,
      ...(d.host ? { host: d.host } : {}),
      ...(d.database ? { database: d.database } : {}),
      ...(opts.allowDestructive ? { allowDestructive: true as const } : {}),
      steps: d.steps,
      schema: d.next,
    };
    recorded.push(entry);
    heads.set(key, entry);
    prev = entry;
    prevInitial = d.baseline === null;
  }
  return recorded;
}

/** The migrations of a model that has no chain yet: every chain's initial
 *  generation, numbered from {@link BASE_VERSION} the way a first
 *  `migrate add` at that instant would number them. */
export function unrecordedMigrations(deltas: readonly MigrationDelta[]): MigrationsIR[] {
  return chainMigrations({
    entries: recordGeneration(EMPTY_CHAIN, deltas, { name: "initial", now: BASE_VERSION }),
  });
}

function isInitialEntry(entries: readonly ChainEntry[], e: ChainEntry): boolean {
  const key = entryChainKey(e);
  return entries.find((x) => entryChainKey(x) === key) === e;
}

/** The lowest version an entry recorded after `prev` may take.  An initial
 *  reserves {@link INITIAL_RESERVATION} versions; a generation with a
 *  non-transactional unit reserves one, `version + 1`, which the Ecto emitter
 *  numbers that unit's migration file with (Ecto orders and records files by
 *  an integer version, and a unit needs its own). */
function versionFloor(prev: ChainEntry, prevInitial: boolean): bigint {
  const gap = prevInitial
    ? INITIAL_RESERVATION
    : hasNonTransactionalSteps(prev.steps)
      ? NON_TRANSACTIONAL_RESERVATION + 1n
      : 1n;
  return BigInt(prev.version) + gap;
}

function nextVersion(prev: ChainEntry | null, prevInitial: boolean, now: string): string {
  const floor = prev === null ? 0n : versionFloor(prev, prevInitial);
  const clock = BigInt(now);
  return clock > floor ? String(clock) : calendarVersion(floor);
}

/** The first version at or above `floor` that reads as a real UTC instant.
 *  The reservations are plain integer additions, so a floor can name a 31 or 32
 *  November or a 60th second; `Date.UTC` carries the overflow into the next
 *  higher field, which only ever raises the number.  A version not in the
 *  `YYYYMMDDHHMMSS` shape is kept as it is. */
function calendarVersion(floor: bigint): string {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(String(floor));
  if (!m) return String(floor);
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return utcVersionNow(new Date(Date.UTC(y, mo - 1, d, h, mi, s)));
}

function pascalName(kebab: string): string {
  return kebab.split("-").map(upperFirst).join("");
}
