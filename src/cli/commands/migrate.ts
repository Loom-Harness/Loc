import type { Command } from "commander";
import {
  chainDirOf,
  dropForkTails,
  EMPTY_CHAIN,
  entryChainKey,
  entryPath,
  kebabName,
  MIGRATIONS_DIR,
  MigrationChainError,
  MigrationDriftError,
  MigrationMoveCycleError,
  parseChain,
  parseForkedChain,
} from "../../system/migration-chain.js";
import {
  migrationStatus,
  recordPendingMigrations,
  refusalText,
} from "../../system/migration-diff.js";
import {
  isReshapeBackup,
  MigrationBackfillDiscardedError,
  MigrationDestructiveError,
  MigrationProjectionFillError,
  MigrationRowSecurityError,
  MigrationShapeChangeError,
  MigrationSqlScopeError,
  type MigrationWarning,
} from "../../system/migrations-builder.js";
import { utcVersionNow } from "../../util/migration-naming.js";
import {
  deleteChainEntries,
  readChainFiles,
  readMigrationChain,
  readMigrationChainOrEmpty,
  writeChainEntries,
} from "../migrate.js";
import { loadValidProject, relPath } from "../project.js";
import { ALL_WARNINGS_FLAG, ALL_WARNINGS_HELP } from "../report.js";
import { printMigrationWarnings } from "./generate.js";

/** The migration failures that are an operator's to fix — reported as a clean
 *  CLI failure with the error's own recovery hint, never as a crash. */
export function isMigrationRefusal(err: unknown): err is Error {
  return (
    err instanceof MigrationChainError ||
    err instanceof MigrationDriftError ||
    err instanceof MigrationDestructiveError ||
    err instanceof MigrationProjectionFillError ||
    err instanceof MigrationBackfillDiscardedError ||
    err instanceof MigrationShapeChangeError ||
    err instanceof MigrationMoveCycleError ||
    err instanceof MigrationSqlScopeError ||
    err instanceof MigrationRowSecurityError
  );
}

/** Run `body`, reporting a migration refusal as a clean failure. */
async function migrationCommand(
  file: string,
  body: () => Promise<boolean>,
  /** Said after a refusal whose own text names another command. */
  onRefusal?: string,
): Promise<boolean> {
  try {
    return await body();
  } catch (err) {
    if (isMigrationRefusal(err)) {
      console.error(`${file}: ${refusalText(err)}`);
      if (onRefusal && err instanceof MigrationDestructiveError) console.error(onRefusal);
      return false;
    }
    throw err;
  }
}

/** `ddd migrate add` — diff the model against each chain's head and append
 *  the result.  Returns false on any error (already printed). */
async function runMigrateAdd(
  name: string,
  file: string,
  options: { allowDestructive?: boolean; allWarnings?: boolean },
): Promise<boolean> {
  const loom = await loadValidProject(file, options.allWarnings);
  if (!loom) return false;
  return migrationCommand(file, async () => {
    const migrationWarnings: MigrationWarning[] = [];
    const entries = recordPendingMigrations(loom, readMigrationChainOrEmpty(file), {
      name,
      now: utcVersionNow(),
      allowDestructive: options.allowDestructive,
      warnings: migrationWarnings,
    });
    printMigrationWarnings(migrationWarnings);
    if (entries.length === 0) {
      console.log("No schema changes since the last recorded migration.");
      return true;
    }
    for (const written of writeChainEntries(file, entries)) {
      console.log(`  recorded  ${relPath(written)}`);
    }
    return true;
  });
}

/** `ddd migrate status` — what the chain records against what the model
 *  describes.  Fails only when `migrations/` cannot be read as its chains. */
