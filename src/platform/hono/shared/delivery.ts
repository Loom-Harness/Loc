// `platform/delivery.ts`: where the events of a `work` go, over the app's dispatcher.
// The durable ones are written in the transaction that raised them; every event is
// handed on in the frame of the tenant it was raised in.

import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { authModule, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { lines } from "../../../util/code-builder.js";
import type { WorkPlan } from "./ambient-work.js";

export function renderDelivery(plan: WorkPlan): string {
  return `${lines(
    "// Auto-generated.",
    "// Where the events of a `work` go: to the app's dispatcher.",
    `import type { Delivery, Raised } from "${NODE_MODULES.work}";`,
    "",
    "/** The part of an event dispatcher a `work` uses. */",
    "export interface Dispatcher<E> {",
    "  dispatch(event: E, origin: unknown): Promise<void>;",
    "  recordDurable?(events: readonly E[], tx: unknown, origin: unknown): Promise<E[]>;",
    "}",
    "",
    ...(plan.signIn
      ? [
          "/** Run `body` in the frame of `origin`: the ambient one when it is in the same",
          " *  tenant, so what a request causes stays in the request's log. */",
          "function within<T>(origin: unknown, body: () => Promise<T>): Promise<T> {",
          `  const raisedIn = origin as ${TT.EventOrigin} | null;`,
          `  const here = ${T.currentEventOrigin}()?.tenant ?? null;`,
          "  if (raisedIn === null || (raisedIn.tenant ?? null) === here) return body();",
          `  return ${T.runAsEventOrigin}(raisedIn, body);`,
          "}",
        ]
      : ["const within = <T>(_origin: unknown, body: () => Promise<T>): Promise<T> => body();"]),
    "",
    "export function deliveryOf<E extends { readonly type: string }>(events: Dispatcher<E>): Delivery {",
    "  return {",
    "    async record(raised, tx) {",
    "      if (events.recordDurable === undefined) return raised;",
    "      const rest: Raised[] = [];",
    "      // Neighbours of one origin in one write, so the rows keep the order of the raises.",
    "      for (let from = 0; from < raised.length; ) {",
    "        const { origin } = raised[from]!;",
    "        let to = from + 1;",
    "        while (to < raised.length && raised[to]!.origin === origin) to++;",
    "        const together = raised.slice(from, to);",
    "        const kept: readonly unknown[] = await events.recordDurable(together.map((one) => one.event as E), tx, origin);",
    "        rest.push(...together.filter((one) => kept.includes(one.event)));",
    "        from = to;",
    "      }",
    "      return rest;",
    "    },",
    "    // Logged in the frame that raised it, whichever tenant it is for.",
    "    deliver({ event, origin, on }) {",
    `      if (on) ${renderHonoStoreLogCall("eventDispatched", "event_type: event.type, aggregate: on.aggregate, id: on.id", T.requestLog)}`,
    "      return within(origin, () =>",
    "        events.dispatch(event as E, origin),",
    "      );",
    "    },",
    "    // The dispatcher decides itself which listener's failure to log.",
    "    failed(_raised, error) {",
    "      throw error;",
    "    },",
    "    unwritten(_caller, error) {",
    `      ${T.baseLogger}.error({ event: "settled_write_lost", error: error instanceof Error ? error.message : String(error) });`,
    "    },",
    "  };",
    "}",
  )}\n`;
}

/** `host/reactions.ts`: opens the `work` of one reaction. */
export function renderReactions(plan: WorkPlan): string {
  const origin = plan.signIn ? "origin" : "_origin";
  const from = plan.signIn ? `origin as ${TT.EventOrigin} | null` : "null";
  return `${lines(
    "// Auto-generated.",
    "// A reaction to a delivered event starts here: its `work` runs for the system, in the",
    "// tenant the event was raised in.",
    `import { reactionTo, type StoreCaller } from "${authModule("callers")}";`,
    `import { deliveryOf, type Dispatcher } from "${NODE_MODULES.delivery}";`,
    `import { isWork, type ReactsOn, withWork, type Work } from "${NODE_MODULES.work}";`,
    "",
    "/** Run `body` for an event from `origin`.  What it raises goes to `events`. */",
    "export function reacting<E extends { readonly type: string }, T>(",
    "  on: ReactsOn,",
    "  events: Dispatcher<E>,",
    "  why: string,",
    `  ${origin}: unknown,`,
    "  body: (work: Work<StoreCaller>) => Promise<T>,",
    "): Promise<T> {",
    `  const caller = reactionTo(${from}, why);`,
    "  if (isWork(on)) return on.enter(caller, deliveryOf(events), body);",
    `  return withWork(${plan.several ? `(name) => ${T.onDatabase}(name as never, on)` : "on"}, caller, deliveryOf(events), body);`,
    "}",
  )}\n`;
}
