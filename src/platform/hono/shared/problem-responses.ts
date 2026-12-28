// The refusals a route declares in its `responses`, through the `problems(…)` of
// `platform/problem-details.ts`.

import { T } from "../../../generator/typescript/ts-symbols.js";
import { problemTitle } from "../../../ir/util/openapi-errors.js";

const UNNAMED = problemTitle(0);

/** Every status a route may refuse with, and its reason phrase. */
export const REFUSAL_TITLES: readonly (readonly [number, string])[] = Array.from(
  { length: 200 },
  (_, i) => [400 + i, problemTitle(400 + i)] as const,
).filter(([, title]) => title !== UNNAMED);

const NAMED: ReadonlySet<number> = new Set(REFUSAL_TITLES.map(([status]) => status));

/** One refusal written out: a body or a description of its own. */
export const refusalLine = (
  pad: string,
  status: number,
  description: string,
  schema: string = T.ProblemDetails,
): string =>
  `${pad}${status}: { description: ${JSON.stringify(description)}, content: { "application/problem+json": { schema: ${schema} } } },`;

/** The `responses` entries of `statuses`, each answering a plain problem body.  A
 *  status an `httpStatus` override names that has no reason phrase is written out. */
export function problemResponseLines(pad: string, statuses: readonly number[]): string[] {
  const named = statuses.filter((s) => NAMED.has(s));
  const unnamed = statuses.filter((s) => !NAMED.has(s));
  return [
    ...(named.length > 0 ? [`${pad}...${T.problems}(${named.join(", ")}),`] : []),
    ...unnamed.map((s) => refusalLine(pad, s, problemTitle(s))),
  ];
}
