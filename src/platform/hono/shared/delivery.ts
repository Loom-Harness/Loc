// `platform/delivery.ts`: where the events of a `work` go, over the app's dispatcher.
// The durable ones are written in the transaction that raised them; every event is
// handed on in the frame of the tenant it was raised in.

import { jsGlobal } from "../../../generator/_imports/ts.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { authModule, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import { lines } from "../../../util/code-builder.js";
import type { WorkPlan } from "./ambient-work.js";

export function renderDelivery(plan: WorkPlan): string {
  return `${lines(
    "// Auto-generated.",
    "// Where the events of a `work` go: to the app's dispatcher.",
    `import type { Delivery, Raised } from "${NODE_MODULES.work}";`,
    plan.signIn &&
      `import { currentEventOrigin, type EventOrigin, runAsEventOrigin${plan.crossTenant ? ", runAsRaised" : ""} } from "${authModule("middleware")}";`,
    "",
    "/** The part of an event dispatcher a `work` uses. */",
    "export interface Dispatcher<E> {",
    "  dispatch(event: E): Promise<void>;",
    "  recordDurable?(events: readonly E[], tx: unknown): Promise<E[]>;",
    "}",
    "",
    ...(plan.signIn
      ? [
          "/** Run `body` in the frame of `origin`: the ambient one when it is in the same",
          " *  tenant, so what a request causes stays in the request's log. */",
          "function within<T>(origin: unknown, body: () => Promise<T>): Promise<T> {",
          "  const raisedIn = origin as EventOrigin | null;",
          "  const here = currentEventOrigin()?.tenant ?? null;",
          "  if (raisedIn === null || (raisedIn.tenant ?? null) === here) return body();",
          "  return runAsEventOrigin(raisedIn, body);",
          "}",
        ]
      : ["const within = <T>(_origin: unknown, body: () => Promise<T>): Promise<T> => body();"]),
    "",
    "export function deliveryOf<E extends { readonly type: string }>(events: Dispatcher<E>): Delivery {",
    "  return {",
    "    async record(raised, tx) {",
    "      if (events.recordDurable === undefined) return raised;",
    "      const rest: Raised[] = [];",
    `      for (const origin of new ${jsGlobal("Set")}(raised.map((one) => one.origin))) {`,
    "        const together = raised.filter((one) => one.origin === origin);",
    "        const kept: readonly unknown[] = await within(origin, () =>",
    "          events.recordDurable!(together.map((one) => one.event as E), tx),",
    "        );",
    "        rest.push(...together.filter((one) => kept.includes(one.event)));",
    "      }",
    "      return rest;",
    "    },",
    "    // Logged in the frame that raised it, whichever tenant it is for.",
    "    deliver({ event, origin, on }) {",
    `      if (on) ${renderHonoStoreLogCall("eventDispatched", "event_type: event.type, aggregate: on.aggregate, id: on.id", T.requestLog)}`,
    "      return within(origin, () =>",
    plan.crossTenant
      ? "        runAsRaised(event, () => events.dispatch(event as E)),"
      : "        events.dispatch(event as E),",
    "      );",
    "    },",
    "    // The dispatcher decides itself which listener's failure to log.",
    "    failed(_raised, error) {",
    "      throw error;",
    "    },",
    "    unwritten(_caller, error) {",
    "      throw error;",
    "    },",
    "  };",
    "}",
  )}\n`;
}
