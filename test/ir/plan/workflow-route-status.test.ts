// `workflowRouteErrorStatuses` is the one answer to "which non-2xx statuses
// does a workflow's command route declare": the shared base table, with the
// 403 and 404 of the handlers the body sends to, the expected-failure arms'
// split statuses, and the still-referenced refusal of a body that sends to a
// deleting handler (`referenced-delete.ts`), and the taken `unique` key.  This pins the plan fact to that
// answer over every command workflow the corpus declares.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { opUnionResponses } from "../../../src/generator/_payload/union-wire.js";
import { callGates, routedGates } from "../../../src/ir/plan/gate-ladder.js";
import { workflowRouteErrorStatuses } from "../../../src/ir/plan/index.js";
import {
  referencedDeleteAnswer,
  workflowReachesDelete,
} from "../../../src/ir/plan/referenced-delete.js";
import { sentHandler } from "../../../src/ir/plan/route-handler.js";
import { bodyCanRepeatKey, uniqueConflictStatus } from "../../../src/ir/plan/unique-conflict.js";
import { sendsIn } from "../../../src/ir/plan/workflow-sends.js";
import { workflowCanAnswerNotFound, workflowIsGuarded } from "../../../src/ir/types/queries.js";
import { mergeContexts } from "../../../src/ir/util/merge-contexts.js";
import { errorStatuses } from "../../../src/ir/util/openapi-errors.js";
import { wireStatusResolver } from "../../../src/ir/util/wire-policy.js";
import {
  commandCreateEntryResult,
  commandCreateResult,
  commandWorkflowsOf,
} from "../../../src/ir/util/workflow-command-route.js";
import { expectReach } from "../../_helpers/census-reach.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

const CORPUS = "test/fixtures/corpus";

describe("workflowRouteErrorStatuses", () => {
  it("equals the base table plus the split arm statuses on every corpus command workflow", async () => {
    let routes = 0;
    let withArms = 0;
    let reachDelete = 0;
    let sending = 0;
    const mismatches: string[] = [];
    for (const f of readdirSync(CORPUS).filter((n) => n.endsWith(".ddd"))) {
      const text = readFileSync(join(CORPUS, f), "utf8").replaceAll(
        "__PLATFORM__",
        platformSource("node"),
      );
      let loom: Awaited<ReturnType<typeof buildLoomModel>>;
      try {
        loom = await buildLoomModel(text);
      } catch {
        continue; // a fixture refused on `node` has no node route to compare
      }
      for (const ctx of enrichedContexts(loom)) {
        for (const wf of commandWorkflowsOf(ctx)) {
          routes++;
          const result = commandCreateResult(wf);
          const split =
            result?.type.kind === "union" && commandCreateEntryResult(wf)
              ? opUnionResponses(result.type.variants, ctx)
              : undefined;
          if (split && split.errorStatuses.length > 0) withArms++;
          // A gated `remove` in the body answers 403 like a `requires` does.
          const gatedRemove = wf.statements.some(
            (st) => st.kind === "repo-delete" && callGates(st, ctx, "in-process").length > 0,
          );
          // So does a gated handler the body sends to, and its missing row is
          // this route's 404.
          const sent = sendsIn(wf.statements).flatMap((send) => {
            const routed = send.context === ctx.name ? sentHandler(ctx, send.record) : undefined;
            return routed ? [routed] : [];
          });
          if (sent.length > 0) sending++;
          const sentGated = sent.some((r) => routedGates(r, ctx).length > 0);
          const sentMisses = sent.some((r) => workflowCanAnswerNotFound(r.handler, ctx));
          if (workflowReachesDelete(wf, [ctx])) reachDelete++;
          const expected = [
            ...new Set([
              ...errorStatuses(
                "workflow",
                workflowIsGuarded(wf) || gatedRemove || sentGated,
                wireStatusResolver(ctx.structuralErrorStatuses),
                { readsAggregate: workflowCanAnswerNotFound(wf, ctx) || sentMisses },
              ),
              ...(split?.errorStatuses.map((s) => s.status) ?? []),
              ...(workflowReachesDelete(wf, [ctx]) ? [referencedDeleteAnswer(ctx).status] : []),
              ...(wf.creates.some((c) => c.rateLimit) ? [429] : []),
              // A create or write under a `unique` key answers the taken key.
              ...(wf.creates.some(
                (c) => c.triggerKind === "command" && bodyCanRepeatKey(c.statements, [ctx]),
              )
                ? [uniqueConflictStatus(ctx.structuralErrorStatuses)]
                : []),
            ]),
          ].sort((a, b) => a - b);
          const got = workflowRouteErrorStatuses(wf, ctx);
          if (JSON.stringify(got) !== JSON.stringify(expected)) {
            mismatches.push(`${f} ${ctx.name}.${wf.name}: ${got} vs ${expected}`);
          }
        }
      }
    }
    expectReach("corpus command workflows", routes, 70);
    expectReach("corpus command workflows with error arms", withArms, 2);
    expectReach("corpus command workflows reaching a delete", reachDelete, 1);
    expectReach("corpus command workflows sending to a handler", sending, 50);
    expect(mismatches).toEqual([]);
  }, 300_000);

  it("answers the same for a context and for the deployable's merged view of it", async () => {
    // A merged context keeps its first member's name, so the sender's context
    // and the record's are not found there by name.
    const loom = await buildLoomModel(`
      system S {
        subdomain D {
          context First has handlers { aggregate A is optimisticallyConcurrent, has crud { n: int } }
          context Second has handlers {
            aggregate B is optimisticallyConcurrent, has crud { n: int  operation bump() { n := n + 1 } }
            workflow Bump { create(b: B id) { send BumpBCommand { id: b } } }
          }
        }
      }`);
    const contexts = enrichedContexts(loom);
    const second = contexts.find((c) => c.name === "Second")!;
    const wf = second.workflows[0]!;
    const alone = workflowRouteErrorStatuses(wf, second);
    expect(alone).toContain(404);
    expect(workflowRouteErrorStatuses(wf, mergeContexts(contexts))).toEqual(alone);
    expect(workflowRouteErrorStatuses(wf, second, contexts)).toEqual(alone);
  });
});
