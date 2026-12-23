import * as fs from "node:fs";
import * as path from "node:path";

/** What one generate run read: the `.ddd` files of the import graph, and the
 *  directories read whole (`migrations/`, the locales tree), which need not
 *  exist yet. */
export interface WatchInputs {
  files: string[];
  trees: string[];
}

interface Scan {
  /** One line per input, with its mtime and size.  Equal text ⇒ nothing to redo. */
  signature: string;
  /** The directories whose events can change the signature. */
  dirs: Set<string>;
}

/** Stat every input.  Watching works on directories (an editor that saves by
 *  renaming replaces the file a file watcher holds, and a `migrations/` or an
 *  imported file may not exist yet), so events carry noise — the output folder
 *  can sit inside a watched one.  The signature is what filters it. */
export function scanInputs({ files, trees }: WatchInputs): Scan {
  const lines = new Set<string>();
  const dirs = new Set<string>();
  const note = (file: string) => {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    lines.add(st ? `${file} ${st.mtimeMs} ${st.size}` : `${file} missing`);
  };
  const exists = (dir: string) => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory();
  const list = (dir: string) => (exists(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []);
  const walk = (dir: string) => {
    if (!exists(dir)) return;
    dirs.add(dir);
    for (const e of list(dir)) {
      const child = path.join(dir, e.name);
      if (e.isDirectory()) walk(child);
      else note(child);
    }
  };
  for (const file of files) {
    note(file);
    const dir = path.dirname(file);
    if (!exists(dir)) continue;
    dirs.add(dir);
    // A sibling `.ddd` counts: an import may name a file that does not exist yet.
    for (const e of list(dir)) {
      if (e.isFile() && e.name.endsWith(".ddd")) note(path.join(dir, e.name));
    }
  }
  for (const tree of trees) {
    if (exists(tree)) {
      walk(tree);
      continue;
    }
    // Not there yet: watch the nearest directory that is, to see it appear.
    let up = path.dirname(tree);
    while (!exists(up) && path.dirname(up) !== up) up = path.dirname(up);
    dirs.add(up);
    lines.add(`${tree} missing`);
  }
  return { signature: [...lines].sort().join("\n"), dirs };
}

/** Run once, then again whenever an input of the last run changes.  `run`
 *  reports its inputs through `onInputs` as soon as it has loaded them, so a
 *  run that fails afterwards still moves the watch, and a change made while it
 *  runs is picked up.  Never resolves. */
export async function watchInputs(
  initial: WatchInputs,
  run: (onInputs: (inputs: WatchInputs) => void) => Promise<void>,
): Promise<never> {
  let inputs = initial;
  let seen = "";
  let watchers: fs.FSWatcher[] = [];
  let timer: NodeJS.Timeout | undefined;
  let inFlight = false;

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void cycle(), 100);
  };
  const arm = (dirs: Set<string>) => {
    for (const w of watchers) w.close();
    watchers = [...dirs].map((dir) => fs.watch(dir, schedule).on("error", schedule));
  };
  const cycle = async () => {
    // The run in flight compares signatures when it ends.
    if (inFlight || scanInputs(inputs).signature === seen) return;
    inFlight = true;
    try {
      do {
        seen = scanInputs(inputs).signature;
        await run((next) => {
          inputs = next;
          seen = scanInputs(next).signature;
        });
        arm(scanInputs(inputs).dirs);
      } while (scanInputs(inputs).signature !== seen);
    } finally {
      inFlight = false;
    }
  };

  await cycle();
  return new Promise<never>(() => {});
}
