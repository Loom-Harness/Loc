// The half of the rename refusal that needs the model lowered.  The rename
// provider refuses what the language validators would report; this adds the
// errors only the IR checks see (a retrieval's sort path, a `test e2e` request
// body), so a toolkit rename never answers with a model that stopped
// validating.

import type { ValidateReport } from "../diagnostics/contract.js";
import { introduced, type Problem } from "../language/lsp/rename-check.js";
import { validate } from "./index.js";

/** How a model text is checked: alone, or in place of a project's entry file. */
export type CheckSource = (source: string) => Promise<ValidateReport>;

async function errorsOf(source: string, check: CheckSource): Promise<Problem[]> {
  const report = await check(source);
  return report.diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => ({
      // the file of a project's diagnostic, so the refusal points into it
      message: d.file ? `${d.file.split(/[\\/]/).pop()}: ${d.message}` : d.message,
      ...(d.range ? { line: d.range.start.line + 1 } : {}),
    }));
}

/** Why renaming `oldName` to `newName` may not turn `source` into `renamed`,
 *  naming every error it would introduce; `undefined` when it may. */
export async function renameRefusal(
  source: string,
  renamed: string,
  oldName: string,
  newName: string,
  check: CheckSource = validate,
): Promise<string | undefined> {
  // The unedited source is built last, so its plurals are the installed ones.
  const after = await errorsOf(renamed, check);
  const broken = introduced(await errorsOf(source, check), after, oldName, newName);
  if (broken.length === 0) return undefined;
  const sites = broken.map((p) => `  ${p.line ? `line ${p.line}: ` : ""}${p.message}`);
  return (
    `renaming '${oldName}' to '${newName}' would leave the model invalid — a site naming it ` +
    `cannot be rewritten, or the new name is taken:\n${sites.join("\n")}`
  );
}
