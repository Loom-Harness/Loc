// A generated node route declares its refusals as `...problems(404, 422)`.  A test of
// what a route declares reads the entries that call stands for.

import { problemTitle } from "../../src/ir/util/openapi-errors.js";

/** `source` with every `...problems(…)` written out as the entries it adds, one per line,
 *  and without the table of reason phrases `problems` reads. */
export function writeOutRefusals(source: string): string {
  return source
    .replace(/^const REFUSALS = \{\n[\s\S]*?^\} as const;\n/gm, "")
    .replace(/^( *)\.\.\.problems\(([\d, ]+)\),$/gm, (_all, pad: string, statuses: string) =>
      statuses
        .split(", ")
        .map(
          (s) =>
            `${pad}${s}: { description: ${JSON.stringify(problemTitle(Number(s)))}, content: { "application/problem+json": { schema: ProblemDetails } } },`,
        )
        .join("\n"),
    );
}

/** `files` with the refusals of every file written out. */
export const withRefusalsWrittenOut = (files: ReadonlyMap<string, string>): Map<string, string> =>
  new Map([...files].map(([path, text]) => [path, writeOutRefusals(text)]));