async function runMigrateStatus(
  file: string,
  options: { json?: boolean; allWarnings?: boolean },
): Promise<boolean> {
  const loom = await loadValidProject(file, options.allWarnings);
  if (!loom) return false;
  return migrationCommand(file, async () => {
    const files = readChainFiles(file);
    const forked = files ? parseForkedChain(files) : null;
    if (forked) {
      const heads = forked.forks.map((f) =>
        f.tails[0].length === 0
          ? `${MIGRATIONS_DIR}/${entryPath(f.tails[1][0]!)} shares its version with another chain's entry`
          : `${MIGRATIONS_DIR}/${chainDirOf(f)}/ has two heads: ${entryPath(f.tails[0].at(-1)!)} and ${entryPath(f.tails[1].at(-1)!)}`,
      );
      throw new MigrationChainError(
        `${heads.join("; ")}. ` +
          "Run `ddd migrate rebase <file.ddd>` to record the later one again on top of the other.",
      );
    }
    const chain = files ? parseChain(files) : EMPTY_CHAIN;
    const { modules, spentBlocks, reshapeBackups } = migrationStatus(loom, chain);
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            recorded: files !== undefined,
            entries: chain.entries.length,
            head: chain.entries.at(-1)?.version ?? null,
            modules: modules.map(({ destructiveMessage: _, ...m }) => m),
            spentBlocks,
            reshapeBackups,
          },
          null,
          2,
        ),
      );
      return true;
    }
    if (!files) {
      console.log(
        `No ${MIGRATIONS_DIR}/ yet: \`generate\` derives each chain's initial migration from the model. ` +
          `Run \`ddd migrate add initial ${file}\` to start recording.`,
      );
    } else {
      const head = chain.entries.at(-1);
      console.log(
        `${MIGRATIONS_DIR}/: ${chain.entries.length} recorded migration(s)` +
          (head ? `, newest ${head.version} (${head.chain} ${head.module} ${head.name})` : ""),
      );
    }
    const label = (m: { chain: string; module: string }) => `${m.chain} ${m.module}`;
    const width = Math.max(0, ...modules.map((m) => label(m).length));
    for (const m of modules) {
      const state =
        m.unrecordedSteps === 0
          ? m.head
            ? `up to date at ${m.head.version} ${m.head.name}`
            : "no tables"
          : `${m.unrecordedSteps} unrecorded step(s)${m.head ? "" : " (its Initial)"}${m.destructive ? ", destructive" : ""}`;
      console.log(`  ${label(m).padEnd(width)}  ${state}`);
    }
    if (files && modules.some((m) => m.unrecordedSteps > 0)) {
      console.log(
        modules.some((m) => m.destructive)
          ? `Record them with \`ddd migrate add <name> ${file} --allow-destructive\` once the data loss is intended.`
          : `Record them with \`ddd migrate add <name> ${file}\`.`,
      );
    }
    for (const b of spentBlocks) console.log(`  ${b}`);
    if (reshapeBackups.length > 0) {
      console.log(
        `Held from a reshape: ${reshapeBackups.join(", ")}. Once every database has its rows copied, ` +
          `and with no other change pending, drop with \`ddd migrate add <name> ${file} --allow-destructive\`.`,
      );
    }
    return true;
  });
}

/** `ddd migrate remove` — delete the newest entry of any chain (always the
 *  head of its own chain), so that chain's previous entry is its baseline
 *  again.  Newest overall rather than per chain: it is the one a mistaken
 *  `migrate add` just wrote, and it takes no chain name to pick.  It reads the
 *  chain and not the model, so it still undoes while the model has errors. */
async function runMigrateRemove(file: string): Promise<boolean> {
  return migrationCommand(file, async () => {
    const chain = readMigrationChain(file);
    const head = chain?.entries.at(-1);
    if (!chain || !head) {
      console.error(`${file}: there is no recorded migration to remove.`);
      return false;
    }
    for (const removed of deleteChainEntries(file, [head])) {
      console.log(`  removed   ${relPath(removed)}`);
    }
    const key = entryChainKey(head);
    const now = chain.entries
      .slice(0, -1)
      .filter((e) => entryChainKey(e) === key)
      .at(-1);
    console.log(
      now
        ? `${MIGRATIONS_DIR}/${chainDirOf(head)}/ head is now ${now.version} ${now.name}.`
        : `${MIGRATIONS_DIR}/${chainDirOf(head)}/ is now empty.`,
    );
    console.log(
      "Remove only a migration no database has applied; an applied one stays, and a fix is a new migration.",
    );
    return true;
  });
}

/** `ddd migrate rebase` — after a merge leaves two heads, delete one tail and
 *  record the model's changes again on top of the other. */
