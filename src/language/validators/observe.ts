// Where a read join point may stand.
//
// `onRead` and `onDisclose` run at a response, with the served row in `served`
// and no host row; `onCreate`, `onUpdate` and `onDelete` run in a save, with
// the row in `this`.  One body cannot be both, so an `observe` member lists
// join points of one kind (`loom.observe-mixed-join-points`).  A tag list
// chooses among the fields disclosed, so it belongs to `onDisclose` alone
// (`loom.observe-tags-misplaced`).  Lowering keeps the two kinds apart
// (`collectObservers`, `collectReadObservers`) and never sees a mixed member.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { observesReads } from "../../util/observe-ambient.js";
import { isObserveDecl, type Model } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

export function checkObserveJoinPoints(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isObserveDecl(node)) continue;
    const writes = node.events.filter((e) => !observesReads([e]));
    if (observesReads(node.events) && writes.length > 0) {
      accept(
        "error",
        diagMessage("loom.observe-mixed-join-points", { writes: writes.join(", ") }),
        { node, property: "events", code: "loom.observe-mixed-join-points" },
      );
    }
    if (node.tags.length > 0 && node.events.some((e) => e !== "onDisclose")) {
      accept(
        "error",
        diagMessage("loom.observe-tags-misplaced", { events: node.events.join(", ") }),
        { node, property: "tags", code: "loom.observe-tags-misplaced" },
      );
    }
  }
}
