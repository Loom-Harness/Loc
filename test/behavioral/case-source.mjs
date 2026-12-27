// A behavioural case's `.ddd`, the translator tree beside it, and the
// hand-written extern implementations a corpus fixture ships.
//
// A rule is NAMED and its English sentence lives in `locales/en/<Ctx>.json`
// next to the `.ddd` (`ddd generate` reads that tree).  The runners hold a case
// as a SOURCE STRING they write into a work dir before invoking the CLI, so the
// tree has to be carried along with the string — otherwise the generated
// backend answers the name-derived sentence instead of the authored one and the
// wire golden it is diffed against moves.  This module is the one place that
// knows the arrangement; dependency-free (fs only) like `registers.mjs`.

import { withAuthBlock } from "../../scripts/codemod-auth-block.mjs";
import { cpSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The `locales/` directory beside `dddPath`, or `undefined` when it has none. */
export function localesBeside(dddPath) {
  const dir = join(dirname(dddPath), "locales");
  return existsSync(dir) ? dir : undefined;
}

/** Copy `locales` (a case's translator tree) to `<destDir>/locales`, replacing
 *  what is there.  No-op for a case without one. */
export function copyLocales(locales, destDir) {
  if (!locales) return;
  const dest = join(destDir, "locales");
  rmSync(dest, { recursive: true, force: true });
  cpSync(locales, dest, { recursive: true });
}

/** Write `source` to `srcPath` and its translator tree beside it — what every
 *  runner does with a case before `ddd generate system <srcPath>`.  A model
 *  that signs callers in without an `auth { … }` block gets the one-line one. */
export function writeCaseSource(srcPath, source, locales) {
  writeFileSync(srcPath, withAuthBlock(source));
  copyLocales(locales, dirname(srcPath));
}

/** The hand-written extern implementation tree a corpus fixture ships for one
 *  backend (`hatches/<id>/<backend>/` beside the corpus), or `undefined`.  Its
 *  files sit at the paths `ddd scaffold` writes them to under the output dir,
 *  so copying the tree in before `scaffold` makes `scaffold` keep them and
 *  `generate` wire them, exactly as it treats a user's filled-in file.  A tree
 *  whose paths drift from the generated layout fails loudly: `scaffold` then
 *  writes the stub, which answers 501. */
export function hatchesBeside(dddPath, id, backend) {
  const dir = join(dirname(dddPath), "hatches", id, backend);
  return existsSync(dir) ? dir : undefined;
}

/** Copy a case's hatch tree into the generation output dir — what a runner
 *  does before `ddd scaffold`.  No-op for a case without one. */
export function copyHatches(hatches, genDir) {
  if (!hatches) return;
  cpSync(hatches, genDir, { recursive: true });
}
