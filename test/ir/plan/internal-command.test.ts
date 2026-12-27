// The api may serve an operation by the same answer on both sides of the
// pipeline: the scaffolds ask `isServedOperation` on the source
// (`src/language/served-operation.ts`), the checks ask `internalCommandOf` on
// the lowered model (`src/ir/plan/internal-command.ts`).

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { internalCommandOf } from "../../../src/ir/plan/internal-command.js";
import { isMacroEmitted } from "../../../src/ir/types/origin.js";
import {
  isAggregate,
  isBoundedContext,
  isCreate,
  isDestroy,
  isOperation,
} from "../../../src/language/generated/ast.js";
import { isServedOperation } from "../../../src/language/served-operation.js";
import { lowerFirst } from "../../../src/util/naming.js";
import { parseString } from "../../_helpers/parse.js";
import { corpusSourceFor } from "../../fixtures/corpus/harness.js";
import { CORPUS } from "../../fixtures/corpus/manifest.js";

describe("whether an api may serve an operation", () => {
  it("is one answer, over every operation of the corpus", { timeout: 300_000 }, async () => {
    const disagree: string[] = [];
    let operations = 0;
    let internal = 0;
    for (const f of CORPUS.filter((x) => x.backends.includes("node"))) {
      const { model } = await parseString(corpusSourceFor(f.id, "node"));
      const loom = enrichLoomModel(lowerModel(model));
      const contexts = loom.systems.flatMap((s) => s.subdomains.flatMap((d) => d.contexts));
      const source = new Map<string, boolean>();
      for (const n of AstUtils.streamAllContents(model)) {
        if (!(isOperation(n) || isCreate(n) || isDestroy(n)) || !isAggregate(n.$container))
          continue;
        const ctx = AstUtils.getContainerOfType(n, isBoundedContext);
        const name = n.name ?? (isCreate(n) ? "create" : "destroy");
        source.set(`${ctx?.name}/${n.$container.name}.${name}`, isServedOperation(n));
      }
      const routed = new Set<string>(
        loom.systems.flatMap((s) =>
          s.apis.flatMap((a) =>
            a.routes.flatMap((r) => (r.binding.kind === "send" ? [r.binding.record] : [])),
          ),
        ),
      );
      for (const ctx of contexts) {
        for (const h of ctx.commandHandlers ?? []) {
          if (!isMacroEmitted(h.origin)) continue;
          // The scaffold names a handler after what it runs (`CreateOrder`).
          const ran = h.statements.flatMap((s) => {
            if (s.kind === "op-call") return [`${s.aggName}.${s.op}`];
            if (s.kind !== "factory-let" && s.kind !== "repo-delete") return [];
            return [`${s.aggName}.${lowerFirst(h.name.slice(0, -s.aggName.length))}`];
          })[0];
          const served = ran === undefined ? undefined : source.get(`${ctx.name}/${ran}`);
          if (served === undefined) continue;
          operations++;
          if (!served) internal++;
          const allowed = internalCommandOf(ctx, h.name) === undefined;
          if (allowed !== served || (routed.has(h.name) && !served))
            disagree.push(`${f.id}: ${ctx.name}.${h.name}`);
        }
      }
    }
    expect(disagree).toEqual([]);
    expect(operations).toBeGreaterThan(200);
    expect(internal).toBeGreaterThanOrEqual(4);
  });
});
