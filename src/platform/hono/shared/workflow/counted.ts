// The gates and the count of a rate-limited entry, ahead of its transaction.

import { ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import { renderWorkflowStmtChunks } from "../../../../generator/_workflow/stmt-target.js";
import { NODE_MODULES } from "../../../../generator/typescript/layout.js";
import { type BodyEntry, bodyGatePlan } from "../../../../ir/plan/gate-ladder.js";
import { byIdLoadScope } from "../../../../ir/plan/index.js";
import { gatesAheadOfCount } from "../../../../ir/plan/rate-limit.js";
import {
  type BoundedContextIR,
  exprUsesCurrentUser,
  type RateLimitIR,
  type WorkflowIR,
  type WorkflowStmtIR,
} from "../../../../ir/types/loom-ir.js";
import { untestedPrincipalReads } from "../../../../ir/util/principal-presence.js";
import { bodyActs } from "../body-acts.js";
import { WORK } from "../body-frame.js";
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
  const pad = "      ";
  const plan = bodyGatePlan(h.statements, ctx, env.door, env.entry);
  const acts = bodyActs({
    ctx,
    statements: h.statements,
    saves: h.savesAtExit,
    params: h.params,
    handleOf,
  });
  const target = honoWorkflowStmtTarget(
    ctx,
    plan,
    env.paramExprs,
    byIdLoadScope(h, ctx),
    acts,
    "this",
    undefined,
    env.crossOrg,
    handleOf,
    undefined,
    undefined,
    undefined,
    acts,
  );
  const rendered = [
    ...renderWorkflowStmtChunks(gates, target, pad).flat(),
    ...target.gatesAhead(h.statements, pad),
  ];
  const own = acts.open(repos, pad);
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
  const counted = ref(tsNamed(NODE_MODULES.work, "counted"));
  return [`${pad}await ${counted}(${WORK}, async () => {`, ...takes, `${pad}});`].join("\n");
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
  // A key that tests for a caller counts nobody by something the request chose.
  // Those counts have a bucket of their own, or a visitor could use up a member's.
  const forBoth = exprUsesCurrentUser(limit.key) && untestedPrincipalReads(limit.key).length === 0;
  const own = JSON.stringify(limit.bucket);
  const bucket = forBoth
    ? `currentUser == null ? ${JSON.stringify(`${limit.bucket}#visitor`)} : ${own}`
    : own;
  return `${pad}${inDispatch ? "if (__entry) " : ""}await ${WORK}.run((db) => ${count}(db, ${bucket}, String(${key}), ${limit.max}, ${limit.windowMs}));`;
}
