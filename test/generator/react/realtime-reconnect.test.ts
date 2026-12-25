// A reopened stream refetches (docs/channels.md → "Browser listeners"): the
// server replays nothing, so the generated client reports every `open` after
// the first.  The client is checked by RUNNING it over a stand-in
// `EventSource`; the frozen output lock holds the frozen clients unchanged.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { renderRealtimeClient } from "../../../src/generator/_frontend/realtime.js";

/** Run the emitted `subscribeRealtime`, returning the fake stream it opened. */
async function subscribed(reconnects: boolean) {
  const emitted = renderRealtimeClient(["OrderPlaced"], "API_BASE_URL", "none", reconnects);
  const js = ts.transpileModule(
    `const API_BASE_URL = "";
export const listeners: Record<string, () => void> = {};
class EventSource {
  addEventListener(type: string, fn: () => void) { listeners[type] = fn; }
  close() {}
}
${emitted.replace(/^import .*$/gm, "")}`,
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const mod = await import(`data:text/javascript,${encodeURIComponent(js)}#${reconnects}`);
  let refetches = 0;
  mod.subscribeRealtime(
    () => {},
    () => {
      refetches++;
    },
  );
  return { open: () => mod.listeners.open?.(), refetches: () => refetches };
}

describe("the realtime client on reconnect", () => {
  it("refetches once per reopened stream, never on the first connect", async () => {
    const stream = await subscribed(true);
    stream.open();
    expect(stream.refetches()).toBe(0);
    stream.open();
    stream.open();
    expect(stream.refetches()).toBe(2);
  });

  it("watches nothing where the frontend is frozen", async () => {
    const stream = await subscribed(false);
    stream.open();
    stream.open();
    expect(stream.refetches()).toBe(0);
  });
});
