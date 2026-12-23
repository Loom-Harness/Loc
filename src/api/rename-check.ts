// The half of the rename refusal that needs the model lowered.  The rename
// provider refuses what the language validators would report; this adds the
// errors only the IR checks see (a retrieval's sort path, a `test e2e` request
// body), so a toolkit rename never answers with a model that stopped
// validating.

import { introduced, type Problem } from "../language/lsp/rename-check.js";
import { validate } from "./index.js";

async function errorsOf(source: string): Promise<Problem[]> {
  const report = await validate(source);
  return report.diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => ({ message: d.message, ...(d.range ? { line: d.range.start.line + 1 } : {}) }));
}

/** Why renaming `oldName` to `newName` may not turn `source` into `renamed`,
 *  naming every error it would introduce; `undefined` when it may. */
export async function renameRefusal(
  source: string,
  renamed: string,
  oldName: string,
  newName: string,
): Promise<string | undefined> {
  // The unedited source is built last, so its plurals are the installed ones.
  const after = await errorsOf(renamed);
  const broken = introduced(await errorsOf(source), after, oldName, newName);
  if (broken.length === 0) return undefined;
  const sites = broken.map((p) => `  ${p.line ? `line ${p.line}: ` : ""}${p.message}`);
  return (
    `renaming '${oldName}' to '${newName}' would leave the model invalid — a site naming it ` +
    `cannot be rewritten, or the new name is taken:\n${sites.join("\n")}`
  );
}
