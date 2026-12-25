# D-MIGRATE-WORKFLOW — the migration history is a committed chain beside the source; `generate` only renders it

**Reference:** none — CLI workflow for the committed migration chain (docs/migrations.md); no model syntax changes

**Status:** PINNED (owner ruling 2026-10-25, #4065).

**Question.** Where does the state a schema migration is diffed against live,
and who decides when a generation is cut? `generate system` used to do both:
it diffed the model against `provenance/` *under `-o`* and minted the next
version as a side effect. The output tree is exactly the thing that gets lost
(CI building into a scratch dir, a fresh clone, a second environment), so five
generate-time guards and a fingerprinted side ledger beside the `.ddd` existed
only to *detect* a lost or stale baseline — and the ledger, re-recorded by
every PR that touched Initial DDL, was itself a source of churn.

**Decision.**

1. **The chains.** `migrations/` beside the entry `.ddd` holds one directory
   per chain — `contexts/<Context>/` for a context's tables,
   `deployables/<deployable>/` for a deployable's runtime tables
   (`src/ir/plan/migration-chains.ts`) — and one JSON file per generation of
   it: its backend-neutral `MigrationsIR` steps and the chain's schema after
   them (`src/system/migration-chain.ts`). Each backend's
   migration files are rendered from the whole chain on every
   `generate system`; nothing migration-related is written under `-o`, which is
   fully disposable. Committed with the model.
2. **Recording is explicit.** `ddd migrate add <name> <file.ddd>` diffs the
   model against each chain's head and appends. `generate system` refuses a
   model with an unrecorded schema change (`MigrationDriftError`). A source
   with **no** `migrations/` has nothing recorded: `generate` emits each
   chain's initial migration from the model, with no drift check — so
   examples and fixtures carry no migration state.
3. **Versions** are the UTC clock at `migrate add`, moved above the newest
   entry of any chain (and above `newest + INITIAL_RESERVATION` after an
   `Initial`, which expands into many Ecto files) — unique across every chain
   and increasing along each, which is what Drizzle's watermark, Flyway's
   out-of-order refusal and Ecto's file versions each need. Every entry names
   its parent in its own chain; **two heads** (two branches that each recorded
   into one chain) refuse to be read until one is re-recorded on top of the
   other (`ddd migrate rebase`).
4. **The destructive decision is made once, at `migrate add`**
   (`--allow-destructive`), and recorded in the entry; `generate` has no such
   flag.
5. **Clean break.** Loom has no external consumers, so there is no import path
   from output-tree snapshots: the guards, the side ledger,
   `--allow-rebaseline`, per-module version blocks and the Dapper tree
   re-rooting are deleted outright.

**Unchained output (rule 2, and why `generate` only warns).** `generate`
still derives an unchained source's initial migration from the model, and warns
when that rewrites an initial migration already under `-o`; the warning reads
the output tree and decides nothing from it. The guarantee that a stale database
is not served silently sits at boot: the node backend's `/ready` answers 503
while the database lacks the model's tables or columns.

**Affects.** `docs/migrations.md` § The migration chain; `docs/tools.md`
§ Migrations workflow. `migrate status` / `remove` / `rebase` are #4083.

**Enforced by:** `test/system/migration-chain.test.ts`
