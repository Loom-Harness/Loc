// `requestSlotOf` / `routedRequestSlot` / `mergePatchArgs`: which derived request
// an explicit route's handler carries, decided by the record the handler takes
// and the way the handler reads it.

import { describe, expect, it } from "vitest";
import {
  handlerMergePatchRecords,
  handlerPatchedFields,
  mergePatchArgs,
  requestSlotOf,
  routedRequestSlot,
} from "../../../src/ir/plan/request-slot.js";
import { routeHandler } from "../../../src/ir/plan/route-handler.js";
import { walkWorkflowStmtsDeep } from "../../../src/ir/util/walk.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SOURCE = (touchBody: string): string => `system S {
  subdomain Notes {
    context Notes has handlers {
      aggregate Note is optimisticallyConcurrent, has crud {
        text: string
        pokes: int?
        operation rename(t: string) { text := t }
      }
      command Touch { id: Note id }
      commandHandler TouchHandler(cmd: Touch) {
        let n = Note.get(cmd.id)
        ${touchBody}
      }
    }
  }
  api NotesApi has routes(of: Notes) {
    route POST "/touch/{id}" send Notes.Touch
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

async function load() {
  const loom = await buildLoomModel(withPlurals(SOURCE('n.rename("x")')));
  const ctx = enrichedContexts(loom)[0]!;
  return { loom, ctx };
}

describe("request slot plan fact", () => {
  it("names the derived slot a scaffolded record declares the request of", async () => {
    const { ctx } = await load();
    const slots = new Map(
      ctx.payloads
        .filter((p) => p.kind === "command")
        .map((p) => [p.name, requestSlotOf(ctx, p)] as const),
    );
    expect(slots.get("CreateNoteCommand")).toMatchObject({ kind: "create" });
    expect(slots.get("UpdateNoteCommand")?.operation?.name).toBe("update");
    expect(slots.get("RenameNoteCommand")?.operation?.name).toBe("rename");
    expect(slots.get("DestroyNoteCommand"), "a destroy carries no body").toBeUndefined();
    expect(slots.get("Touch"), "a hand-written record is no derived slot").toBeUndefined();
  });

  it("a scaffolded update applies its merge patch; a rename is a plain command", async () => {
    const { ctx } = await load();
    const handler = (name: string) => (ctx.commandHandlers ?? []).find((h) => h.name === name)!;
    expect([...handlerMergePatchRecords(ctx, handler("UpdateNote"))]).toEqual([
      "UpdateNoteCommand",
    ]);
    expect([...handlerPatchedFields(ctx, handler("UpdateNote"))].sort()).toEqual(["pokes", "text"]);
    expect(handlerMergePatchRecords(ctx, handler("RenameNote")).size).toBe(0);
    let calls = 0;
    for (const root of handler("UpdateNote").statements) {
      walkWorkflowStmtsDeep(root, (st) => {
        if (st.kind !== "op-call") return;
        calls++;
        expect(mergePatchArgs(ctx, st)?.map((a) => a.field)).toEqual(["text", "pokes"]);
      });
    }
    expect(calls).toBe(1);
  });

  it("a route carries the slot only when its body is the slot's request", async () => {
    const { loom, ctx } = await load();
    const api = loom.systems[0]!.apis[0]!;
    const by = new Map(
      api.routes.map((r) => [
        `${r.method} ${r.path}`,
        routedRequestSlot(ctx, r, routeHandler(r, ctx)!.handler),
      ]),
    );
    expect(by.get("POST /notes")).toMatchObject({ slot: { kind: "create" }, patched: false });
    expect(by.get("POST /notes/{id}/update")).toMatchObject({
      slot: { kind: "operation" },
      patched: true,
      bodyFields: ["text", "pokes"],
    });
    expect(by.get("POST /notes/{id}/rename")).toMatchObject({ patched: false, bodyFields: ["t"] });
    expect(by.get("POST /touch/{id}"), "a hand-written record").toBeUndefined();
  });
});
