// Cells that validate clean and do not compile, each group owned by an issue.
//
// The list only shrinks.  A fix deletes its group in the same change: a cell
// that no longer fails the way its group says fails the gate.  A new failure is
// fixed, or refused with a `loom.*` diagnostic, not added here.  A cell can be
// in two groups when two defects meet in it.

import type { KnownFailure } from "./register.js";

export const KNOWN_FAILURES: readonly KnownFailure[] = [
  // ── Node: an author's name an emitter's own local takes ─────────────────
  {
    issue: "#7733",
    what: "the emitter's local and the author's binding meet in one function",
    error:
      /(?:routes|dispatch|workflows)\.ts:\d+ TS(?:2300|2322|2339|2345|2349|2448|2451|2454|2698|2721|7006|7022|18047) /,
    cells: [
      "name/{workflowLet,workflowParam}.body",
      "name/{workflowLet,workflowParam}.tx",
      "name/reactorLet.state",
      "name/commandHandlerLet.tx",
      "name/handlerParam.{params,tx}",
      "name/queryHandlerLet.params",
      "name/pagedHandlerParam.{hRepository,result}",
    ],
  },

  {
    issue: "#7733",
    what: "a repository's variable, its aggregate's plural, meets the emitter's local",
    error:
      /(?:routes|dispatch|services)\.ts:\d+ TS(?:2300|2339|2345|2349|2448|2451|2454|2554|7006|7022) /,
    cells: ["lowered/plural.{Db,Events,Query,R,Result,Tx,V}"],
  },

  // ── Node: a type name the modules it lands in already hold ──────────────
  {
    issue: "#8065",
    what: "an author's type named like one the workflows module also holds",
    error: /^(?:host\/app|host\/boot|host\/workflows)\.ts:\d+ TS\d+ /,
    cells: ["landing/event.NoopDomainEventDispatcher"],
  },
];
