// `routeConcurrency` / `handlerConcurrency`: which explicit routes read
// `If-Match` and send an `ETag`, decided by the handler's shape alone.

import { describe, expect, it } from "vitest";
import { handlerConcurrency, routeConcurrency } from "../../../src/ir/plan/route-concurrency.js";
import { routeHandler } from "../../../src/ir/plan/route-handler.js";
import { aggregateIsVersioned } from "../../../src/ir/util/versioned-capability.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SOURCE = (aggregateHeader: string): string => `system S {
  subdomain Notes {
    context Notes has handlers {
      aggregate Note ${aggregateHeader} {
        text: string
        operation rename(t: string) { text := t }
      }
      command Touch { id: Note id }
      commandHandler TouchHandler(cmd: Touch) {
        let n = Note.get(cmd.id)
        n.rename("x")
      }
    }
  }
  api NotesApi has routes(of: Notes) {
    route POST "/touch/{id}" send Notes.Touch
    route POST "/touch" send Notes.Touch
  }
  storage pg { type: postgres }
  resource st { for: Notes, kind: state, use: pg }
  deployable d {
    platform: node
    contexts: [Notes]
    dataSources: [st]
    serves: NotesApi
    port: 4000
  }
}`;

async function facts(aggregateHeader: string) {
  const loom = await buildLoomModel(withPlurals(SOURCE(aggregateHeader)));
  const ctx = enrichedContexts(loom)[0]!;
  const api = loom.systems[0]!.apis[0]!;
  return api.routes.map((route) => {
    const handler = routeHandler(route, ctx)!.handler;
    return {
      key: `${route.method} ${route.path}`,
      route: routeConcurrency(route, ctx, handler),
      handler: handlerConcurrency(ctx, handler),
    };
  });
}

describe("route concurrency plan fact", () => {
  it("a versioned row's write reads If-Match, its read sends the ETag", async () => {
    const by = new Map(
      (await facts("is optimisticallyConcurrent, has crud")).map((f) => [f.key, f]),
    );
    for (const key of [
      "POST /notes/{id}/update",
      "POST /notes/{id}/rename",
      "DELETE /notes/{id}",
    ]) {
      expect(by.get(key)?.route, key).toMatchObject({ readsIfMatch: true, sendsETag: false });
    }
    expect(by.get("GET /notes/{id}")?.route).toMatchObject({
      readsIfMatch: false,
      sendsETag: true,
    });
    expect(by.get("POST /notes")?.route, "a create loads no row").toBeUndefined();
  });

  it("a route whose load id is not a path token takes no part, its handler still does", async () => {
    const by = new Map(
      (await facts("is optimisticallyConcurrent, has crud")).map((f) => [f.key, f]),
    );
    expect(by.get("POST /touch/{id}")?.route).toMatchObject({ readsIfMatch: true });
    const unbound = by.get("POST /touch");
    expect(unbound?.route).toBeUndefined();
    expect(unbound?.handler).toMatchObject({ readsIfMatch: true });
  });

  it("the fact follows the aggregate's own version capability", async () => {
    const loom = await buildLoomModel(withPlurals(SOURCE("has crud")));
    const ctx = enrichedContexts(loom)[0]!;
    const answered = (ctx.commandHandlers ?? []).some((h) => handlerConcurrency(ctx, h));
    expect(answered).toBe(aggregateIsVersioned(ctx.aggregates[0]!));
  });
});