async function runMigrateRebase(
  file: string,
  options: { move?: string; name?: string; allowDestructive?: boolean; allWarnings?: boolean },
): Promise<boolean> {
  const loom = await loadValidProject(file, options.allWarnings);
  if (!loom) return false;
  const hint =
    `While the chain has two heads, \`migrate add\` cannot record it: ` +
    `the flag goes on \`ddd migrate rebase ${file} --allow-destructive\`.`;
  const rebase = async (): Promise<boolean> => {
    const files = readChainFiles(file) ?? [];
    const forked = parseForkedChain(files);
    if (!forked) {
      parseChain(files);
      console.log("Every chain has one head; there is nothing to rebase.");
      return true;
    }
    // Every forked chain drops the tail on the same side: the later-recorded
    // one by default, or the side of the tail `--move` names.
    let pick: 0 | 1 = 1;
    if (options.move) {
      const side = forked.forks
        .flatMap((f) => f.tails.map((t, i) => (t[0]?.version === options.move ? i : -1)))
        .find((i) => i >= 0);
      if (side === undefined) {
        const starts = forked.forks.flatMap((f) => f.tails.flatMap((t) => t[0]?.version ?? []));
        throw new MigrationChainError(
          `--move ${options.move} names no tail's first migration; the tails start at ${starts.join(", ")}.`,
        );
      }
      pick = side === 0 ? 0 : 1;
    }
    const { kept, moved } = dropForkTails(forked, pick);
    const allowDestructive =
      options.allowDestructive === true || moved.some((e) => e.allowDestructive);
    const name =
      options.name ?? kebabName(moved.find((e) => e.name !== "Initial")?.name ?? "Initial");
    const warnings: MigrationWarning[] = [];
    const entries = recordPendingMigrations(loom, kept, {
      name,
      now: utcVersionNow(),
      allowDestructive,
      // Only when the dropped tail held that drop itself.
      dropReshapeBackups: moved.some((e) =>
        e.steps.some((s) => s.op === "dropTable" && isReshapeBackup(s.name)),
      ),
      warnings,
    });
    printMigrationWarnings(warnings);
    for (const removed of deleteChainEntries(file, moved)) {
      console.log(`  removed   ${relPath(removed)}`);
    }
    for (const written of writeChainEntries(file, entries)) {
      console.log(`  recorded  ${relPath(written)}`);
    }
    if (entries.length === 0) {
      console.log(
        "The other branch's migrations already record every change; nothing to re-record.",
      );
    }
    return true;
  };
  return migrationCommand(file, rebase, hint);
}

/** Registers `ddd migrate` on the CLI program. */
export function registerMigrateCommand(program: Command): void {
  const migrate = program
    .command("migrate")
    .description(
      "Record schema changes in the migration chains (migrations/ beside the .ddd: one chain per context, one per deployable)",
    );

  migrate
    .command("add <name> <file>")
    .description(
      "Record the model's schema changes since each chain's head as a new migration named <name> (kebab-case) in every chain that changed. See docs/migrations.md.",
    )
    .option(
      "--allow-destructive",
      "permit destructive steps (column/table drops, NOT-NULL adds without a default on a populated table, reshapes); recorded in the migration. Off by default a destructive change aborts.",
    )
    .option(ALL_WARNINGS_FLAG, ALL_WARNINGS_HELP)
    .action(
      async (
        name: string,
        file: string,
        options: { allowDestructive?: boolean; allWarnings?: boolean },
      ) => {
        process.exit((await runMigrateAdd(name, file, options)) ? 0 : 1);
      },
    );

  migrate
    .command("status <file>")
    .description(
      "Show what the migration chains record against what the model describes: each context's and each deployable's chain head and any unrecorded schema change. Fails only when migrations/ cannot be read as its chains.",
    )
    .option("--json", "print the status as JSON")
    .option(ALL_WARNINGS_FLAG, ALL_WARNINGS_HELP)
    .action(async (file: string, options: { json?: boolean; allWarnings?: boolean }) => {
      process.exit((await runMigrateStatus(file, options)) ? 0 : 1);
    });

  migrate
    .command("remove <file>")
    .description(
      "Delete the newest migration of any chain, so the next `migrate add` diffs that chain against the one before it. Only for a migration no database has applied.",
    )
    .action(async (file: string) => {
      process.exit((await runMigrateRemove(file)) ? 0 : 1);
    });

  migrate
    .command("rebase <file>")
    .description(
      "After a merge leaves a chain with two heads, delete the later-recorded branch's migrations in every forked chain and record the model's changes again on top of the other's.",
    )
    .option("--move <version>", "move the branch whose first migration has this version instead")
    .option(
      "--name <name>",
      "kebab-case name for the re-recorded migration (default: the moved one's)",
    )
    .option(
      "--allow-destructive",
      "permit destructive steps in the re-recorded migration, when the merged model drops what the other branch recorded",
    )
    .option(ALL_WARNINGS_FLAG, ALL_WARNINGS_HELP)
    .action(
      async (
        file: string,
        options: {
          move?: string;
          name?: string;
          allowDestructive?: boolean;
          allWarnings?: boolean;
        },
      ) => {
        process.exit((await runMigrateRebase(file, options)) ? 0 : 1);
      },
    );
}
