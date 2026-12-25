// The gates and the count of a rate-limited entry, ahead of its transaction.

import { ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import { renderWorkflowStmtChunks } from "../../../../generator/_workflow/stmt-target.js";
import { NODE_MODULES } from "../../../../generator/typescript/layout.js";
import { openRepository } from "../../../../generator/typescript/open-repository.js";
import { type BodyEntry, bodyGatePlan } from "../../../../ir/plan/gate-ladder.js";
import { byIdLoadScope } from "../../../../ir/plan/index.js";
import { gatesAheadOfCount } from "../../../../ir/plan/rate-limit.js";
import type {
  BoundedContextIR,
  RateLimitIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../../../ir/types/loom-ir.js";
import {
  collectReposForWorkflow,
  mergeHandlerReadRepoRepos,
  readScopeOf,
  renderExprWithParams,
  repoHandles,
} from "./shared.js";
import { honoWorkflowStmtTarget } from "./statements.js";

export interface CountedEntry {
  readonly lines: string[];
  /** How many of the body's leading statements `lines` runs, which the body
   *  then leaves out. */
  readonly gates: number;
  /** Whether `lines` also runs the request-only gates of the operations the
   *  body calls, which its loads then leave out (`gatesTakenAhead`). */
  readonly counts: boolean;
}

/** The header gates of a counted entry and then its count, both ahead of the
 *  body's transaction: a caller the gates refuse uses no quota, and a body
 *  that fails keeps its count.  Nothing for an entry with no limit. */
export function countedEntryLines(
  h: {
    readonly statements: WorkflowStmtIR[];
    readonly savesAtExit: WorkflowIR["savesAtExit"];
    readonly params: readonly { name: string }[];
    readonly limits: readonly RateLimitIR[];
  },
  ctx: BoundedContextIR,
  env: {
    readonly paramExprs: Map<string, string>;
    readonly door: "request" | "start";
    readonly entry?: BodyEntry;
    readonly crossOrg: ReadonlySet<WorkflowStmtIR>;
    readonly principal: boolean;
    readonly inDispatch: boolean;
  },
): CountedEntry {
  if (h.limits.length === 0) return { lines: [], gates: 0, counts: false };
  const gates = gatesAheadOfCount(h.statements);
  const handleOf = repoHandles([gates], h.params);
  const repos = mergeHandlerReadRepoRepos(
    collectReposForWorkflow({ statements: gates, savesAtExit: [] }),
    gates,
    [],
    ctx,
  );
  const pad = repos.length > 0 ? "      " : "    ";
  const plan = bodyGatePlan(h.statements, ctx, env.door, env.entry);
  const target = honoWorkflowStmtTarget(
    ctx,
    plan,
    env.paramExprs,
    byIdLoadScope(h, ctx),
    "db",
    "this",
    undefined,
    undefined,
    env.principal,
    env.crossOrg,
    handleOf,
  );
  const rendered = [
    ...renderWorkflowStmtChunks(gates, target, pad).flat(),
    ...h.statements
      .flatMap((s) => [...plan.beforeLoad(s)])
      .map((g) => target.hoistedGateLine(g, pad)),
  ];
  const own = repos.map(
    (r) =>
      `${pad}const ${handleOf(r.repoName)} = ${openRepository(`${r.aggName}Repository`, "db", "events")};`,
  );
  return {
    gates: gates.length,
    counts: true,
    lines: [
      ...(own.length > 0 ? ["    {", ...own, ...rendered, "    }"] : rendered),
      countLines(
        h.limits.map((l) => takeLine(l, ctx, env.paramExprs, "      ", env.inDispatch)),
        "    ",
      ),
    ],
  };
}

/** An entry's counts, taken ahead of the request's transaction when the
 *  request has a key (`counted`). */
export function countLines(takes: readonly string[], pad: string): string {
  const counted = ref(tsNamed(NODE_MODULES.requestTransaction, "counted"));
  return [`${pad}await ${counted}(db, async () => {`, ...takes, `${pad}});`].join("\n");
}

/** The count of a `rateLimited` clause.  A `dispatch<Record>` counts only when
 *  the route calls it (`__entry`): a body that sends the record is itself the
 *  entry of its request. */
export function takeLine(
  limit: RateLimitIR,
  ctx: BoundedContextIR,
  paramExprs: Map<string, string>,
  pad: string,
  inDispatch = false,
): string {
  const count = ref(tsNamed(NODE_MODULES.rateLimit, "countCall"));
  const key = renderExprWithParams(limit.key, paramExprs, "this", readScopeOf(ctx));
  return `${pad}${inDispatch ? "if (__entry) " : ""}await ${count}(db, ${JSON.stringify(limit.bucket)}, String(${key}), ${limit.max}, ${limit.windowMs});`;
}
